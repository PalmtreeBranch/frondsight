import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { admin, from, makeSite, own, reset, sql, stop } from "./helpers.ts";
import { readCatalog } from "../lib/sync/catalog.ts";
import { checkSource } from "../lib/sync/check.ts";
import { openSource } from "../lib/sync/connection.ts";
import { grantSql, parseMapping } from "../lib/sync/mapping.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { syncSource } from "../lib/sync/run.ts";
import { suggest } from "../lib/sync/suggest.ts";

/** Looks like the user that FrondSight makes for itself. */
const ROLE = own("frondsight_reader");

const mapping = parseMapping({
  accounts: [
    { name: "orgs", table: "shop.orgs", id: "id", cursor: "updated_at", account: "id", created_at: "created_at", props: { seats: "seats", trial: "trial" }, exclude_when: [{ column: "kind", op: "eq", value: "demo" }] },
    { name: "attribution", table: "shop.attribution", id: "org_id", account: "org_id", attribution: { utm_source: "utm_source", utm_medium: "utm_medium" } },
  ],
  events: [
    { name: "milestones", table: "shop.milestones", id: "id", cursor: "observed_at", event: { column: "name" }, time: "occurred_at", account: "org_id", props: { note: "note" } },
    { name: "invoices", table: "shop.invoices", id: "id", cursor: "updated_at", event: "invoice_paid", time: "paid_at", account: "org_id", revenue: { amount: "ore", currency: "SEK", divide_by: 100 }, where: [{ column: "method", op: "eq", value: "invoice" }, { column: "paid_at", op: "not_null" }] },
  ],
});

beforeAll(async () => {
  await admin(`
    drop schema if exists shop cascade; create schema shop;
    create table shop.orgs (id text primary key, name text, kind text, seats int, trial boolean, created_at timestamptz default now(), updated_at timestamptz default now());
    create table shop.attribution (org_id text primary key, utm_source text, utm_medium text);
    create table shop.milestones (id uuid primary key default gen_random_uuid(), org_id text, name text, note text, occurred_at timestamptz, observed_at timestamptz);
    create table shop.invoices (id int primary key, org_id text, method text, ore int, paid_at timestamptz, updated_at timestamptz);
    alter table shop.milestones enable row level security;`);
  await admin(`do $$ begin if exists (select 1 from pg_roles where rolname = '${ROLE}') then execute 'drop owned by ${ROLE}'; execute 'drop role ${ROLE}'; end if; end $$`);
  const url = new URL(process.env.TEST_DATABASE_URL!); url.username = ROLE; url.password = "secret";
  process.env.SOURCE_TEST_URL = url.href;
});
beforeEach(async () => { await reset(); await admin("truncate shop.orgs, shop.attribution, shop.milestones, shop.invoices"); });
afterAll(async () => { await admin(`drop owned by ${ROLE}; drop role ${ROLE}; drop schema shop cascade`); await stop(); });

