import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";
import { at, front, leave } from "./strangers.ts";
import { encrypt } from "../lib/core/secret.ts";
import type { Site } from "../lib/core/sites.ts";
import { writeAddress, readAddress } from "../lib/sync/address.ts";
import { exploreSource } from "../lib/sync/check.ts";
import { inTurn } from "../lib/sync/connection.ts";
import { leaveOut, type Left } from "../lib/sync/left.ts";
import { parseMapping } from "../lib/sync/mapping.ts";
import { readSource, syncSource } from "../lib/sync/run.ts";
import { askForRead, listSources } from "../lib/sync/status.ts";
import { written } from "../lib/usage/meter.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";

const OLD = "timestamptz '2026-01-05 12:00Z'";
const LINES = {
  accounts: [{ name: "orgs", table: "turns.orgs", id: "id", cursor: "created_at", account: "owner", created_at: "created_at", props: { plan: "plan" } }],
  subscriptions: [{ name: "subs", table: "turns.subs", id: "id", cursor: "updated_at", account: "org_id", status: { column: "state" }, amount: "price", currency: "SEK", started: "created_at", ended: "ended_at" }],
  events: [
    { name: "notes", table: "turns.notes", id: "id", cursor: ["updated_at", "created_at"], time: "created_at", event: "note_added", account: "org_id", props: { state: "state" } },
    { name: "logs", table: "turns.logs", id: "id", time: "at", event: "logged", account: "org_id", user: "by" },
  ],
  leads: [{ name: "asks", table: "turns.asks", id: "id", cursor: "created_at", time: "asked_at", kind: "demo", account: "org_id", props: { topic: "topic" } }],
};
/** The lines of these names. */
const only = (...names: string[]) => parseMapping(Object.fromEntries(Object.entries(LINES).map(([kind, lines]) => [kind, lines.filter(line => names.includes(line.name))]).filter(([, lines]) => lines.length)));
const ALL = only("orgs", "subs", "notes", "logs", "asks");

beforeAll(async () => {
  await admin(`drop schema if exists turns cascade; create schema turns;
    create table turns.orgs (id int primary key, owner text, plan text, created_at timestamptz);
    create table turns.subs (id int primary key, org_id text, state text, price numeric, created_at timestamptz, ended_at timestamptz, updated_at timestamptz);
    create table turns.notes (id int primary key, org_id text, state text, created_at timestamptz, updated_at timestamptz);
    create table turns.logs (id int, org_id text, by text, at timestamptz);
    create table turns.asks (id int primary key, topic text, org_id text, asked_at timestamptz, created_at timestamptz);
    create view turns.slow_notes as with s as materialized (select pg_sleep(0.2)) select n.* from turns.notes n, s;`);
  process.env.SOURCE_TURNS_URL = process.env.TEST_DATABASE_URL;
});
let back = () => {};
beforeEach(async () => { await reset(); await admin("truncate turns.orgs, turns.subs, turns.notes, turns.logs, turns.asks"); });
afterEach(async () => { back(); back = () => {}; vi.restoreAllMocks(); await leave(); });
afterAll(async () => { await admin("drop schema turns cascade"); await stop(); });

/** Rows for every kind of line. All accounts have one time, and the two dates of the notes take turns. Where a row costs much, most of them say nothing. */
const fill = ({ orgs = 0, subs = 0, notes = 0, logs = 0, asks = 0 }) => admin(`
  insert into turns.orgs select i, case when i % 5 = 0 then 'o' || i end, 'pro', ${OLD} from generate_series(1, ${orgs}) i;
  insert into turns.subs select i, 'o' || i, case when i % 20 = 7 then 'active' else 'incomplete' end, 100 + i % 7, ${OLD} + i * interval '1 minute', null, ${OLD} + i * interval '1 minute' from generate_series(1, ${subs}) i;
  insert into turns.notes select i, 'o' || i % 50, 'new', d, case when i % 3 = 0 then d + interval '5 hours' end from (select i, ${OLD} + (i / 50) * interval '1 hour' as d from generate_series(1, ${notes}) i) t;
  insert into turns.logs select i, 'o' || i % 50, 'u' || i % 90, ${OLD} + i * interval '1 minute' from generate_series(1, ${logs}) i;
  insert into turns.asks select i, 'size', 'o' || i % 50, case when i % 5 = 0 then ${OLD} end, ${OLD} from generate_series(1, ${asks}) i;`);

