import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";
import { at, front, leave, network } from "./strangers.ts";
import { staleSource } from "../lib/alerts/rules.ts";
import { encrypt } from "../lib/core/secret.ts";
import type { Site } from "../lib/core/sites.ts";
import { writeAddress, readAddress } from "../lib/sync/address.ts";
import { changeSource, removeSource } from "../lib/sync/change.ts";
import { checkSource, exploreSource } from "../lib/sync/check.ts";
import { awaited, inTurn, type Reader } from "../lib/sync/connection.ts";
import { readDueSources } from "../lib/sync/due.ts";
import { Fault } from "../lib/sync/faults.ts";
import { Guard } from "../lib/sync/guard.ts";
import { leaveOut, type Left } from "../lib/sync/left.ts";
import { parseMapping, startFrom, startOf, type Mapping } from "../lib/sync/mapping.ts";
import { Enough, fullDays } from "../lib/sync/reading.ts";
import { pages } from "../lib/sync/rows.ts";
import { readSource, syncSource } from "../lib/sync/run.ts";
import { askForRead, listSources, sourceStatus } from "../lib/sync/status.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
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

  it("takes no more rows than it asked for, whatever the other side sends", async () => {
    const reader = { read: async () => Array.from({ length: 1_001 }, (_, i) => ({ __id: String(i), __cursor: null })) } as unknown as Reader;
    await expect(pages(reader, only("logs").events![0], new Map(), [], [], null).next()).rejects.toThrow(Fault);
  });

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

  it.each([["one time", "at"], ["two times", ["changed", "at"]], ["a day and a time", ["day", "at"]]])("loses nothing on the two nights when the clock of the database is set, by %s without a zone", async (_, cursor) => {
    await admin("create table turns.marks (id int primary key, org_id text, at timestamp, changed timestamp, day date)"); const url = new URL(process.env.TEST_DATABASE_URL!); url.searchParams.set("options", "-c TimeZone=Europe/Stockholm"); process.env.SOURCE_LOCAL_URL = url.href;
    try {
      const mapping = { events: [{ name: "marks", table: "turns.marks", id: "id", cursor, time: "at", event: "marked", account: "org_id" }] }, stored = async () => (await sql("select count(*) as n from frondsight.events"))[0].n, from = (at: string) => sql("update frondsight.source_cursors set cursor_ts = $1", [at]);
      const marks = (first: number, ...times: string[]) => admin(`insert into turns.marks select ${first} + n, 'o1', at::timestamp from unnest(array['${times.join("', '")}']) with ordinality t(at, n)`);
      await makeSite(); const { id } = await insert("sources", { site_id: "s1", name: "Shop", url_env: "SOURCE_LOCAL_URL", mapping: JSON.stringify(parseMapping(mapping)) });
      // In autumn the hour from two to three comes twice, so what is written down later looks older.
      await marks(10, "2026-10-25 01:30", "2026-10-25 02:55"); await readSource(id); expect(await stored()).toBe(2);
      await marks(20, "2026-10-25 02:05"); await readSource(id); expect(await stored()).toBe(3);
      // In spring there is no such hour, and an app that writes down UTC has rows from it all the same.
      await admin("truncate turns.marks"); await marks(30, "2026-03-29 02:40"); await from("2026-03-29T00:30:00Z"); await readSource(id); expect(await stored()).toBe(4);
      await marks(40, "2026-03-29 02:45", "2026-03-29 03:05"); await readSource(id); expect(await stored()).toBe(6);
      // The same with many rows in those hours, in one go and page by page.
      await admin(`truncate turns.marks; insert into turns.marks select i, 'o1', at, case when i % 3 = 0 then at + interval '7 minutes' end, case when i % 3 = 0 then at::date end
        from (select i, case when i > 9500 then timestamp '2026-10-25 01:30' else '2026-03-29 01:30' end + i % 9500 * interval '1 second' as at from generate_series(1, 19000) i) t`);
      for (const read of [() => readSource(id), () => inTurns(id)]) { await sql("truncate frondsight.events"); await sql("update frondsight.source_cursors set cursor_ts = null"); await read(); expect(await stored()).toBe(19_000); }
    } finally { delete process.env.SOURCE_LOCAL_URL; await admin("drop table turns.marks"); }
  }, 120_000);

  it("does not begin again and again where the clock of the database is ahead of ours", async () => {
    await makeSite(); await admin("insert into turns.notes select i, 'o1', 'new', now() - interval '3 minutes', null from generate_series(1, 2500) i");
    const id = await connect(only("notes")); await page(id);
    // As if ours were an hour behind. A place that lies ahead of us would stay a young one for as long.
    await sql("update frondsight.source_cursors set updated_at = updated_at - interval '1 hour'"); expect(await page(id)).toMatchObject({ events: 1_000 });
  });

  it("says how many rows of a first read are there, also when it has to start over", async () => {
    await makeSite(); await fill({ orgs: 2_500, notes: 5 }); const mapping = only("orgs", "notes"), id = await connect(mapping), rows = async () => (await sourceStatus("s1")).find(line => line.stream === "orgs")?.rows_synced;
    await page(id); await page(id); expect(await rows()).toBe(2_000);
    // Another property, so all of them are read once more.
    await changeSource("s1", id, { name: "Shop", url_env: "SOURCE_TURNS_URL", mapping: parseMapping({ ...mapping, accounts: [{ ...LINES.accounts[0], props: { tier: "plan" } }] }) });
    const counts = []; for (let i = 0; i < 3; i++) { await page(id); counts.push(await rows()); } expect(counts).toEqual([1_000, 2_000, 2_500]);
    // After the first round the number stays while the last rows come again.
    await inTurns(id); await page(id); expect(await rows()).toBe(2_500);
    // At the end of a round it is what the table has, also when rows went away.
    await admin("delete from turns.orgs where id <= 100"); await inTurns(id); expect(await rows()).toBe(2_400);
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

  it("does not trouble whoever changed the mapping in the meantime with what it came upon", async () => {
    await makeSite(); await fill({ orgs: 10, notes: 10 });
    const id = await connect(only("orgs", "notes")), client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect();
    try {
      // The read waits for the notes. When it gets to them they are gone, and nobody wants to have them read any more.
      await client.query("begin; lock table turns.notes in access exclusive mode"); const reading = readSource(id);
      await vi.waitFor(async () => expect(await sql("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toHaveLength(1), { timeout: 20_000, interval: 50 });
      await changeSource("s1", id, { name: "Shop", url_env: "SOURCE_TURNS_URL", mapping: only("orgs") });
      await client.query("alter table turns.notes rename to away; commit"); expect((await reading).error).toBeDefined(); expect(await sourceOf(id)).toMatchObject({ last_error: null, last_ok_at: null });
    } finally { await client.end(); await admin("alter table turns.away rename to notes"); }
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
    expect(await inTurns(id, async () => {
      // Written down together with the rows, and not a moment later. Whatever stops this process then, both are there or neither is.
      expect((await sql("select coalesce(sum(events), 0) as n from frondsight.usage"))[0].n).toBe(await events()); await expectCounted(workspace);
    })).toBe(10);
    expect(await events()).toBeGreaterThan(2_200);
    expect(seen.opened).toHaveLength(10); expect(await refused()).toEqual({});
  });

  /** So many notes on each of these days, one after the other. */
  const notesOn = (days: Date[], each: number) => sql(`insert into turns.notes select coalesce((select max(id) from turns.notes), 0) + (d.n - 1) * $2::int + i, 'o1', 'new', date_trunc('day', d.at::timestamptz at time zone 'UTC') at time zone 'UTC' + i * interval '1 second', null from unnest($1::timestamptz[]) with ordinality d(at, n) cross join generate_series(1, $2::int) i`, [days, each]);
  /** So many notes that are written down right now. */
  const notesNow = (n: number) => sql("insert into turns.notes select coalesce((select max(id) from turns.notes), 0) + i, 'o1', 'new', now(), null from generate_series(1, $1::int) i", [n]);
  const day = (date: Date) => date.toISOString().slice(0, 10), LAST_YEAR = [-400, -390, -380, -370, -360].map(inDays);

  it("leaves out what has no more room, says how much, and counts it once however often it is read", async () => {
    await begin(100); await notesOn(LAST_YEAR, 1_000); await fill({ orgs: 10 });
    const id = await give(only("orgs", "notes")), days = { [day(LAST_YEAR[3])]: 1_000, [day(LAST_YEAR[4])]: 1_000 };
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
    // For the same room nothing is read from the start, so this one is not come upon.
    await notesOn([LAST_YEAR[1]], 1); await read(id); expect(await refused()).toEqual({ ...days, [day(LAST_YEAR[0])]: 1 });

    // A larger plan has room for all of them, so everything is read again from the start. Only where something was left out, though.
    await admin(`insert into turns.orgs values (9000, 'o_late', 'pro', ${OLD} - interval '1 day')`); await larger(1_000); expect(await read(id)).toMatchObject({ events: 2_002 });
    expect([await events(), await refused(), (await placesOf(id)).notes.left_out, (await sourceOf(id)).full_at, (await listed()).warnings]).toEqual([5_002, {}, { days: {} }, null, []]);
    expect(await sql("select 1 from frondsight.accounts where id = 'o_late'")).toEqual([]);
    expect(await read(id)).toMatchObject({ events: 0 });
  });

  it("is told before the first read when not all of it fits, and from when on it would", async () => {
    await begin(100); await notesOn([-500, -300, -100, -45, -41].map(inDays), 1_000); await notesOn([inDays(-1)], 4_000); await fill({ orgs: 10 });
    const test = async (mapping = only("orgs", "notes")) => { const { ok, problems, past } = await checkSource({ address: ADDRESS }, mapping, site); expect([ok, problems]).toEqual([true, []]); return past; };
    vi.spyOn(limits.connect, "allow").mockReturnValue(true);
    // The workspace is 40 days old. There is room for 2,400 of the 5,000 from before that. What came later is counted in its own month.
    const made = day(inDays(-40)); expect(await test()).toEqual({ room: 2_400, since: day(inDays(-130)) });
    const later = startFrom(only("orgs", "notes"), day(inDays(-130))); expect(later.events![0].where).toEqual([{ column: "created_at", op: "gt", value: day(inDays(-130)) }]);
    // Three thousand are left from then on, so that is not enough yet. A month is, and then nothing is said any more.
    expect(await test(later)).toEqual({ room: 2_400, since: day(inDays(-70)) }); expect(await test(startFrom(later, day(inDays(-70))))).toBeUndefined();
    // Another site of the workspace has used it all up, so only a start at the workspace's own day helps.
    await insert("usage", { workspace_id: site.workspace_id, day: inDays(-900), events: 2_400 }); expect(await test()).toEqual({ room: 0, since: made }); expect(await test(startFrom(later, made))).toBeUndefined();
    await sql("delete from frondsight.usage");
    // It is about events and leads. Accounts always come along, and what the site does not keep needs no room.
    expect(await test(only("orgs"))).toBeUndefined(); expect(await checkSource({ address: ADDRESS }, only("notes"), { ...site, retention_months: 2 })).toMatchObject({ ok: true, past: undefined });
    // Once it is connected some of the rows are there, also after it was disconnected, and nobody can tell which.
    const id = await give(only("notes")); expect(await test()).toBeUndefined(); await removeSource("s1", id); expect(await test()).toBeUndefined();
    await sql("delete from frondsight.former_sources"); expect(await test()).toBeDefined();
    await larger(1_000_000); expect(await test()).toBeUndefined();
  });

  it("counts only what would be stored when it says whether all of it fits", async () => {
    await begin(100, { retention_months: 12 }); vi.spyOn(limits.connect, "allow").mockReturnValue(true);
    const test = async (mapping: Mapping) => (await checkSource({ address: ADDRESS }, mapping, site)).past;
    const money = parseMapping({ events: [{ ...LINES.events[0], revenue: { amount: "id", currency: "SEK" } }] });
    // There is room for 2,400. A date that stands for none is never stored, and the site keeps its events for a year, apart from money.
    await admin("insert into turns.notes select 10000 + i, 'o1', 'new', case when i % 2 = 0 then '-infinity' else '1970-01-01' end::timestamptz, null from generate_series(1, 5000) i"); expect(await test(money)).toBeUndefined();
    await notesOn([inDays(-500)], 2_500); expect(await test(only("notes"))).toBeUndefined(); expect(await test(money)).toMatchObject({ room: 2_400 });
    await admin("insert into turns.asks select i, 'size', 'o1', now() - interval '500 days', now() from generate_series(1, 2500) i"); expect(await test(only("asks"))).toMatchObject({ room: 2_400 });
    // An install of your own has room for everything.
    back(); expect(await checkSource({ env: "SOURCE_TURNS_URL" }, only("asks"), site)).toMatchObject({ ok: true, past: undefined });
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

  it("starts over for a plan that came in the middle of a read, also when that one has to leave something out as well", async () => {
    const workspace_id = await begin(100), then = inDays(-300), month = inDays(-35), state = async () => [(await placesOf(id)).notes.left_out.days, await events(), (await sourceOf(id)).full_at];
    // No room is left for the time before the workspace was made, and in the month after that not even with the larger plan.
    await insert("usage", { workspace_id, day: inDays(-500), events: 2_400 }); await insert("usage", { workspace_id, day: month, events: 10_000_000 });
    await notesOn([then], 1_000); await notesOn([month], 500); const id = await give(only("notes"));
    // The first page has to wait where its place is put down, and in the meantime the plan changes.
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect();
    await client.query("begin"); await client.query("insert into frondsight.source_cursors (source_id, stream) values ($1, 'notes')", [id]); const reading = readSource(id);
    await vi.waitFor(async () => expect(await sql("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toHaveLength(1), { timeout: 20_000, interval: 50 });
    await larger(1_000); await client.query("rollback"); await client.end(); expect((await reading).error).toBeUndefined();
    expect(await state()).toEqual([{ [day(then)]: 1_000, [day(month)]: 500 }, 0, 2_400]);
    for (let i = 0; i < 2; i++) { expect((await readSource(id)).error).toBeUndefined(); expect(await state()).toEqual([{ [day(month)]: 500 }, 1_000, 24_000]); }
  });

  it("counts all rows of one moment, also when a read stops among them", async () => {
    await begin(100); await notesOn([inDays(-400)], 3_000); const id = await give(only("notes")); await read(id); expect([await events(), await refused()]).toEqual([3_000, {}]);
    const moment = inDays(-350); await sql("insert into turns.notes select 10000 + i, 'o1', 'new', $1::timestamptz, null from generate_series(1, 1500) i", [moment]);
    // The first page begins with the last minutes from before that.
    await page(id); expect((await refused())[day(moment)]).toBeLessThan(1_000); await read(id); expect(await refused()).toEqual({ [day(moment)]: 1_500 });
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
    const id = await give(only("orgs", "notes")); await fill({ orgs: 10 }); await admin("update turns.orgs set owner = 'jo@example.com' where id = 1");
    const why = expect.stringMatching(/^This workspace has taken in far more than its plan holds, so nothing more is taken in until 1 /);
    expect(await read(id)).toMatchObject({ events: 1_000 }); expect(await refused()).toEqual({});
    expect(await listed()).toMatchObject({ doing: "stopped", last_error: null, last_ok_at: null, warnings: [why, expect.stringMatching(/^orgs: some account ids look like personal data/)] });
    // Accounts go on beyond that, so the database is still asked for those, from the top every time.
    await admin("update turns.orgs set owner = null where id = 1; insert into turns.orgs values (99, 'late', 'pro', now())"); await read(id); expect(await sql("select 1 from frondsight.accounts where id = 'late'")).toHaveLength(1);
    const place = (await placesOf(id)).notes; expect(place.cursor_id).toEqual(expect.any(String)); expect(await events()).toBe(1_000); expect(await listed()).toMatchObject({ doing: "stopped", warnings: [why] });
    // Another database can be set up all the same. The month ends by itself.
    expect((await exploreSource({ address: ADDRESS }, site)).tables.length).toBeGreaterThan(5);
    // It says so as soon as there is room, and not only after the next read.
    await larger(1_000_000); expect(await listed()).toMatchObject({ doing: "reading", warnings: [] });
    expect(await read(id)).toMatchObject({ events: 1_501 }); expect(await events()).toBe(2_501); expect(await listed()).toMatchObject({ doing: "read", warnings: [] });
  });

  it("is out of date while its events wait for room, so no alert takes them for missing", async () => {
    await begin(100); await notesNow(400);
    const id = await give(only("orgs", "notes")); await read(id); expect(await staleSource("s1")).toBeNull();
    const [{ at: before }] = await sql("update frondsight.sources set last_ok_at = now() - interval '3 hours' returning last_ok_at as at");
    await read(id); expect(await listed()).toMatchObject({ doing: "stopped", last_ok_at: before }); expect(await staleSource("s1")).toBe("Shop");
    // Accounts alone are read to their end all the same.
    await sql("update frondsight.sources set mapping = $1", [JSON.stringify(only("orgs"))]); await fill({ orgs: 1_100 });
    await page(id); expect(await listed()).toMatchObject({ doing: "reading", warnings: [] }); await read(id); expect(await listed()).toMatchObject({ doing: "read" }); expect(await staleSource("s1")).toBeNull();
    // In turns it stays out of date until the last one is through.
    await sql("update frondsight.sources set mapping = $1, last_ok_at = now() - interval '3 hours'", [JSON.stringify(only("orgs", "notes"))]); await larger(1_000_000); await notesNow(1_100);
    await page(id); await page(id); expect(await staleSource("s1")).toBe("Shop"); await read(id); expect(await staleSource("s1")).toBeNull(); expect(await events()).toBe(1_500);
  });

  it("goes on with the line that found no room, though a later one had stopped before", async () => {
    await begin(100); await fill({ notes: 5, asks: 5 });
    const id = await give(only("notes", "asks")); await read(id);
    // The round makes a stop in front of the leads, and by then the month is full.
    await notesNow(400); await page(id); expect(await placesOf(id)).toMatchObject({ notes: { cursor_id: null }, asks: { cursor_id: "" } });
    await notesNow(1); await read(id); expect(await listed()).toMatchObject({ doing: "stopped" });
    await larger(1_000_000); expect(await read(id)).toMatchObject({ events: 1 }); expect(await listed()).toMatchObject({ doing: "read" });
  });

  it("does not open the database at all where nothing could be stored", async () => {
    await begin(100); await notesOn([new Date()], 1_500);
    const id = await give(only("notes"));
    await sql("update turns.notes set created_at = now() - interval '1 second'"); await read(id); expect(seen.opened).toHaveLength(1);
    await read(id); expect(seen.opened).toHaveLength(1); expect((await listed()).warnings[0]).toMatch(/until 1 /);
    await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'Test'"); forgetStanding(site.workspace_id);
    await read(id); expect(seen.opened).toHaveLength(1); expect(await listed()).toMatchObject({ doing: "stopped", last_error: null, warnings: [expect.stringMatching(/^This workspace is suspended, so nothing is taken in\./)] });
    await expect(askForRead("s1", id)).rejects.toThrow("This workspace is suspended, so nothing is taken in."); expect((await sourceOf(id)).wanted_at).toBeNull();
    // When that happens while a page is on its way, the read stops there too. Rows that were left out instead would only come back with a larger plan.
    await expect(fullDays(site, [inDays(-400)])).rejects.toBeInstanceOf(Enough);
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
    // What reports about money need stays as well, so it comes in whatever its age.
    expect(await read(await give(parseMapping({ events: [{ ...LINES.events[0], event: "subscription_started" }] })))).toMatchObject({ events: 6, warnings: [] });
    // An install of your own reads all of them, as it always did.
    back(); expect(await readSource(await connect(only("notes")))).toMatchObject({ events: 6, warnings: [] });
  });

  it("is broken off three minutes after its turn is over, wherever it is then", async () => {
    await begin(); await fill({ orgs: 10 }); const id = await give(only("orgs"));
    expect((await readSource(id, -180_000)).error).toMatch(/^The database took too long to answer/); expect(await listed()).toMatchObject({ doing: "failed", last_ok_at: null });
    expect(await read(id)).toMatchObject({ warnings: [] }); expect(await listed()).toMatchObject({ doing: "read" });
  });

  it("makes room for somebody who waits in front of a screen", async () => {
    await begin(); await fill({ notes: 6_500 });
    const id = await give(parseMapping({ events: [{ ...LINES.events[0], table: "turns.slow_notes" }] })), reading = inTurn(site, () => readSource(id));
    await vi.waitFor(async () => expect(await placesOf(id)).toHaveProperty("notes"), 20_000);
    expect((await exploreSource({ address: ADDRESS }, site)).tables.length).toBeGreaterThan(5);
    expect(await reading).not.toHaveProperty("error");
    // It did not get to its end, and nothing is wrong with it.
    expect(await listed()).toMatchObject({ doing: "reading", last_error: null }); expect(await events()).toBeLessThan(6_500);
    expect(awaited(site)).toBe(false); await inTurns(id); expect(await events()).toBe(6_500); await expectCounted(site.workspace_id);
  });

  it("goes on in another connection before one has brought too much", async () => {
    await begin(); await fill({ notes: 2_500 }); const id = await give(only("notes"));
    // Up to 200 MB in all, and a page can bring 32 of them.
    const received = vi.spyOn(Guard.prototype, "received", "get").mockReturnValue(170_000_000);
    expect(await read(id)).toMatchObject({ events: 1_000 }); expect(await listed()).toMatchObject({ doing: "reading", last_error: null });
    received.mockReturnValue(160_000_000); expect(await read(id)).toMatchObject({ events: 1_500 }); expect(await listed()).toMatchObject({ doing: "read" }); expect(seen.opened).toHaveLength(2);
  });

  it("is only asked for by a page, and read in the background", async () => {
    await begin(); await fill({ notes: 10 });
    const id = await give(only("notes")), other = (await makeSite("s2")).id;
    expect(await syncSource(id)).toMatchObject({ skipped: true, events: 0 }); expect(seen.opened).toEqual([]);
    await read(id); expect(await listed()).toMatchObject({ doing: "read" });
    expect(await sourceStatus("s1")).toMatchObject([{ source_id: id, stream: "notes", rows_synced: 10 }]); expect([await sourceStatus(other), await listSources(other)]).toEqual([[], []]);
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
    for (const stored of ["v1:nonsense", encrypt("nonsense")]) { await sql("update frondsight.sources set address_enc = $1", [stored]); expect((await listed()).address).toBeNull(); }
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

describe("the background work of a hosted install", () => {
  const { username, password, pathname } = new URL(process.env.TEST_DATABASE_URL!), NAMES = ["a", "b", "c", "d", "e", "f", "g", "h"];
  let asked: string[], open = async () => {};
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000), read = (minutes: number) => ({ last_started_at: ago(minutes), last_ok_at: ago(minutes - 0.1) });
  beforeEach(async () => {
    back = hostedOn(); const port = await front();
    ({ asked } = network(Object.fromEntries(NAMES.map((name, i) => [`${name}.example.com`, [`8.8.8.${i + 1}`]])), Object.fromEntries(NAMES.map((_, i) => [`8.8.8.${i + 1}`, port]))));
  });
  afterEach(async () => { await open(); open = async () => {}; });
  /** Until `open` is called, nobody can read the notes, and every read that has begun waits there. */
  async function shut() {
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect(); await client.query("begin; lock table turns.notes in access exclusive mode");
    open = async () => { open = async () => {}; await client.end(); };
  }
  /** A database that is called like this, in a workspace of its own unless there is one already. */
  async function has(name: string, state: Record<string, unknown> = {}, workspace?: string) {
    const workspace_id = workspace ?? await workspaceIn("active"), site_id = `site-${name}`; await makeSite(site_id, { workspace_id });
    const { id } = await insert("sources", { site_id, name, address_enc: encrypt(writeAddress(readAddress(`postgres://${username}:${password}@${name}.example.com:5432${pathname}`))), mapping: JSON.stringify(only("notes")), ...state });
    return { id: id as string, site: site_id, workspace: workspace_id };
  }
  const contacted = () => asked.map(host => host.split(".")[0]);
  const at = async (id: string) => { const { site_id } = await sourceOf(id); return (await listSources(site_id)).find(source => source.id === id)!; };

  it("takes what has waited longest, three at once, and keeps a place free from what takes long", async () => {
    const { workspace } = await has("a", { created_at: ago(600) });
    // Of the same workspace, so it waits for the first one.
    await has("b", read(540), workspace);
    // Never read before, stopped in the middle, and failing. Those can take their two minutes, and only two such run at once.
    await has("c", { created_at: ago(480) }); await has("d", { created_at: ago(9_000), last_started_at: ago(420), last_ok_at: ago(500) }); await has("e", { created_at: ago(400), last_started_at: ago(370), last_error: "Test" });
    await has("f", read(300)); await has("g", read(240)); await has("h", read(3));
    await shut(); await readDueSources(new Date());
    expect(contacted().sort()).toEqual(["a", "c", "f"]);
    // They still run, and nothing is begun twice. As soon as they are through, all the others have their turn, and what is not due stays alone.
    const next = readDueSources(new Date()); await open(); await next;
    for (let i = 0; i < 5 && (await sql("select 1 from frondsight.sources where name <> 'h' and coalesce(last_ok_at, '-infinity') < last_started_at")).length; i++) await readDueSources(new Date());
    expect(contacted().sort()).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    expect(await sql("select name from frondsight.sources where last_ok_at > now() - interval '2 minutes' and last_error is null order by name")).toEqual(["a", "b", "c", "d", "e", "f", "g"].map(name => ({ name })));
    await readDueSources(new Date()); expect(contacted()).toHaveLength(7);
    // Six minutes later all of them are due again.
    await readDueSources(new Date(Date.now() + 6 * 60_000)); await vi.waitFor(() => expect(contacted()).toHaveLength(15), 20_000);
  });

  it("does not begin a second time what is still being read", async () => {
    const a = await has("a", read(60)), b = await has("b", read(50), a.workspace);
    await shut(); await readDueSources(new Date()); await askForRead(a.site, a.id);
    const second = readDueSources(new Date()); await new Promise(resolve => setTimeout(resolve, 500)); expect(contacted()).toEqual(["a"]);
    // The other one follows at once. Somebody asked for the first one while it ran, so it comes once more after that.
    await open(); await second; await readDueSources(new Date()); expect(contacted()).toEqual(["a", "b", "a"]);
    expect([await at(a.id), await at(b.id)]).toEqual([expect.objectContaining({ doing: "read" }), expect.objectContaining({ doing: "read" })]);
  });

  it("reads what was asked for, also when the clock of this server is behind the one of the database", async () => {
    const { id, site } = await has("a", read(3)); await askForRead(site, id);
    await readDueSources(new Date(Date.now() - 3_600_000)); expect(contacted()).toEqual(["a"]);
  });

  it("leaves alone what is paused, closed, suspended or over", async () => {
    await has("a", { enabled: false }); await has("b"); await sql("update frondsight.sites set closed_at = now() where id = 'site-b'"); await has("c", {}, await workspaceIn("closed")); await has("d", {}, await workspaceIn("suspended"));
    await has("e", {}, await workspaceIn("ended", { ended_at: inDays(-15) })); await has("f", {}, await workspaceIn("new"));
    await readDueSources(new Date()); expect(contacted()).toEqual([]); expect(await sql("select 1 from frondsight.sources where last_started_at is not null")).toEqual([]);
    // Two weeks are left after the end, and a payment that is late stops nothing.
    await has("g", {}, await workspaceIn("ended", { ended_at: inDays(-13) })); await has("h", {}, await workspaceIn("past_due"));
    await readDueSources(new Date()); expect(contacted().sort()).toEqual(["g", "h"]);
  });

  it("does nothing on an install of your own, where the page reads", async () => {
    await makeSite("s1"); back(); const id = await connect(only("notes")); await fill({ notes: 5 });
    await readDueSources(new Date()); expect(await sourceOf(id)).toMatchObject({ last_started_at: null }); expect(await at(id)).toMatchObject({ doing: "waiting", due_at: null, url_env: "SOURCE_TURNS_URL", address: null });
    expect(await syncSource(id)).toMatchObject({ events: 5 }); expect(await at(id)).toMatchObject({ doing: "read", due_at: null });
  });

  it("goes on with the others when something goes wrong with one of them", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {}), { gate } = (globalThis as any).__frondsightSources;
    await has("a", read(60)); await has("b", read(50)); await has("c", { ...read(70), mapping: JSON.stringify({ events: "nonsense" }) }); await has("d", { ...read(30), address_enc: "v1:nonsense" }); await has("e", read(20));
    vi.spyOn(gate, "run").mockRejectedValueOnce(new Error("Our own database is gone."));
    await readDueSources(new Date()); expect(contacted().sort()).toEqual(["b", "e"]); expect(said.mock.calls).toEqual([["[frondsight] a connected database could not be read:", "Our own database is gone."]]);
    const errors = Object.fromEntries((await sql("select name, last_error from frondsight.sources order by name")).map(row => [row.name, row.last_error]));
    expect(errors).toEqual({ a: null, b: null, c: expect.any(String), d: expect.stringMatching(/address/), e: null });
    // The next call takes the first one again.
    await readDueSources(new Date()); expect(contacted()).toContain("a");
  });

  it("knows for each of them what it does and when it comes next", async () => {
    const { id } = await has("a", { created_at: ago(90) }), set = (state: Record<string, Date | string | boolean | null>) => sql(`update frondsight.sources set ${Object.keys(state).map((name, i) => `${name} = $${i + 2}`).join(", ")} where id = $1`, [id, ...Object.values(state)]);
    /** What it does, and how many minutes after the last read began. */
    const next = async () => { const { doing, due_at, last_started_at, created_at } = await at(id); return [doing, Math.round((due_at!.getTime() - (last_started_at ?? created_at).getTime()) / 6_000) / 10]; };
    expect(await next()).toEqual(["waiting", 0]);
    await set(read(60)); expect(await next()).toEqual(["read", 5.1]);
    // Asked for five minutes after that. It keeps its place in line by when it was asked for.
    await set({ wanted_at: ago(55) }); expect(await next()).toEqual(["waiting", 5]);
    await set({ last_started_at: ago(50) }); expect(await next()).toEqual(["reading", 2]);
    await set({ last_ok_at: ago(49) }); expect(await next()).toEqual(["read", 6]);
    await set({ enabled: false }); expect((await next())[0]).toBe("paused");
    await set({ enabled: true, mapping: JSON.stringify(only("logs")) }); expect(await next()).toEqual(["read", 61]);
    await set({ mapping: JSON.stringify(only("logs", "orgs")) }); expect(await next()).toEqual(["read", 6]);
  });

  it("waits longer the longer it fails, up to a day", async () => {
    const begin = Date.parse("2026-01-05T12:00:00Z"), { id } = await has("a", { created_at: new Date(begin - 86_400_000), last_started_at: new Date(begin), last_ok_at: new Date(begin), last_error: "Test" });
    const pauses: number[] = [];
    for (let time = begin + 300_000, n = 0; n < 80; n++) {
      await sql("update frondsight.sources set last_started_at = $2 where id = $1", [id, new Date(time)]);
      const due = (await at(id)).due_at!.getTime(); pauses.push((due - time) / 60_000); time = due;
    }
    expect(pauses.slice(0, 12)).toEqual([5, 10, 20, 40, 60, 60, 60, 60, 60, 60, 60, 60]); expect([...pauses].sort((a, b) => a - b)).toEqual(pauses); expect(pauses.at(-1)).toBe(1_440);
    expect(await at(id)).toMatchObject({ doing: "failed", last_error: "Test" });
    // Somebody who asks for it does not wait, and it begins to count anew from there.
    const asked = new Date(begin + 86_400_000 * 100); await sql("update frondsight.sources set wanted_at = $2 where id = $1", [id, asked]); expect(await at(id)).toMatchObject({ doing: "waiting", due_at: asked });
    await sql("update frondsight.sources set last_started_at = $2 where id = $1", [id, new Date(asked.getTime() + 1)]); expect((await at(id)).due_at).toEqual(new Date(asked.getTime() + 300_001));
  });
});

describe("a day to start from", () => {
  const mapping = only("orgs", "subs", "notes", "asks"), start = (...where: unknown[]) => parseMapping({ events: [{ ...LINES.events[0], where }], leads: [LINES.leads[0]] });
  it("is a condition on everything that happened at one moment, and can be taken out again", () => {
    const from = startFrom(mapping, "2026-01-31");
    expect(from.events![0].where).toEqual([{ column: "created_at", op: "gt", value: "2026-01-31" }]); expect(from.leads![0].where).toEqual([{ column: "asked_at", op: "gt", value: "2026-01-31" }]);
    expect([from.accounts, from.subscriptions]).toEqual([mapping.accounts, mapping.subscriptions]); expect(parseMapping(from)).toEqual(parseMapping(JSON.parse(JSON.stringify(from))));
    expect([startOf(mapping), startOf(from), startOf(only("orgs"))]).toEqual([null, "2026-01-31", null]);
    expect(startFrom(startFrom(from, "2026-05-01"), null)).toEqual(mapping); expect(startOf(startFrom(from, "2026-05-01"))).toBe("2026-05-01"); expect(startFrom({}, "2026-01-31")).toEqual({});
  });
  it("leaves the other conditions alone, and says nothing when a line has none", () => {
    const others = [{ column: "state", op: "eq", value: "done" }, { column: "id", op: "gt", value: 7 }, { column: "created_at", op: "lt", value: "2026-12-31" }], with_ = start(...others);
    expect(startFrom(with_, "2026-01-31").events![0].where).toEqual([...others, { column: "created_at", op: "gt", value: "2026-01-31" }]); expect(startFrom(startFrom(with_, "2026-01-31"), null)).toEqual(with_);
    expect(startOf(start({ column: "created_at", op: "gt", value: "2026-01-31" }))).toBeNull();
  });
});
