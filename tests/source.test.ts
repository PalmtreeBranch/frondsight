import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, hostedOn, inDays, insert, makeSite, own, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { expectCounted } from "./recount.ts";
import { front, leave, network } from "./strangers.ts";
import { staleSource } from "../lib/alerts/rules.ts";
import { pool, tx } from "../lib/core/db.ts";
import { decrypt } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { setupState } from "../lib/setup.ts";
import type { Place } from "../lib/sync/address.ts";
import { addSource, changeSource, formerMapping, removeSource } from "../lib/sync/change.ts";
import { checkSource, exploreSource } from "../lib/sync/check.ts";
import { openSource, placeOf } from "../lib/sync/connection.ts";
import { samePlace } from "../lib/sync/known.ts";
import { grantSql, parseMapping, type Mapping } from "../lib/sync/mapping.ts";
import { readSource, syncSoon, syncSource } from "../lib/sync/run.ts";
import { listSources } from "../lib/sync/status.ts";
import { usageOf } from "../lib/usage/meter.ts";

/** Looks like it was made for something else. */
const ROLE = own("test_reporting");
const tasks = { name: "tasks", table: "crm.tasks", id: "id", cursor: "updated_at", event: "task_created", time: "created_at", account: "project_id", through: [{ table: "crm.projects", id: "id", account: "org_id" }], user: "made_by", props: { status: "status" } };
const comments = { name: "comments", table: "crm.comments", id: ["task_id", "no"], event: "comment_added", time: "created_at", account: "task_id", through: [{ table: "crm.tasks", id: "id", account: "project_id" }, { table: "crm.projects", id: "id", account: "org_id" }] };
const orgs = { name: "orgs", table: "crm.orgs", id: "id", account: "id", created_at: "created_at", props: { plan: "plan", size: "size" }, exclude_when: [{ column: "kind", op: "eq", value: "demo" }], attribution: { utm_source: "came_from" } };
const mapping = parseMapping({ accounts: [orgs], events: [tasks, comments] });
/** The same mapping with something else in it. */
const but = (edit: (next: any) => void): Mapping => { const next = structuredClone(mapping) as any; edit(next); return parseMapping(next); };

beforeAll(async () => {
  await admin(`drop schema if exists crm cascade; create schema crm;
    create table crm.orgs (id text primary key, name text, plan text, size int, kind text, came_from text, created_at timestamptz);
    create table crm.projects (id int primary key, org_id text references crm.orgs, title text);
    create table crm.tasks (id int primary key, project_id int, made_by text, title text, status text, created_at timestamptz not null, updated_at timestamptz not null, due_at timestamptz);
    create table crm.comments (task_id int, no int, body text, created_at timestamptz, primary key (task_id, no));
    do $$ begin if exists (select 1 from pg_roles where rolname = '${ROLE}') then execute 'drop owned by ${ROLE}'; else create role ${ROLE} login; end if; end $$; alter role ${ROLE} password 'secret';`);
  const url = new URL(process.env.TEST_DATABASE_URL!); url.username = ROLE; url.password = "secret";
  process.env.SOURCE_CRM_URL = process.env.TEST_DATABASE_URL; process.env.SOURCE_LIMITED_URL = url.href;
});
beforeEach(async () => {
  await reset();
  await admin(`truncate crm.orgs, crm.projects, crm.tasks, crm.comments;
    insert into crm.orgs values ('o1', 'Anna AB', 'pro', 4, 'live', 'google', '2026-11-01'), ('o2', 'Bo AB', 'free', 9, 'demo', null, '2026-11-02');
    insert into crm.projects values (1, 'o1', 'Secret plan'), (2, 'o2', 'Other');
    insert into crm.tasks values (10, 1, 'u1', 'Call Anna', 'open', '2026-11-03', '2026-11-03'), (11, 2, 'u2', 'Call Bo', 'done', '2026-11-04', '2026-11-04'), (12, 99, null, 'Nobody', 'open', '2026-11-05', '2026-11-05'), (13, 99, 'u3', 'Somebody', 'open', '2026-11-06', '2026-11-06');
    insert into crm.comments values (10, 1, 'Hi', '2026-11-07'), (10, 2, 'Hi again', '2026-11-08'), (11, 1, 'Yes', '2026-11-09');`);
  await makeSite();
});
afterAll(async () => { await admin(`drop schema crm cascade; drop owned by ${ROLE}; drop role ${ROLE}`); await stop(); });