const connect = async (mapping = ALL, site = "s1") => (await insert("sources", { site_id: site, name: "Shop", url_env: "SOURCE_TURNS_URL", mapping: JSON.stringify(mapping) })).id as string;
const sourceOf = async (id: string) => (await sql("select * from frondsight.sources where id = $1", [id]))[0];
const placesOf = async (id: string): Promise<Record<string, { cursor_ts: string | null; cursor_id: string | null; left_out: Left }>> => Object.fromEntries((await sql("select stream, cursor_ts, cursor_id, left_out from frondsight.source_cursors where source_id = $1", [id])).map(({ stream, ...place }) => [stream, place]));
/** One page, or what is left of a line when that is less. */
const page = async (id: string) => { const result = await readSource(id, -1); expect(result.error).toBeUndefined(); expect(result.skipped).toBeUndefined(); return result; };
/** Reads page by page until the round is complete, and says in how many turns. */
async function inTurns(id: string, after = async () => {}): Promise<number> {
  for (let n = 1; n < 40; n++) { await page(id); await after(); const { last_ok_at, last_started_at } = await sourceOf(id); if (last_ok_at && last_ok_at >= last_started_at) return n; }
  throw new Error("It never ends.");
}
/** Everything that is known of a site, without where it came from. */
async function known(site: string) {
  const plain = (rows: Record<string, unknown>[]) => JSON.parse(JSON.stringify(rows).replaceAll(/y:[0-9a-f-]{36}:/g, "")) as Record<string, unknown>[], ask = async (text: string) => plain(await sql(text, [site]));
  return {
    events: await ask("select ts, name, source, user_id, account_id, props, dedupe_key from frondsight.events where site_id = $1 order by dedupe_key, name"),
    accounts: await ask("select id, props, created_at, first_seen_at, last_seen_at, trusted_keys, excluded from frondsight.accounts where site_id = $1 order by id"),
    users: await ask("select id, account_id, props, first_seen_at, last_seen_at from frondsight.users where site_id = $1 order by id"),
    subscriptions: await ask("select id, line, account_id, plan, status, monthly, currency, started_at, ended_at, told from frondsight.subscriptions where site_id = $1 order by id"),
    changes: await ask("select subscription_id, at, monthly, how from frondsight.subscription_changes where site_id = $1 order by subscription_id, at"),
    leads: await ask("select id, kind, at, account_id, props, told from frondsight.leads where site_id = $1 order by id"),
  };
}

