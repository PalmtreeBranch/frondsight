import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { admin, makeSite, reset, sql, stop } from "./helpers.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { changeSource, removeSource } from "../lib/sync/change.ts";
import { checkSource, exploreSource } from "../lib/sync/check.ts";
import { openSource } from "../lib/sync/connection.ts";
import { grantSql, parseMapping, type Mapping } from "../lib/sync/mapping.ts";
import { syncSoon, syncSource } from "../lib/sync/run.ts";

/** Roles belong to the whole server, so every test file has one of its own. This one looks like it was made for something else. */
const ROLE = "test_reporting";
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
  const id = await connect();
  await change(id, but(next => { next.events[0].event = "job_added"; delete next.events[0].props; }));
  expect((await events()).filter(event => event.name === "job_added")).toHaveLength(3);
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
  expect(await removeSource("s1", id, true)).toEqual({ events: 6, accounts: 1, subscriptions: 0, leads: 0 });
  expect((await events()).map(event => event.name)).toEqual(["report_exported"]);
  expect(await sql("select id, props, excluded, utm_source from frondsight.accounts order by id")).toEqual([{ id: "o1", props: {}, excluded: false, utm_source: null }]);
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
  const own = grantSql(mapping, { role: "frondsight_test_maker" }).replace("CHANGE_ME", "first"), password = () => admin("select rolpassword from pg_authid where rolname = 'frondsight_test_maker'").then(result => result.rows[0].rolpassword);
  await admin(own); const before = await password(); await admin(own.replace("first", "second"));
  expect(await password()).toBe(before);
  await admin("drop owned by frondsight_test_maker; drop role frondsight_test_maker");
});