const connect = async (own = mapping) => { const [{ id }] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'CRM', 'SOURCE_CRM_URL', $1) returning id", [JSON.stringify(own)]), result = await syncSource(id); expect(result.error).toBeUndefined(); return id as string; };
const change = async (id: string, next: Mapping, forget = false) => { const removed = await changeSource("s1", id, { name: "CRM", url_env: "SOURCE_CRM_URL", mapping: next }, forget); await syncSoon(id); return removed; };
const known = async (table: string) => (await sql("select exists (select 1 from pg_stats where schemaname = 'frondsight' and tablename = $1) as yes", [table]))[0].yes;
const events = () => sql("select name, account_id as account, user_id as \"user\", props->>'status' as status from frondsight.events order by ts, name");
const account = async (id: string) => (await sql("select props, excluded, utm_source from frondsight.accounts where id = $1", [id]))[0];

it("finds the customer through other tables, and keeps a row that at least names a person", async () => {
  await connect();
  expect(await events()).toEqual([
    { name: "task_created", account: "o1", user: "u1", status: "open" }, { name: "task_created", account: "o2", user: "u2", status: "done" }, { name: "task_created", account: null, user: "u3", status: "open" },
    { name: "comment_added", account: "o1", user: null, status: null }, { name: "comment_added", account: "o1", user: null, status: null }, { name: "comment_added", account: "o2", user: null, status: null },
  ]);
  expect(JSON.stringify([await sql("select * from frondsight.events"), await sql("select * from frondsight.accounts")])).not.toMatch(/Anna|Secret|Hi again/);
});

it("carries an edit over to rows that were read before", async () => {
  const id = await connect(); await admin("insert into crm.orgs values ('o3', 'Cia AB', 'pro', 2, 'live', null, now())");
  await change(id, but(next => { next.events[0].event = "job_added"; delete next.events[0].props; }));
  // The read after a change goes through all lines, and not only through the one that says something else.
  expect((await events()).filter(event => event.name === "job_added")).toHaveLength(3); expect(await account("o3")).toMatchObject({ props: { plan: "pro", size: 2 } });
  expect((await events()).some(event => event.status || event.name === "task_created")).toBe(false);
  // Other rows than before: the ones that do not count any more are gone.
  await change(id, but(next => { next.events[0].where = [{ column: "status", op: "eq", value: "done" }]; }));
  expect((await events()).filter(event => event.name === "task_created")).toEqual([{ name: "task_created", account: "o2", user: "u2", status: "done" }]);
  // A line that is gone leaves its events, unless they are taken back as well.
  expect(await change(id, but(next => { next.events.splice(1, 1); }))).toEqual({ events: 1, accounts: 0, subscriptions: 0, leads: 0 });
  expect((await events()).filter(event => event.name === "comment_added")).toHaveLength(3);
  await change(id, mapping);
  expect(await change(id, but(next => { next.events.splice(1, 1); }), true)).toMatchObject({ events: 3 });
  expect((await events()).map(event => event.name)).toEqual(["task_created", "task_created", "task_created"]);
});

it("takes back what a line said about an account when it no longer says it", async () => {
  const id = await connect();
  expect(await account("o1")).toEqual({ props: { plan: "pro", size: 4 }, excluded: false, utm_source: "google" });
  expect(await account("o2")).toMatchObject({ excluded: true });
  await sql("insert into frondsight.accounts (site_id, id, excluded, excluded_by) values ('s1', 'by-hand', true, 'manual')");
  await change(id, but(next => { delete next.accounts[0].props.size; delete next.accounts[0].exclude_when; delete next.accounts[0].attribution; }));
  expect(await account("o1")).toEqual({ props: { plan: "pro" }, excluded: false, utm_source: null });
  expect(await account("o2")).toMatchObject({ excluded: false });
  expect(await account("by-hand")).toMatchObject({ excluded: true });
  // Without the whole line, what it said last stays, unless that is taken back too.
  await change(id, mapping); await change(id, but(next => { delete next.accounts; }));
  expect(await account("o1")).toEqual({ props: { plan: "pro", size: 4 }, excluded: false, utm_source: "google" });
  await change(id, mapping); await change(id, but(next => { delete next.accounts; }), true);
  expect(await account("o1")).toEqual({ props: {}, excluded: false, utm_source: null });
  expect(await account("o2")).toMatchObject({ excluded: false });
});