describe("a read that stops at the end of a page", () => {
  const MANY = { orgs: 1_500, subs: 1_200, notes: 2_600, logs: 2_300, asks: 1_001 };

  it("goes on right there, whatever it reads, and brings the same as one that never stopped", async () => {
    await makeSite("s1"); await makeSite("s2"); await fill(MANY);
    const whole = await connect(ALL, "s1"), turns = await connect(ALL, "s2");
    expect(await readSource(whole)).toMatchObject({ events: 4_900, subscriptions: 60, leads: 200, warnings: [] });
    const places: string[] = [];
    // Two pages of accounts, two of subscriptions, three of notes, three of the log and two of leads. Not one of them twice.
    expect(await inTurns(turns, async () => { places.push(Object.entries(await placesOf(turns)).filter(([, place]) => place.cursor_id !== null).map(([stream]) => stream).join()); })).toBe(12);
    // A line that nobody has read yet needs no mark. It comes next anyway.
    expect(places).toEqual(["orgs", "", "subs", "", "notes", "notes", "", "logs", "logs", "", "asks", ""]);
    const expected = await known("s1"), found = await known("s2");
    for (const table of Object.keys(expected) as (keyof typeof expected)[]) expect(found[table], table).toEqual(expected[table]);
    expect(Object.fromEntries((await sql("select stream, rows_synced from frondsight.source_cursors where source_id = $1", [turns])).map(row => [row.stream, row.rows_synced]))).toEqual(MANY);
    // After a complete round every line starts as usual, and there is nothing new.
    expect(await readSource(turns)).toMatchObject({ events: 0, subscriptions: 0, leads: 0 });
    expect(await known("s2")).toEqual(found);
  }, 90_000);

  it("knows the end of a table also when its last page was full", async () => {
    await makeSite(); await fill({ notes: 2_000, logs: 1_000 });
    const id = await connect(only("notes", "logs"));
    expect(await inTurns(id)).toBe(5);
    expect(await placesOf(id)).toMatchObject({ notes: { cursor_id: null, cursor_ts: expect.any(String) }, logs: { cursor_id: null, cursor_ts: null } });
    await admin(`insert into turns.notes values (9000, 'o1', 'new', now(), null); insert into turns.logs values (0, 'o1', 'u1', now())`);
    expect((await page(id)).events + (await page(id)).events).toBe(2);
  });

  it("reads every row of a table that changes in between", async () => {
    await makeSite(); await fill({ notes: 2_500 });
    const id = await connect(only("notes")), state = async (key: number) => (await sql("select props->>'state' as state from frondsight.events where dedupe_key like $1", [`%:notes:${key}`])).map(row => row.state);
    await page(id);
    // One that was read is changed, one is new, and the row behind which it goes on is gone.
    const { cursor_id } = (await placesOf(id)).notes;
    await admin(`update turns.notes set state = 'done', updated_at = now() where id = 1; insert into turns.notes values (9000, 'o1', 'fresh', now(), null); delete from turns.notes where id = ${cursor_id}`);
    await inTurns(id);
    expect([await state(1), await state(9000), await state(2_500)]).toEqual([["done"], ["fresh"], ["new"]]);
    expect((await sql("select count(*) as n from frondsight.events"))[0].n).toBe(2_501);
  });

  it("finds a row that was stored late, as long as its time is only minutes ago", async () => {
    await makeSite(); await admin(`insert into turns.notes select i, 'o1', 'new', now() - interval '3 minutes', null from generate_series(1, 1500) i`);
    const id = await connect(only("notes"));
    await page(id);
    // Its transaction took a while, and began before the ones that were read already.
    await admin("insert into turns.notes values (9000, 'o1', 'late', now() - interval '4 minutes', null)");
    expect(await readSource(id)).toMatchObject({ events: 501 });
    expect((await sql("select count(*) as n from frondsight.events"))[0].n).toBe(1_501);
  });

  it("ends in a table where not every row has an id", async () => {
    await makeSite(); await fill({ logs: 1_500 }); await admin("update turns.logs set id = null where id > 900");
    const id = await connect(only("logs"));
    expect(await readSource(id)).toMatchObject({ events: 901 });
    expect(await placesOf(id)).toMatchObject({ logs: { cursor_id: null } });
  });

  it("ends no subscription before the whole table was looked at", async () => {
    await makeSite(); await fill({ subs: 1_500 });
    const id = await connect(only("subs")), running = async () => (await sql("select count(*) as n from frondsight.subscriptions where status <> 'ended'"))[0].n;
    expect(await readSource(id)).toMatchObject({ subscriptions: 75 }); expect(await running()).toBe(75);
    await admin("delete from turns.subs where id = 7; update turns.subs set price = 500, updated_at = now() where id > 100");
    const first = (await page(id)).subscriptions; expect(await running()).toBe(75);
    // One more, for the one that is gone.
    expect(first + (await readSource(id)).subscriptions).toBe(71); expect(await running()).toBe(74);
  });

  it("keeps what it had to say until the round is complete, and starts at the top after an error", async () => {
    await makeSite(); await fill({ orgs: 1_200, notes: 1_200 }); await admin("update turns.orgs set owner = 'jo@example.com' where id = 5");
    const id = await connect(only("orgs", "notes")), said = expect.arrayContaining([expect.stringMatching(/^orgs: some account ids look like personal data/)]);
    for (let i = 0; i < 3; i++) { await page(id); expect((await sourceOf(id)).warnings).toEqual(said); }
    await admin("alter table turns.notes rename to away");
    expect((await readSource(id)).error).toMatch(/does not exist|no longer there/); expect(await sourceOf(id)).toMatchObject({ last_ok_at: null });
    // The accounts come first again, though the notes stopped in the middle, or one broken line would hold up all the others.
    await admin("alter table turns.away rename to notes; insert into turns.orgs values (9000, 'a_new_one', 'pro', now())");
    await page(id); await page(id); expect(await sql("select 1 from frondsight.accounts where id = 'a_new_one'")).toHaveLength(1); expect(await sourceOf(id)).toMatchObject({ last_error: null });
    await inTurns(id); expect((await sql("select count(*) as n from frondsight.events"))[0].n).toBe(1_200);
  });
});