const setup = async () => { await makeSite(); return (await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Shop', 'SOURCE_TEST_URL', $1) returning id", [JSON.stringify(mapping)]))[0].id as string; };

it("warns about row level security instead of reading nothing, and works once the generated SQL has run", async () => {
  await admin(grantSql(mapping, { role: ROLE }).replace("CHANGE_ME", "secret"));
  await admin("insert into shop.milestones (org_id, name, occurred_at, observed_at) values ('o1', 'signup_completed', now(), now())");
  const before = await checkSource("SOURCE_TEST_URL", mapping);
  expect(before.ok).toBe(false);
  expect(before.problems.join()).toMatch(/row level security on shop\.milestones hides every row/);
  await admin(grantSql(mapping, { role: ROLE, rls: true }).split("\n").filter(line => line.startsWith("create policy") && line.includes("milestones")).join("\n"));
  const after = await checkSource("SOURCE_TEST_URL", mapping);
  expect(after.problems).toEqual([]);
  // The restricted user cannot read a column that was not listed.
  const reader = await openSource("SOURCE_TEST_URL");
  await expect(reader.read("select name from shop.orgs")).rejects.toThrow(/permission denied/);
  await expect(reader.read("delete from shop.orgs")).rejects.toThrow();
  await reader.end();
});

it("blames a policy only when it hides the whole table, not when no row fits the conditions", async () => {
  await admin("insert into shop.milestones (org_id, name, occurred_at, observed_at) values ('o1', 'signup_completed', now(), now())");
  const canceled = parseMapping({ events: [{ name: "canceled", table: "shop.milestones", id: "id", cursor: "observed_at", event: "canceled", time: "occurred_at", account: "org_id", where: [{ column: "name", op: "eq", value: "canceled" }] }] });
  expect(await checkSource("SOURCE_TEST_URL", canceled)).toMatchObject({ ok: true, warnings: [], counts: [{ stream: "canceled", rows: 0 }] });
  await admin("alter policy frondsight_read on shop.milestones using (false)");
  const hidden = await checkSource("SOURCE_TEST_URL", canceled).finally(() => admin("alter policy frondsight_read on shop.milestones using (true)"));
  expect(hidden.warnings).toEqual([expect.stringMatching(/0 rows, and shop\.milestones uses row level security/)]);
});

it("refuses a cursor that is not a time before the first sync does", async () => {
  const wrong = parseMapping({ events: [{ name: "invoices", table: "shop.invoices", id: "id", cursor: "id", event: "invoice_paid", time: "ore", account: "org_id" }] });
  const url = process.env.SOURCE_TEST_URL; process.env.SOURCE_TEST_URL = process.env.TEST_DATABASE_URL;
  const check = await checkSource("SOURCE_TEST_URL", wrong).finally(() => { process.env.SOURCE_TEST_URL = url; });
  expect(check.ok).toBe(false);
  expect(check.problems).toEqual([expect.stringMatching(/cursor points at id, which is integer.*Leave cursor out/), expect.stringMatching(/time points at ore, which is integer/)]);
});

it("copies every row once, also when thousands share a timestamp to the microsecond", async () => {
  await admin(`insert into shop.orgs (id, name, kind, seats, trial, created_at) values ('o1', 'Anna AB', 'live', 3, true, '2026-11-01'), ('demo', 'Demo', 'demo', 1, false, '2026-11-01');
    insert into shop.attribution values ('o1', 'google', 'cpc'), ('demo', null, null);
    insert into shop.milestones (org_id, name, occurred_at, observed_at) select 'o1', 'ping', '2026-12-01 10:00:00.123456+00', '2026-12-01 10:00:00.123456+00' from generate_series(1, 2500);
    insert into shop.milestones (org_id, name, note, occurred_at, observed_at) values ('o1', 'signup_completed', 'ring 070-123 45 67', '2026-11-01 09:00+00', '2026-12-01 10:00:00.123457+00');
    insert into shop.invoices values (1, 'o1', 'invoice', 149900, '2026-12-02', '2026-12-02'), (2, 'o1', 'card', 99900, '2026-12-02', '2026-12-02'), (3, 'o1', 'invoice', 5000, null, '2026-12-02');`);
  const id = await setup();
  const first = await syncSource(id);
  expect(first.error).toBeUndefined();
  expect((await sql("select name, count(*) as n from frondsight.events group by 1 order by 1"))).toEqual([{ name: "invoice_paid", n: 1 }, { name: "ping", n: 2500 }, { name: "signup_completed", n: 1 }]);
  expect(await sql("select sum(revenue) as total from frondsight.events")).toEqual([{ total: 1499 }]);
  expect(first.warnings.join()).toContain('"note" held personal data');
  const [org] = await sql("select * from frondsight.accounts where id = 'o1'");
  expect(org).toMatchObject({ channel: "Paid search", attributed_by: "sync", props: { seats: 3, trial: true }, excluded: false });
  expect((await sql("select excluded, channel from frondsight.accounts where id = 'demo'"))[0]).toEqual({ excluded: true, channel: null });
  expect(JSON.stringify(await sql("select * from frondsight.accounts"))).not.toContain("Anna");

  // Again: nothing doubles, late rows inside the lookback arrive, and a changed row updates its event.
  await admin(`insert into shop.milestones (org_id, name, occurred_at, observed_at) values ('o1', 'late', '2026-12-01', '2026-12-01 09:58:00+00'); update shop.invoices set ore = 200000, updated_at = '2026-12-03' where id = 1; update shop.invoices set paid_at = '2026-12-04', updated_at = '2026-12-04' where id = 3;`);
  expect((await syncSource(id)).error).toBeUndefined();
  expect(await sql("select count(*) as n from frondsight.events")).toEqual([{ n: 2504 }]);
  expect(await sql("select sum(revenue) as total from frondsight.events")).toEqual([{ total: 2050 }]);
});

it("respects an account you excluded by hand, and reports a broken source without its password", async () => {
  await admin("insert into shop.orgs (id, kind) values ('o1', 'live')");
  const id = await setup();
  await syncSource(id);
  await sql("update frondsight.accounts set excluded = true, excluded_by = 'manual'");
  await admin("update shop.orgs set seats = 9, updated_at = now() + interval '1 second'");
  await syncSource(id);
  expect((await sql("select excluded, props from frondsight.accounts where id = 'o1'"))[0]).toEqual({ excluded: true, props: { seats: 9 } });
  const good = process.env.SOURCE_TEST_URL!;
  process.env.SOURCE_TEST_URL = good.replace(`${ROLE}:secret`, "nobody_here:hunter2");
  const broken = await syncSource(id);
  process.env.SOURCE_TEST_URL = good;
  expect(broken.error).toBeTruthy();
  expect(broken.error).not.toContain("hunter2");
  expect((await syncSource(id)).error).toBeUndefined();
});

it("leaves out the amount of a row while only the provider's count, and a row that is read again keeps what was decided for it", async () => {
  // A table without the time of its last change is read whole every time.
  const whole = parseMapping({ events: [{ name: "invoices", table: "shop.invoices", id: "id", event: "invoice_paid", time: "paid_at", account: "org_id", revenue: { amount: "ore", currency: "SEK", divide_by: 100 }, where: [{ column: "paid_at", op: "not_null" }] }] });
  await makeSite(); const [{ id }] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Shop', 'SOURCE_TEST_URL', $1) returning id", [JSON.stringify(whole)]);
  const rows = () => sql("select props ->> 'n' as n, dedupe_key, revenue, was from frondsight.events order by dedupe_key").then(all => all.map(({ dedupe_key, revenue, was }) => [dedupe_key.split(":").at(-1), revenue, was]));
  await admin("insert into shop.invoices values (1, 'o1', 'card', 4900, '2026-12-02', '2026-12-02')"); await syncSource(id);
  await sql("update frondsight.sites set own_payments = 'leave'");
  // Without a provider nobody else would tell of it.
  await admin("insert into shop.invoices values (2, 'o1', 'card', 5000, '2026-12-03', '2026-12-03')"); expect((await syncSource(id)).error).toBeUndefined();
  expect(await rows()).toEqual([["1", 49, null], ["2", 50, null]]);
  await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, heard_at) values ('s1', 'x', '7890', now())");
  await admin("insert into shop.invoices values (3, 'o1', 'card', 5100, '2026-12-04', '2026-12-04'); update shop.invoices set ore = 5200 where id = 2"); expect((await syncSource(id)).error).toBeUndefined();
  expect(await rows()).toEqual([["1", 49, null], ["2", 52, null], ["3", null, 51]]);
  // It stays that way as long as nobody says otherwise, whatever becomes of the connection.
  await sql("update frondsight.stripe_connections set error = 'x'"); await syncSource(id); expect(await rows()).toEqual([["1", 49, null], ["2", 52, null], ["3", null, 51]]);
  await sql("update frondsight.sites set own_payments = 'count'"); await syncSource(id); expect(await rows()).toEqual([["1", 49, null], ["2", 52, null], ["3", 51, null]]);
});

/** Connects the whole shop with the lines that are suggested for it, as somebody does who changes nothing, and reads it. */
async function suggested(name: string) {
  const reader = await openSource("SOURCE_TEST_URL"), { tables } = await readCatalog(reader); await reader.end();
  const mine = tables.filter(table => table.name.startsWith(`${name}.`)), { accounts, events, leads, subscriptions } = suggest(mine, { signup: "signup_completed", currency: "SEK", sent: [], stripe: false }), on = <T,>(lines: { stream: T; on: boolean }[]) => lines.filter(line => line.on).map(line => line.stream);
  const mapping = parseMapping({ accounts: on(accounts), events: on(events), leads: on(leads), subscriptions: on(subscriptions) }), [{ id }] = await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', 'Shop', 'SOURCE_TEST_URL', $1) returning id", [JSON.stringify(mapping)]);
  return { mapping, read: async () => { expect((await syncSource(id)).error).toBeUndefined(); return { shared: (await sql("select own_accounts from frondsight.sites"))[0].own_accounts, accounts: (await sql("select id, is_user, channel from frondsight.accounts order by id")).map(row => `${row.id}${row.is_user ? " (user)" : ""}: ${row.channel}`), users: (await sql("select id, account_id from frondsight.users order by id")).map(row => `${row.id} in ${row.account_id}`) }; } };
}

it.each([["numbers", "int", ["12", "13", "14"]], ["long ids", "text", ["0b5c1f0e-user-12", "0b5c1f0e-user-13", "0b5c1f0e-user-14"]]] as const)("knows the people of a database with %s again in everything it says about them", async (_, type, [first, second, third]) => {
  await admin(`create schema people; create table people.users (id ${type} primary key, plan text, created_at timestamptz, updated_at timestamptz default now()); create table people.orders (id int primary key, user_id ${type} references people.users, amount numeric, paid_at timestamptz);
    insert into people.users values ('${first}', 'pro', now()), ('${second}', 'free', now()), ('${third}', 'pro', now()); insert into people.orders values (1, '${first}', 49, now()), (2, '${third}', 49, now())`);
  const url = process.env.SOURCE_TEST_URL; process.env.SOURCE_TEST_URL = process.env.TEST_DATABASE_URL;
  try {
    const site = await makeSite(), page = (uid: string, ip: string) => recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", us: "google", um: "cpc", uid }, from(ip)), { mapping, read } = await suggested("people");
    expect(mapping.events?.map(({ table, account, user }) => [table, account, user]).sort()).toEqual([["people.orders", "user_id", undefined], ["people.users", "id", undefined]]);
    // One was here before the database was connected. The orders say nothing about who shares an account with whom.
    await page(first, "1.1.1.1"); const paid = "Paid search", all = (...channels: (string | null)[]) => [first, second, third].map((id, i) => `${id} (user): ${channels[i] ?? null}`);
    expect(await read()).toEqual({ shared: false, accounts: all(paid), users: [`${first} in ${first}`] });
    // The others come later, one who never bought and one who did.
    await page(second, "2.2.2.2"); await page(third, "3.3.3.3"); await admin(`insert into people.orders values (3, '${second}', 49, now()), (4, '${third}', 49, now())`);
    expect(await read()).toEqual({ shared: false, accounts: all(paid, paid, paid), users: [first, second, third].map(id => `${id} in ${id}`) });
    expect(await sql("select distinct account_id from frondsight.events order by 1")).toEqual([first, second, third].map(account_id => ({ account_id }))); expect(await sql("select 1 from frondsight.sessions where account_id is distinct from user_id")).toEqual([]);
  } finally { process.env.SOURCE_TEST_URL = url; await admin("drop schema people cascade"); }
});

it("does not take a company for the user with the same number because its people say where they came from", async () => {
  await admin(`create schema firms; create table firms.companies (id int primary key, plan text, created_at timestamptz); create table firms.users (id int primary key, company_id int references firms.companies, utm_source text, utm_medium text, created_at timestamptz);
    insert into firms.companies values (12, 'team', now()), (40, 'team', now()); insert into firms.users values (12, 40, 'reddit', 'social', now()), (77, 12, 'spring', 'email', now())`);
  const url = process.env.SOURCE_TEST_URL; process.env.SOURCE_TEST_URL = process.env.TEST_DATABASE_URL;
  try {
    const site = await makeSite(), { mapping, read } = await suggested("firms");
    expect(mapping.accounts?.map(({ table, account }) => [table, account])).toEqual([["firms.companies", "id"], ["firms.users", "company_id"]]);
    // User 12 is in company 40, and somebody else is in company 12. Nothing that is read says so, and then nobody guesses.
    await recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", us: "google", um: "cpc", uid: "12" }, from("1.1.1.1"));
    expect(await read()).toEqual({ shared: true, accounts: ["12: Email", "40: Organic social"], users: ["12 in null"] });
  } finally { process.env.SOURCE_TEST_URL = url; await admin("drop schema firms cascade"); }
});

it("tells a table of people from a table of companies", async () => {
  await admin(`create table shop.users (id int primary key, plan text, created_at timestamptz); create table shop.companies (id int primary key, plan text, created_at timestamptz); create table shop.steps (id int primary key, company int, person int, at timestamptz);
    insert into shop.users values (12, 'pro', now()), (13, 'free', now()); insert into shop.companies values (12, 'team', now()), (40, 'team', now()); insert into shop.steps values (1, 40, 13, now())`);
  const url = process.env.SOURCE_TEST_URL; process.env.SOURCE_TEST_URL = process.env.TEST_DATABASE_URL;
  try {
    const site = await makeSite(), page = (uid: string, ip: string) => recordBrowserHit(site, { n: "$pageview", u: "https://shop.example/", us: "google", um: "cpc", uid }, from(ip));
    const connect = async (name: string, streams: object) => (await sql("insert into frondsight.sources (site_id, name, url_env, mapping) values ('s1', $1, 'SOURCE_TEST_URL', $2) returning id", [name, JSON.stringify(parseMapping(streams))]))[0].id as string;
    const accounts = () => sql("select id, props ->> 'plan' as plan, is_user, channel from frondsight.accounts order by id"), read = async (id: string) => { expect((await syncSource(id)).error).toBeUndefined(); return (await sql("select own_accounts from frondsight.sites"))[0].own_accounts; };
    // The visitor was here before the database was connected, and somebody else comes after it.
    await page("12", "1.1.1.1");
    expect(await read(await connect("People", { accounts: [{ name: "people", table: "shop.users", id: "id", account: "id", created_at: "created_at", props: { plan: "plan" } }] }))).toBe(false);
    await page("13", "2.2.2.2");
    expect(await accounts()).toEqual([{ id: "12", plan: "pro", is_user: true, channel: "Paid search" }, { id: "13", plan: "free", is_user: true, channel: "Paid search" }]);
    // A table of companies says that people share accounts. The company with number 12 is not the user with number 12.
    expect(await read(await connect("Companies", { accounts: [{ name: "companies", table: "shop.companies", id: "id", account: "id", created_at: "created_at", props: { plan: "plan" } }] }))).toBe(true);
    expect(await accounts()).toEqual([{ id: "12", plan: "team", is_user: false, channel: null }, { id: "13", plan: "free", is_user: true, channel: "Paid search" }, { id: "40", plan: "team", is_user: false, channel: null }]);
    expect(await sql("select user_id, account_id from frondsight.sessions order by user_id")).toEqual([{ user_id: "12", account_id: null }, { user_id: "13", account_id: "13" }]);
    // And a table that knows both says who is in which.
    await read(await connect("Steps", { events: [{ name: "steps", table: "shop.steps", id: "id", event: "step", time: "at", account: "company", user: "person" }] }));
    expect(await accounts()).toEqual([{ id: "12", plan: "team", is_user: false, channel: null }, { id: "40", plan: "team", is_user: false, channel: "Paid search" }]);
    expect(await sql("select user_id, account_id from frondsight.sessions order by user_id")).toEqual([{ user_id: "12", account_id: null }, { user_id: "13", account_id: "40" }]);
  } finally { process.env.SOURCE_TEST_URL = url; await admin("drop table shop.users, shop.companies, shop.steps"); }
});