it("does not read a paused database because its mapping was edited", async () => {
  const id = await connect();
  await sql("update frondsight.sources set enabled = false");
  await change(id, but(next => { next.events[0].event = "job_added"; }));
  expect((await events()).some(event => event.name === "job_added")).toBe(false);
  await sql("update frondsight.sources set enabled = true"); await syncSource(id);
  expect((await events()).filter(event => event.name === "job_added")).toHaveLength(3);
});

it("ends with the new mapping, also when the old one was still being read", async () => {
  await admin("insert into crm.tasks select n, 1, 'u1', 'x', 'open', '2026-10-01'::timestamptz + n * interval '1 second', '2026-10-01'::timestamptz + n * interval '1 second' from generate_series(1000, 13000) n");
  const [{ id }] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'CRM', 'SOURCE_CRM_URL', $1) returning id", [JSON.stringify(mapping)]), first = syncSource(id);
  await new Promise(resolve => setTimeout(resolve, 60));
  await admin("delete from pg_statistic where starelid = 'frondsight.events'::regclass");
  await change(id, but(next => { next.events[0].event = "job_added"; }));
  await first;
  expect(await sql("select name, count(*) as n from frondsight.events group by 1 order by 1")).toEqual([{ name: "comment_added", n: 3 }, { name: "job_added", n: 12004 }]);
  // After that many new rows Postgres has looked at them. Without it, every page would be slow until it does.
  expect(await known("events")).toBe(true);
});

it("takes back what a database brought, and leaves what is known from elsewhere", async () => {
  const id = await connect(), site = (await siteById("s1", true))!;
  expect(await recordServerEvents(site, [{ event: "report_exported", accountId: "o1", userId: "u1", timestamp: "2026-12-01T10:00:00Z" }])).toMatchObject({ accepted: 1 });
  await sql("insert into frondsight.accounts (site_id, id) values ('s1', 'by-hand')");
  expect(await removeSource("s1", id, true)).toEqual({ events: 6, accounts: 1, subscriptions: 0, leads: 0 });
  expect((await events()).map(event => event.name)).toEqual(["report_exported"]);
  expect(await sql("select id, props, excluded, utm_source from frondsight.accounts order by id")).toEqual(["by-hand", "o1"].map(id => ({ id, props: {}, excluded: false, utm_source: null })));
  expect(await sql("select id from frondsight.users order by id")).toEqual([{ id: "u1" }]);
  // Without that, only the connection goes.
  const again = await connect();
  expect(await removeSource("s1", again)).toEqual({ events: 0, accounts: 0, subscriptions: 0, leads: 0 });
  expect(await events()).toHaveLength(7);
  expect(await sql("select count(*) as n from frondsight.sources")).toEqual([{ n: 0 }]);
});

it("shows one real row of each line, and says what is odd about the rest", async () => {
  await admin("insert into crm.tasks values (20, 1, 'u1', 'Later', 'open', now() + interval '2 days', now()); update crm.tasks set made_by = 'anna@example.com' where id = 13; insert into crm.comments values (12, 1, 'Lost', '2026-11-10')");
  const site = await makeSite("s3"), check = await checkSource("SOURCE_CRM_URL", mapping, site);
  expect(check).toMatchObject({ ok: true, problems: [], mighty: true, denied: false });
  expect(check.counts).toEqual([{ stream: "orgs", table: "crm.orgs", rows: 2 }, { stream: "tasks", table: "crm.tasks", rows: 4 }, { stream: "comments", table: "crm.comments", rows: 4 }]);
  const row = Object.fromEntries(check.examples.map(item => [item.stream, item.row]));
  expect(row.orgs).toMatchObject({ id: "o2", props: { plan: "free", size: 9 }, excluded: true });
  expect(row.comments).toMatchObject({ id: "11 1", name: "comment_added", account: "o2" });
  // The newest task is about a project that is gone, and its person is an address. That row would not be stored, so another one is shown.
  expect(row.tasks).toMatchObject({ id: "11", account: "o2", user: "u2", props: { status: "done" } });
  expect(JSON.stringify(check)).not.toMatch(/anna@|Anna|Secret/);
  expect(check.warnings.join("\n")).toMatch(/^tasks: some rows are dated in the future/m);
  expect(check.warnings).toContain("comments: rows that lead to no account are left out.");
  // Two tables that both say what the plan is, and conditions that no row could be tested by.
  const odd = await checkSource("SOURCE_CRM_URL", but(next => { next.accounts.push({ name: "more", table: "crm.projects", id: "id", account: "org_id", props: { plan: "title" } }); }), site);
  expect(odd.warnings.join("\n")).toMatch(/"plan" is kept from crm\.orgs and from crm\.projects/);
  const wrong = (value: unknown, column: string) => checkSource("SOURCE_CRM_URL", but(next => { next.events[0].where = [{ column, op: "gt", value }]; }), site).then(result => result.problems.join());
  expect(await wrong("soon", "created_at")).toContain("Write a date"); expect(await wrong("many", "id")).toContain("Write a number"); expect(await wrong("a", "status")).toContain("only numbers and dates"); expect(await wrong("2026-01-31", "created_at")).toBe("");
});