describe("the database of a customer", () => {
  const { username, password, pathname } = new URL(process.env.TEST_DATABASE_URL!), ADDRESS = `postgres://${username}:${password}@db.example.com:5432${pathname}`;
  let site: Site, seen: ReturnType<typeof at>;
  /** The number of events in the plan. A month then holds three times as many, and the past 24 times. */
  const begin = async (events = 1_000_000, extra: Record<string, unknown> = {}) => { site = await makeSite("s1", { workspace_id: await workspaceIn("active", {}, { events }), ...extra }); return site.workspace_id; };
  const larger = async (events: number) => { await sql("update frondsight.billing set events = $2 where workspace_id = $1", [site.workspace_id, events]); forgetStanding(site.workspace_id); };
  const give = async (mapping = ALL) => (await insert("sources", { site_id: "s1", name: "Shop", address_enc: encrypt(writeAddress(readAddress(ADDRESS))), mapping: JSON.stringify(mapping) })).id as string;
  const read = async (id: string) => { const result = await readSource(id); expect(result.error).toBeUndefined(); expect(result.skipped).toBeUndefined(); await expectCounted(site.workspace_id); return result; };
  /** What was turned away, by the day it is from. */
  const refused = async () => { await written(true); return Object.fromEntries((await sql("select day::text as day, refused as n from frondsight.usage where refused <> 0 order by day")).map(row => [row.day, row.n])); };
  const events = async () => (await sql("select count(*) as n from frondsight.events"))[0].n as number, listed = async () => (await listSources("s1"))[0];
  beforeEach(async () => { back = hostedOn(); seen = at(await front()); });

  it("is read in turns as well, and every turn counts what it stored", async () => {
    const workspace = await begin(); await fill({ orgs: 1_100, subs: 1_100, notes: 1_100, logs: 1_100, asks: 1_100 });
    const id = await give();
    expect(await inTurns(id, async () => { await expectCounted(workspace); })).toBe(10);
    expect(await events()).toBeGreaterThan(2_200);
    expect(seen.opened).toHaveLength(10); expect(await refused()).toEqual({});
  });

  /** So many notes on each of these days, one after the other. */
  const notesOn = (days: Date[], each: number) => sql(`insert into turns.notes select coalesce((select max(id) from turns.notes), 0) + (d.n - 1) * $2::int + i, 'o1', 'new', date_trunc('day', d.at::timestamptz at time zone 'UTC') at time zone 'UTC' + i * interval '1 second', null from unnest($1::timestamptz[]) with ordinality d(at, n) cross join generate_series(1, $2::int) i`, [days, each]);
  const day = (date: Date) => date.toISOString().slice(0, 10), LAST_YEAR = [-400, -390, -380, -370, -360].map(inDays);

  it("leaves out what has no more room, says how much, and counts it once however often it is read", async () => {
    await begin(100); await notesOn(LAST_YEAR, 1_000);
    const id = await give(only("notes")), days = { [day(LAST_YEAR[3])]: 1_000, [day(LAST_YEAR[4])]: 1_000 };
    // There is room for 2,400 from before the workspace was made, and that is looked at before every page.
    expect(await read(id)).toMatchObject({ events: 3_000 });
    expect([await events(), await refused(), (await placesOf(id)).notes.left_out, (await sourceOf(id)).full_at]).toEqual([3_000, days, { days }, 2_400]);
    expect(await listed()).toMatchObject({ doing: "read", last_error: null, warnings: ["notes: 2,000 rows are left out, because there was no more room for the time they are from. As soon as this workspace has more room, they are read again."] });
    await read(id); expect(await refused()).toEqual(days);
    // A row that is stored can still change, and one that was left out stays one.
    await admin("update turns.notes set state = 'done', updated_at = now() where id in (1, 4500)"); await read(id);
    expect(await sql("select dedupe_key from frondsight.events where props->>'state' = 'done'")).toHaveLength(1); expect(await refused()).toEqual(days);
    // One that is written down only now, with a date from back then, is left out too. Nobody can tell whether it is new, so the number stays.
    await notesOn([LAST_YEAR[0]], 1); await admin("update turns.notes set updated_at = now() where id = 5001"); await read(id);
    expect(await refused()).toEqual({ ...days, [day(LAST_YEAR[0])]: 1 });

    // A larger plan has room for all of them, so everything is read again from the start.
    await larger(1_000); expect(await read(id)).toMatchObject({ events: 2_001 });
    expect([await events(), await refused(), (await placesOf(id)).notes.left_out, (await sourceOf(id)).full_at, (await listed()).warnings]).toEqual([5_001, {}, { days: {} }, null, []]);
    expect(await read(id)).toMatchObject({ events: 0 });
  });

  it("does not start over for a plan that is no larger, and does for one that came in the middle", async () => {
    await begin(100); await notesOn(LAST_YEAR, 1_000);
    const id = await give(only("notes"));
    for (let i = 0; i < 4; i++) await page(id);
    // The first page that was left out was read with room for 2,400. By the next one there is more.
    expect(await sourceOf(id)).toMatchObject({ full_at: 2_400, last_ok_at: null });
    await larger(1_000); await read(id); expect([await events(), await refused()]).toEqual([5_000, {}]);
    await larger(100); await admin("update turns.notes set state = 'done', updated_at = now() where id < 10"); await read(id); expect(await events()).toBe(5_000);
    expect(await sourceOf(id)).toMatchObject({ full_at: null });
  });

  it("counts a table that is read whole every hour as it is now", async () => {
    await begin(100); const [old] = LAST_YEAR;
    await sql("insert into turns.logs select i, 'o1', 'u1', $1::timestamptz from generate_series(1, 4200) i", [old]);
    const id = await give(only("logs")), again = async () => { await askForRead("s1", id); return read(id); };
    await read(id); expect([await events(), await refused()]).toEqual([3_000, { [day(old)]: 1_200 }]);
    await again(); expect(await refused()).toEqual({ [day(old)]: 1_200 });
    // Five are deleted, and one of them had been stored. That one stays, as it would in an install of your own.
    await admin("delete from turns.logs where id in (1, 9995, 995, 996, 997, 998)"); await again();
    const left = 4_195 - (await sql("select count(*) as n from frondsight.events e join turns.logs l on e.dedupe_key like '%:logs:' || l.id"))[0].n;
    expect(await refused()).toEqual({ [day(old)]: left });
    // In turns it says the same, also in the middle.
    await askForRead("s1", id);
    for (let i = 0; i < 4; i++) { await page(id); expect(await refused()).toEqual({ [day(old)]: left }); }
    await admin("truncate turns.logs"); await again();
    // Within the hour it is left alone, unless somebody asks for it.
    const { left_out } = (await placesOf(id)).logs; await read(id); expect((await placesOf(id)).logs.left_out).toEqual(left_out);
    await again(); expect([await refused(), (await listed()).warnings]).toEqual([{}, []]);
  });

  it("stops where the month that runs now is full, without knocking again, and goes on once there is room", async () => {
    await begin(100); await notesOn([new Date(Date.now() - 86_400_000)], 1); await admin("insert into turns.notes select i, 'o1', 'new', date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' + i * interval '1 millisecond', null from generate_series(100, 2599) i");
    const id = await give(only("orgs", "notes")); await fill({ orgs: 10 });
    expect(await read(id)).toMatchObject({ events: 1_000, warnings: [expect.stringMatching(/^This workspace has taken in far more than its plan holds, so nothing more is taken in until 1 /)] });
    expect(await listed()).toMatchObject({ doing: "read", last_error: null, last_ok_at: expect.any(Date) }); expect(await refused()).toEqual({});
    // Accounts go on beyond that, so the database is still asked for those.
    await admin("insert into turns.orgs values (99, 'late', 'pro', now())"); await read(id); expect(await sql("select 1 from frondsight.accounts where id = 'late'")).toHaveLength(1);
    const place = (await placesOf(id)).notes; expect(place.cursor_id).toEqual(expect.any(String)); expect(await events()).toBe(1_000);
    await larger(1_000_000); expect(await read(id)).toMatchObject({ events: 1_501, warnings: [] }); expect(await events()).toBe(2_501);
  });

  it("does not open the database at all where nothing could be stored", async () => {
    await begin(100); await notesOn([new Date()], 1_500);
    const id = await give(only("notes"));
    await sql("update turns.notes set created_at = now() - interval '1 second'"); await read(id); expect(seen.opened).toHaveLength(1);
    await read(id); expect(seen.opened).toHaveLength(1); expect((await listed()).warnings[0]).toMatch(/until 1 /);
    await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'Test'"); forgetStanding(site.workspace_id);
    expect((await readSource(id)).warnings).toEqual(["This workspace is suspended, so nothing is taken in."]); expect(seen.opened).toHaveLength(1);
    // It waits for its turn, as if it had not begun, and what it knew before is kept.
    expect(await listed()).toMatchObject({ doing: "waiting", last_started_at: null, last_error: null });
    await sql("update frondsight.workspaces set suspended_at = null, suspended_for = null"); await larger(1_000_000);
    expect(await read(id)).toMatchObject({ events: 500 });
  });

  it("leaves out no account and no subscription, however full it is", async () => {
    await begin(100); await notesOn(LAST_YEAR.slice(0, 3), 1_000); await fill({ orgs: 50, subs: 400 });
    const id = await give(only("notes")); await read(id); expect(await refused()).toEqual({});
    await sql("update frondsight.sources set mapping = $1, last_ok_at = null, last_started_at = null", [JSON.stringify(only("orgs", "subs", "notes"))]);
    expect(await read(id)).toMatchObject({ subscriptions: 20 });
    expect((await sql("select count(*) as n from frondsight.accounts"))[0].n).toBeGreaterThanOrEqual(30); expect(await refused()).toEqual({});
  });

  it("leaves out leads like events, and changes the ones that are there", async () => {
    await begin(100); await notesOn(LAST_YEAR.slice(0, 3), 1_000); await admin(`insert into turns.asks select i, 'size', 'o1', now() - interval '390 days', now() - interval '390 days' from generate_series(1, 30) i`);
    const id = await give(only("asks")); await read(id); expect(await sql("select 1 from frondsight.leads")).toHaveLength(30);
    await sql("update frondsight.sources set mapping = $1, last_ok_at = null", [JSON.stringify(only("notes", "asks"))]); await read(id);
    await admin("insert into turns.asks select i, 'size', 'o1', now() - interval '390 days', now() from generate_series(31, 40) i; update turns.asks set topic = 'other', created_at = now() where id = 1"); await read(id);
    expect(await sql("select props from frondsight.leads where props->>'topic' = 'other'")).toHaveLength(1); expect(await sql("select 1 from frondsight.leads")).toHaveLength(30);
    expect(Object.keys(await refused())).toEqual([day(inDays(-390))]); expect((await listed()).warnings[0]).toMatch(/^asks: /);
    await larger(1_000_000); await read(id); expect(await sql("select 1 from frondsight.leads")).toHaveLength(40); expect(await refused()).toEqual({});
  });

  it("keeps no events that are older than the site keeps them, apart from money", async () => {
    await begin(1_000_000, { retention_months: 12 }); await notesOn([inDays(-800), inDays(-20)], 3); await admin("update turns.notes set state = '49' where id = 1");
    const id = await give(parseMapping({ events: [{ ...LINES.events[0], revenue: { amount: "id", currency: "SEK" } }] })); await read(id); expect(await events()).toBe(6);
    const plain = await give(only("notes")); expect((await read(plain)).warnings).toEqual([expect.stringMatching(/^notes: rows from before 20\d\d-\d\d-\d\d are left out, because this site keeps its events for 12 months\.$/)]);
    expect([await events(), await refused()]).toEqual([9, {}]);
  });

  it("makes room for somebody who waits in front of a screen", async () => {
    await begin(); await fill({ notes: 6_500 });
    const id = await give(parseMapping({ events: [{ ...LINES.events[0], table: "turns.slow_notes" }] })), reading = inTurn(site, () => readSource(id));
    await vi.waitFor(async () => expect(await placesOf(id)).toHaveProperty("notes"), 20_000);
    expect((await exploreSource({ address: ADDRESS }, site)).tables.length).toBeGreaterThan(5);
    expect(await reading).not.toHaveProperty("error");
    // It did not get to its end, and nothing is wrong with it.
    expect(await listed()).toMatchObject({ doing: "reading", last_error: null }); expect(await events()).toBeLessThan(6_500);
    await inTurns(id); expect(await events()).toBe(6_500); await expectCounted(site.workspace_id);
  });

  it("is only asked for by a page, and read in the background", async () => {
    await begin(); await fill({ notes: 10 });
    const id = await give(only("notes")), other = (await makeSite("s2")).id;
    expect(await syncSource(id)).toMatchObject({ skipped: true, events: 0 }); expect(seen.opened).toEqual([]);
    await read(id); expect(await listed()).toMatchObject({ doing: "read" });
    await askForRead("s1", id); const { wanted_at } = await sourceOf(id); expect(await listed()).toMatchObject({ doing: "waiting" });
    // Asking twice does not put it at the end of the line again.
    await askForRead("s1", id); expect((await sourceOf(id)).wanted_at).toEqual(wanted_at);
    for (const [where, which] of [[other, id], ["s1", crypto.randomUUID()], ["s1", "' or true --"]]) await expect(askForRead(where, which)).rejects.toThrow("This database was disconnected in the meantime.");
    await sql("update frondsight.sources set enabled = false"); await expect(askForRead("s1", id)).rejects.toThrow("This database is paused. Resume it to have it read again.");
  });

  it("shows where it is, and never how to get in", async () => {
    await begin(); const { address_enc } = await sourceOf(await give()), [source] = await listSources("s1");
    expect(source).toMatchObject({ url_env: "", address: `${username}@db.example.com:5432${pathname}`, doing: "waiting" });
    expect(JSON.stringify(source)).not.toContain(address_enc); expect(Object.keys(source)).not.toContain("address_enc");
    await sql("update frondsight.sources set address_enc = 'v1:nonsense'"); expect((await listSources("s1"))[0].address).toBeNull();
  });
});