it("lists what a user without rights may not read, and gives the SQL that changes exactly that", async () => {
  const seen = await exploreSource("SOURCE_LIMITED_URL"), denied = await checkSource("SOURCE_LIMITED_URL", mapping);
  expect(seen.tables.find(table => table.name === "crm.tasks")?.columns.every(column => !column.allowed)).toBe(true);
  expect(denied).toMatchObject({ ok: false, denied: true, mighty: false, user: ROLE });
  expect(denied.problems.join("\n")).toMatch(/no right to read .*org_id in crm\.projects/);
  const grants = grantSql(mapping, { role: ROLE });
  // Somebody else's user only gets the right to read. A login that has to write would break if it became read only.
  expect(grants).not.toMatch(/create role|alter role/);
  await admin(grants); await admin(grants);
  expect(await checkSource("SOURCE_LIMITED_URL", mapping)).toMatchObject({ ok: true, denied: false, problems: [] });
  const reader = await openSource("SOURCE_LIMITED_URL");
  await expect(reader.read("select title from crm.tasks")).rejects.toThrow(/permission denied/);
  await expect(reader.read("select name from crm.orgs")).rejects.toThrow(/permission denied/);
  await reader.end();
  // Our own user is made the first time, and keeps its password when the SQL runs again.
  const role = own("frondsight_maker"), ours = grantSql(mapping, { role }).replace("CHANGE_ME", "first"), password = () => admin(`select rolpassword from pg_authid where rolname = '${role}'`).then(result => result.rows[0].rolpassword);
  await admin(ours); const before = await password(); await admin(ours.replace("first", "second"));
  expect(await password()).toBe(before);
  await admin(`drop owned by ${role}; drop role ${role}`);
});

describe("a database that a customer gave the address of", () => {
  const { pathname } = new URL(process.env.TEST_DATABASE_URL!), PASSWORD = "sesame-of-the-reader";
  const address = (host = "db.example.com", password = PASSWORD, user = ROLE, port = 5432) => `postgres://${user}:${password}@${host}:${port}${pathname}`, place = (...where: Parameters<typeof address>) => ({ address: address(...where) });
  let workspace: string, seen: ReturnType<typeof network>, back = () => {};
  beforeEach(async () => {
    back = hostedOn(); await reset(); workspace = await workspaceIn("active"); await makeSite("s1", { workspace_id: workspace });
    await admin(`alter role ${ROLE} password '${PASSWORD}'; grant usage on schema crm to ${ROLE}; grant select on all tables in schema crm to ${ROLE}`);
    const port = await front(); seen = network({ "db.example.com": ["8.8.8.8"], "two.example.com": ["8.8.4.4"], "three.example.com": ["1.1.1.1"] }, { "8.8.8.8": port, "8.8.4.4": port, "1.1.1.1": port });
  });
  afterEach(async () => { back(); await leave(); await admin(`revoke all on all tables in schema crm from ${ROLE}; revoke all on schema crm from ${ROLE}; alter role ${ROLE} password 'secret'`); });
  const add = (next: Partial<Parameters<typeof addSource>[1]> = {}, forget = false, site = "s1") => addSource(site, { name: "CRM", mapping, place: place(), ...next }, forget);
  const read = async (id: string) => { const result = await readSource(id); expect(result.error).toBeUndefined(); expect(result.skipped).toBeUndefined(); await expectCounted(workspace); return result; };
  const row = async (id: string) => (await sql("select * from frondsight.sources where id = $1", [id]))[0];
  const refusedBy = (work: Promise<unknown>) => work.then(() => "nobody", (error: Error) => error.message);
  /** No limit on how often somebody may look, where a test is about something else. */
  const freely = () => vi.spyOn(limits.connect, "allow").mockReturnValue(true);
  afterEach(() => vi.restoreAllMocks());

  it("is kept so that nobody can read it, and read as soon as it is there", async () => {
    const id = await add({ place: { address: `  "${address()}?application_name=app&connect_timeout=5" ` } }), stored = await row(id);
    expect(stored).toMatchObject({ url_env: null, last_started_at: null, wanted_at: expect.any(Date) });
    expect(JSON.stringify(await sql("select * from frondsight.sources"))).not.toContain(PASSWORD);
    // Only what is known to be harmless is kept, and what was left over in the address is not.
    expect(decrypt(stored.address_enc)).toMatch(new RegExp(`^${address()}(\\?|$)`)); expect(decrypt(stored.address_enc)).not.toMatch(/application_name|connect_timeout/);
    expect(await read(id)).toMatchObject({ events: 6 }); expect(await events()).toHaveLength(6);
  });

  it("is not kept for a user who could change something, or where it cannot be reached", async () => {
    await admin(`grant insert on crm.tasks to ${ROLE}`);
    expect(await refusedBy(add())).toBe(`${ROLE} could also change your data, and an address is only kept here when its user can do nothing but read. Run the SQL from the preview in your database, and give the address with the user that it makes.`);
    expect(await refusedBy(add({ place: place("db.example.com", "wrong") }))).toMatch(/^The user name or the password is wrong/);
    expect(await refusedBy(add({ place: { address: "postgres://a:b@10.0.0.7:5432/x" } }))).toMatch(/private address/);
    expect(await refusedBy(add({ place: { env: "SOURCE_CRM_URL" } }))).toBe("Paste the address of your database.");
    expect(await refusedBy(add({ place: undefined }))).toBe("Paste the address of your database.");
    expect(await sql("select 1 from frondsight.sources")).toEqual([]);
    await admin(`revoke insert on crm.tasks from ${ROLE}`); const id = await add(), before = await row(id);
    // The same holds for another address of one that is there already. It then stays as it was.
    await admin(`grant insert on crm.tasks to ${ROLE}`);
    expect(await refusedBy(changeSource("s1", id, { name: "New", mapping, place: place("two.example.com") }))).toMatch(/could also change your data/);
    expect(await row(id)).toEqual(before);
  });

  it("is refused on an install of your own, and a setting is refused on a hosted one", async () => {
    back(); await makeSite("own");
    expect(await refusedBy(add({}, false, "own"))).toMatch(/^Put the address of the database into .env/);
    const id = await addSource("own", { name: "CRM", url_env: "SOURCE_CRM_URL", mapping });
    expect(await refusedBy(changeSource("own", id, { name: "CRM", mapping, place: place() }))).toMatch(/^Put the address of the database into .env/);
    expect(await syncSource(id)).toMatchObject({ events: 6 });
    // It was there before this install was a hosted one, so it goes on being read. Nobody can point it at another setting.
    back = hostedOn(); await sql("update frondsight.sites set workspace_id = $1 where id = 'own'", [workspace]); await admin("insert into crm.tasks values (15, 1, 'u1', 'New', 'open', now(), now())");
    expect(await readSource(id)).toMatchObject({ events: 1 });
    const how = /^This database is connected through a setting of this server/;
    expect(await refusedBy(changeSource("own", id, { name: "CRM", mapping }))).toMatch(how); expect(await refusedBy(changeSource("own", id, { name: "CRM", mapping, url_env: "SOURCE_LIMITED_URL" }))).toBe("Paste the address of your database.");
    await changeSource("own", id, { name: "CRM", mapping, place: place() }); expect(await row(id)).toMatchObject({ url_env: null, address_enc: expect.any(String) });
    expect(await readSource(id)).toMatchObject({ events: 0 }); expect(await events()).toHaveLength(7);
    // Back on an install of your own, it says what to do.
    back(); expect((await syncSource(id)).error).toMatch(/^This database was connected by its address, and only a hosted install keeps those/);
    const { last_ok_at } = await row(id); expect(last_ok_at).toEqual(expect.any(Date));
    await changeSource("own", id, { name: "CRM", mapping, url_env: "SOURCE_CRM_URL" }); expect(await row(id)).toMatchObject({ last_ok_at, wanted_at: null }); expect((await syncSource(id)).error).toBeUndefined();
    // Whoever runs it can connect the same one twice, as ever.
    await addSource("own", { name: "Twice", mapping, url_env: "SOURCE_CRM_URL" }); expect((await listSources("own")).map(source => source.name)).toEqual(["CRM", "Twice"]);
    // And several changes at once come one after the other there.
    expect(await Promise.all(["One", "Two", "Three", "Four"].map(name => refusedBy(changeSource("own", id, { name, mapping, url_env: "SOURCE_CRM_URL" }))))).toEqual(Array(4).fill("nobody"));
  });

  it("is connected to a site once, however it is written, and to another site as well", async () => {
    freely(); await add();
    const twice = 'This database is connected to this site already, as "CRM". Add to what is read there instead.';
    for (const same of [address(), `${address("DB.example.com")}?sslmode=require`, address().replace("postgres://", "postgresql://")]) expect(await refusedBy(add({ place: { address: same } }))).toBe(twice);
    const other = await add({ name: "Other", place: place("two.example.com") });
    expect(await refusedBy(changeSource("s1", other, { name: "Other", mapping, place: place() }))).toBe(twice);
    await makeSite("s2", { workspace_id: workspace }); await add({}, false, "s2");
    // A double click finds the first one there.
    const both = await Promise.all([1, 2].map(() => refusedBy(add({ name: "Third", place: place("three.example.com") }))));
    expect(both.sort()).toEqual(["This database is connected to this site already, as \"Third\". Add to what is read there instead.", "nobody"]);
    expect(await sql("select 1 from frondsight.sources where site_id = 's1'")).toHaveLength(3);
  });

  it("is the same one for whoever signs in, and another one with a port, a name, a project or an endpoint of its own", () => {
    const same = (one: string, others: string[]) => others.map(other => samePlace({ address: `postgres://${one}` }, { address: `postgres://${other}` }));
    expect(same("ann:one@db.example.com:5432/app", ["bob:two@DB.example.com/app?sslmode=verify-full&channel_binding=require", "ann:one@db.example.com:5432/app?application_name=x"])).toEqual([true, true]);
    expect(same("ann:one@db.example.com:5432/app", ["ann:one@db.example.com:5433/app", "ann:one@db.example.com:5432/other", "ann:one@db2.example.com:5432/app", "ann:one@db.example.com:5432/app?options=endpoint%3Dep-one"])).toEqual([false, false, false, false]);
    // Everybody shares the host of such a pooler. Which database is meant stands behind the name of the user, or in the options.
    expect(same("ann.one:x@pooler.example.com:6543/app", ["bob.one:y@pooler.example.com:6543/app", "ann.two:x@pooler.example.com:6543/app", "ann:x@pooler.example.com:6543/app"])).toEqual([true, false, false]);
    expect(same("ann:x@db.example.com/app?options=project%3Done", ["bob:y@db.example.com/app?options=project%3Done", "ann:x@db.example.com/app?options=project%3Dtwo"])).toEqual([true, false]);
    // A setting of this server and an address can lead to the same one, and two that nobody can read say nothing.
    process.env.SOURCE_SAME_URL = "postgres://ann:one@db.example.com:5432/app"; expect(samePlace({ env: "SOURCE_SAME_URL" }, { address: "postgres://bob:two@db.example.com:5432/app" })).toBe(true); delete process.env.SOURCE_SAME_URL;
    expect(samePlace({ address: "nonsense" }, { address: "nonsense" })).toBe(false);
  });

  it("has only so many places", async () => {
    freely(); await makeSite("s2", { workspace_id: await workspaceIn("trial") });
    const hosts = ["db.example.com", "two.example.com", "three.example.com"], tries = await Promise.all(hosts.map(host => refusedBy(add({ place: place(host) }, false, "s2"))));
    const full = "During the trial a workspace has room for 2 databases. Choose a plan to add more."; expect(tries.sort()).toEqual([full, "nobody", "nobody"]);
    // Nobody knocks at one more, whatever was typed in.
    const { opened } = seen, times = opened.length; for (const where of [place("three.example.com"), { address: "nonsense" }, { env: "SOURCE_CRM_URL" }]) expect(await refusedBy(add({ place: where }, false, "s2"))).toBe(full); expect(opened).toHaveLength(times);
  });

  it("stays where it is when only what is read changes, and nobody knocks there for that", async () => {
    const id = await add(); await read(id); const { opened } = seen, times = opened.length, before = await row(id);
    const removed = await changeSource("s1", id, { name: "Our CRM", mapping: but(next => { next.events.pop(); next.events[0].event = "job_added"; }) }, true);
    expect(removed).toMatchObject({ events: 3 }); await expectCounted(workspace); expect(opened).toHaveLength(times);
    expect(await row(id)).toMatchObject({ name: "Our CRM", address_enc: before.address_enc, wanted_at: expect.any(Date), last_error: null, version: before.version + 1 }); expect((await listSources("s1"))[0].doing).toBe("waiting");
    await read(id); expect((await events()).map(event => event.name)).toEqual(["job_added", "job_added", "job_added"]);
  });

  it("makes the alerts wait after a change until all that is read anew is there", async () => {
    freely(); const id = await add(), waits = async () => (await staleSource("s1")) !== null, save = (next: Mapping, at?: Place) => changeSource("s1", id, { name: "CRM", mapping: next, ...(at ? { place: at } : {}) });
    await read(id); expect(await waits()).toBe(false);
    // Another name, another password, or a line less. All that is still read was there already.
    const less = but(next => { next.events.pop(); });
    await changeSource("s1", id, { name: "Our CRM", mapping }); expect(await waits()).toBe(false); await save(mapping, place()); expect(await waits()).toBe(false); await save(less); expect(await waits()).toBe(false);
    // One more, other rows of the same table, another name for what happened, and another database, one after the other. What was connected stays connected.
    const some = but(next => { next.events[0].where = [{ column: "status", op: "eq", value: "done" }]; }), renamed = but(next => { Object.assign(next.events[0], some.events![0], { event: "job_added" }); });
    for (const change of [() => save(mapping), () => save(some), () => save(renamed), () => save(renamed, place("two.example.com"))]) {
      await change(); expect(await waits()).toBe(true); expect((await setupState((await siteById("s1"))!)).server).toBe(true); await read(id); expect(await waits()).toBe(false);
    }
    // One that was never read to its end stays one.
    await sql("update frondsight.sources set last_ok_at = null"); await save(less); await save(mapping); expect(await row(id)).toMatchObject({ last_ok_at: null });
  });

  it("goes on from its place with another password, and looks at every row again at another address", async () => {
    freely(); const id = await add(), places = async () => (await sql("select stream, cursor_ts from frondsight.source_cursors where cursor_ts is not null order by stream")).map(place => place.stream); await read(id);
    expect(await places()).toEqual(["tasks"]);
    await admin(`alter role ${ROLE} password 'another'`); expect((await readSource(id)).error).toMatch(/^The user name or the password is wrong/);
    expect((await listSources("s1"))[0]).toMatchObject({ doing: "failed", last_error: expect.stringMatching(/^The user name/) });
    await changeSource("s1", id, { name: "CRM", mapping, place: place("db.example.com", "another") }); expect((await listSources("s1"))[0]).toMatchObject({ doing: "waiting", last_error: null });
    expect(await places()).toEqual(["tasks"]); expect(await read(id)).toMatchObject({ events: 0 });
    await changeSource("s1", id, { name: "CRM", mapping, place: place("two.example.com", "another") }); expect(await places()).toEqual([]);
    // It is a copy, so nothing stands there twice.
    expect(await read(id)).toMatchObject({ events: 0 }); expect(await events()).toHaveLength(6);
  });

  it("is changed by one person at a time, and whoever clicks ten times hears it at once", async () => {
    const id = await add(), rename = (name: string) => refusedBy(changeSource("s1", id, { name, mapping })), busy = "This database is being changed right now. Try again in a moment.";
    let first: Promise<string> | undefined;
    await tx(async db => {
      // A page of a read that is being stored right now.
      await db.query("select 1 from frondsight.sources where id = $1 for share", [id]);
      first = rename("First");
      await vi.waitFor(async () => expect(await sql("select 1 from frondsight.leases where name = $1", [`source:${id}`])).toHaveLength(1));
      expect(await Promise.all([...Array.from({ length: 9 }, () => rename("Later")), refusedBy(removeSource("s1", id))])).toEqual(Array(10).fill(busy));
      expect(pool().waitingCount).toBe(0); expect(pool().totalCount - pool().idleCount).toBeLessThanOrEqual(2);
    });
    expect(await first).toBe("nobody"); expect((await row(id)).name).toBe("First"); expect(await rename("Later")).toBe("nobody");
  });

  it("carries on as the same one when it is connected again, whoever signs in to it", async () => {
    freely(); const id = await add({ mapping: but(next => { next.events.pop(); }) }); await read(id); const known = await events();
    await removeSource("s1", id); await expectCounted(workspace); expect(await events()).toEqual(known);
    const [former] = await sql("select * from frondsight.former_sources");
    expect(former).toMatchObject({ id, url_env: null, place_hash: expect.any(String) }); expect(JSON.stringify(former)).not.toMatch(/example\.com/);
    // Only this site knows of it.
    await makeSite("s2", { workspace_id: workspace }); expect(await formerMapping("s2", place())).toBeUndefined(); expect(await formerMapping("s1", place("two.example.com"))).toBeUndefined();
    await admin(`alter role ${ROLE} password 'another'`);
    expect((await formerMapping("s1", place("db.example.com", "another", "somebody")))?.events).toHaveLength(1);
    const elsewhere = await add({ name: "Copy", place: place("two.example.com", "another") }); expect(elsewhere).not.toBe(id); await removeSource("s1", elsewhere, true);
    expect(await add({ place: place("db.example.com", "another") })).toBe(id); expect(await sql("select 1 from frondsight.former_sources")).toEqual([]);
    expect(await read(id)).toMatchObject({ events: 3 }); expect(await events()).toHaveLength(6);
  });

  it("leaves nothing behind when all of it is taken back, not even in what was counted", async () => {
    const id = await add(); await read(id); expect((await usageOf(workspace)).past + (await usageOf(workspace)).events).toBe(6);
    expect(await removeSource("s2", id, true)).toEqual({ events: 0, accounts: 0, subscriptions: 0, leads: 0 });
    expect(await removeSource("s1", id, true)).toMatchObject({ events: 6, accounts: 2 });
    expect(await expectCounted(workspace)).toMatchObject({ events: 0, past: 0, pastBytes: 0, refused: 0 });
    expect(await sql("select sum(bytes) as bytes, sum(events) as events from frondsight.usage")).toEqual([{ bytes: 0, events: 0 }]);
    for (const table of ["accounts", "users", "events", "former_sources"]) expect(await sql(`select 1 from frondsight.${table}`), table).toEqual([]);
  });

  it("belongs to one site, and an id from elsewhere finds nothing", async () => {
    const id = await add(); await makeSite("s2"); expect(await placeOf("s1", id)).toEqual({ address: expect.stringContaining(address()) });
    for (const work of [() => changeSource("s2", id, { name: "Mine", mapping }), () => changeSource("s2", id, { name: "Mine", mapping, place: place() }), () => changeSource("s1", "nonsense", { name: "Mine", mapping }), () => placeOf("s2", id), () => placeOf("s1", "nonsense")]) expect(await refusedBy(work())).toBe("This database was disconnected in the meantime.");
    expect(await row(id)).toMatchObject({ name: "CRM", site_id: "s1" });
    // Nor does anybody hear that there is one, or how it is connected.
    const { id: older } = await insert("sources", { site_id: "s1", name: "Older", url_env: "SOURCE_CRM_URL", mapping: JSON.stringify(mapping) }); expect(await refusedBy(changeSource("s2", older, { name: "Mine", mapping }))).toBe("This database was disconnected in the meantime.");
    // And nothing is changed in a workspace that was closed a moment ago.
    await sql("update frondsight.workspaces set closed_at = now() where id = $1", [workspace]);
    for (const work of [() => changeSource("s1", id, { name: "Late", mapping }), () => add({ place: place("two.example.com") }), () => removeSource("s1", id)]) expect(await refusedBy(work())).toBe("This site no longer exists.");
  });

  it("counts right after every change of what is read", async () => {
    freely(); const id = await add(); await read(id);
    const steps: [Mapping, boolean][] = [
      [but(next => { delete next.accounts[0].props.size; next.events[0].props = {}; }), false], [mapping, false], [but(next => { next.events[0].where = [{ column: "status", op: "eq", value: "done" }]; }), false],
      [but(next => { delete next.accounts; }), false], [mapping, false], [but(next => { delete next.accounts; next.events.pop(); }), true], [mapping, false], [but(next => { next.accounts[0].props = { size: "plan" }; next.events[1].id = "no"; }), true],
    ];
    for (const [next, forget] of steps) { await changeSource("s1", id, { name: "CRM", mapping: next }, forget); await expectCounted(workspace); await read(id); }
  });

  it("takes off what was left out, together with the line that left it out", async () => {
    // All the room for what is from before the workspace was made is used up, by another site for instance.
    await insert("usage", { workspace_id: workspace, day: inDays(-500), events: 100_000_000 }); await admin("update crm.tasks set created_at = now() - interval '300 days'; update crm.comments set created_at = now() - interval '310 days'");
    const refused = async () => (await sql("select coalesce(sum(refused), 0) as n from frondsight.usage"))[0].n, id = await add(); expect((await readSource(id)).error).toBeUndefined();
    expect([await events(), await refused()]).toEqual([[], 6]);
    await changeSource("s1", id, { name: "CRM", mapping: but(next => { next.events.pop(); }) }); expect(await refused()).toBe(3);
    await removeSource("s1", id); expect(await refused()).toBe(0);
  });
});