describe("what a line left out", () => {
  const all = (...pages: [Record<string, number>, boolean][]) => { let left: Left = { days: { a: 3 }, seen: {} }; const news: Record<string, number>[] = []; for (const [page, last] of pages) { const next = leaveOut(left, page, last); left = next.left; news.push(next.news); } return { left, news }; };
  it("changes by the difference to what was known, and never goes back and forth", () => {
    expect(all([{ a: 1 }, false], [{ a: 2 }, false], [{ a: 2, b: 1 }, true])).toEqual({ left: { days: { a: 5, b: 1 } }, news: [{}, {}, { a: 2, b: 1 }] });
    expect(all([{ a: 1 }, false], [{}, true])).toEqual({ left: { days: { a: 1 } }, news: [{}, { a: -2 }] });
    expect(all([{}, true])).toEqual({ left: { days: {} }, news: [{ a: -3 }] });
  });
  it("adds up what is new after that, and knows of at least one where nobody can tell", () => {
    expect(leaveOut({ days: { a: 3 } }, { a: 2, b: 0, c: 1 }, true)).toEqual({ left: { days: { a: 5, b: 1, c: 1 } }, news: { a: 2, b: 1, c: 1 } });
    expect(leaveOut({ days: { b: 1 } }, { b: 0 }, false)).toEqual({ left: { days: { b: 1 } }, news: {} });
  });
});
