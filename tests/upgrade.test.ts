import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { migrations } from "../lib/core/migrations.ts";
import { sha256 } from "../lib/core/secret.ts";

/** A database of its own, filled by the first version. Everything after 005 then runs the way it does when somebody upgrades. */
const main = process.env.TEST_DATABASE_URL!, old = new URL(main), name = `${old.pathname.slice(1)}_upgrade`, since = migrations.findIndex(item => item.id === "006_tidy_tags");
old.pathname = `/${name}`;
const run = async (address: string, ...texts: string[]) => { const client = new pg.Client({ connectionString: address }); await client.connect(); try { for (const text of texts) await client.query(text); } finally { await client.end(); } };

beforeAll(async () => {
  await run(main, `drop database if exists "${name}" with (force)`, `create database "${name}"`);
  // What stands here is old on purpose, so the helpers must not make it new.
  await run(old.href, "create schema frondsight; comment on schema frondsight is 'an old install'; create table frondsight.migrations (id text primary key, ran_at timestamptz not null default now())",
    ...migrations.slice(0, since).flatMap(({ id, sql }) => [sql, `insert into frondsight.migrations (id) values ('${id}')`]),
    "insert into frondsight.sites (id, name, timezone, currency, hostnames, created_at) values ('s1', 'Shop', 'Europe/Stockholm', 'SEK', '{x.se}', '2026-01-02'), ('s2', 'Blog', 'Europe/Stockholm', 'SEK', '{y.se}', '2026-01-03')",
    // Nobody ever named an account on the blog. This one was made by a payment.
    "insert into frondsight.accounts (site_id, id) values ('s2', 'cus_a')",
    "update frondsight.sites set retention_months = 6 where id = 's2'",
    // One team: an admin whose app reads one site, and a viewer whose app reads all of them.
    "insert into frondsight.members (email, password_hash, role, created_at) values ('ann@example.com', 'x', 'admin', '2026-01-01'), ('vic@example.com', 'x', 'viewer', '2026-02-01')",
    "insert into frondsight.oauth_clients (id, name, redirect_uris) values ('c1', 'App', '{https://example.com/cb}')",
    `insert into frondsight.oauth_grants (client_id, member_id, site_id, access_hash, access_expires_at) select 'c1', id, case role when 'admin' then 's1' end, case role when 'admin' then '${sha256("fs_app_one")}' else '${sha256("fs_app_all")}' end, now() + interval '1 hour' from frondsight.members`,
    "insert into frondsight.sources (site_id, name, url_env, mapping) values ('s2', 'Main', 'SOURCE_MAIN_URL', '{}')",
    // What was imported had a hash of its days, channel, source and campaign as its id, and what came from the API its own.
    `insert into frondsight.spend (site_id, first_day, last_day, channel, utm_source, utm_campaign, amount, external_id) values
       ('s1', '2026-12-02', '2026-12-02', 'Paid search', 'Google', 'Spring Sale', 60, repeat('a', 32)), ('s1', '2026-12-02', '2026-12-02', 'Paid search', 'Google', 'spring  SALE', 40, repeat('b', 32)),
       ('s1', '2026-12-02', '2026-12-02', 'Paid search', 'Google', 'Spring Sale', 5, 'api:7'), ('s1', '2026-12-02', '2026-12-02', 'Paid search', 'Google', 'Åre "vår" \\ 50%', 7, repeat('c', 32))`,
    `insert into frondsight.accounts (site_id, id, utm_source, utm_campaign) values ('s1', 'a', 'Google', 'Spring Sale'), ('s1', 'b', 'google', null), ('s1', 'c', 'google', '21837465910')`,
    `insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, entry_path, exit_path, channel, utm_medium, utm_campaign, utm_term) select gen_random_uuid(), 's1', v, now(), now(), '/', '/', 'Paid search', 'CPC', c, ' Dog  food '
       from (values ('1', 'Spring Sale'), ('2', '21837465910'), ('3', '120218374659100042_120218374659110042_120218374659120042'), ('4', '20261222'), ('5', null)) x (v, c)`,
    // An alert that spoke long ago and lately, that could not get through once, and that was about to speak when the new version came.
    `insert into frondsight.alert_rules (site_id, name, kind, config, created_at) values ('s1', 'Stuck', 'stuck', '{"after":"created","until":{"event":"project_created"},"hours":72}', '2026-01-02')`,
    `insert into frondsight.alert_firings (rule_id, site_id, account_id, dedupe, since, fired_at, delivered_at, attempts, last_error, tried_at) select r.id, 's1', x.* from frondsight.alert_rules r, (values
       ('long ago', 'once', now(), now() - interval '100 days', now() - interval '100 days', 1, null, now()), ('lately', 'once', now(), now() - interval '3 days', now() - interval '3 days', 1, null, now()),
       ('unheard', 'once', now(), now() - interval '5 days', null, 24, 'Slack answered 500', now()), ('waits', 'once', now(), now() - interval '10 minutes', null, 1, 'Slack answered 500', now())) x`);
  process.env.TEST_DATABASE_URL = old.href;
}, 60_000);
afterAll(async () => { const { pool } = await import("../lib/core/db.ts"); await pool().end(); await run(main, `drop database "${name}" with (force)`); });

it("brings the data of the first version along", async () => {
  const { sql } = await import("./helpers.ts"), { siteById } = await import("../lib/core/sites.ts"), { listSpend, readSpend, saveSpend } = await import("../lib/spend.ts");
  const costs = async () => Object.fromEntries((await listSpend("s1")).map(row => [row.campaign, row.amount]));
  const visits = async () => (await sql("select utm_campaign as name, campaign_id as id, auto_campaign as auto from frondsight.sessions order by visitor_id")).map(({ name, id, auto }) => [name, id, auto]);
  // "Spring Sale" and "spring  SALE" were two campaigns, neither of them the one on the links.
  expect(await costs()).toEqual({ "spring-sale": 105, 'åre-"vår"-\\-50%': 7 });
  expect(await sql("select distinct utm_medium, utm_term from frondsight.sessions")).toEqual([{ utm_medium: "cpc", utm_term: "dog-food" }]);
  // A campaign that is known by its number keeps it, whatever it is called later. The 22nd of December is a name.
  expect(await visits()).toEqual([["spring-sale", null, false], ["21837465910", "21837465910", true], ["120218374659100042", "120218374659100042", true], ["20261222", null, false], [null, null, false]]);

  // The file from before replaces what it brought in then, and leaves what the API sent.
  const site = (await siteById("s1", true))!, file = 'Day\tCampaign\tCost\n2026-12-02\tSpring Sale\t110\n2026-12-02\tÅre "vår" \\ 50%\t8';
  for (let i = 0; i < 2; i++) await saveSpend("s1", readSpend(file, site, { source: "google" }).rows);
  expect(await costs()).toEqual({ "spring-sale": 115, 'åre-"vår"-\\-50%': 8 });
  await saveSpend("s1", readSpend("Day,Campaign,Campaign ID,Cost\n2026-12-03,Brand,21837465910,20", site, { source: "google" }).rows);
  expect((await visits())[1]).toEqual(["brand", "21837465910", true]);
  expect((await sql("select id, utm_source, utm_campaign from frondsight.accounts where site_id = 's1' order by id")).map(row => [row.id, row.utm_source, row.utm_campaign])).toEqual([["a", "google", "spring-sale"], ["b", "google", null], ["c", "google", "brand"]]);
});

it("keeps the promise of a shorter time, and knows from the first day whether a site has accounts", async () => {
  const { sql } = await import("./helpers.ts");
  expect(await sql("select id, retention_months, keep_totals, own_accounts, single_visits, convert from frondsight.sites order by id")).toEqual([
    { id: "s1", retention_months: null, keep_totals: true, own_accounts: true, single_visits: true, convert: false }, { id: "s2", retention_months: 6, keep_totals: false, own_accounts: false, single_visits: true, convert: false }]);
});

it("turns the team into the one workspace, and everybody may do what they could do before", async () => {
  const { hostedOn, sql } = await import("./helpers.ts"), { readerFor } = await import("../lib/auth/oauth.ts"), { sitesFor } = await import("../lib/auth/rights.ts"), { checkStart } = await import("../lib/core/start.ts"), { standing } = await import("../lib/workspace/standing.ts"), { homeWorkspace } = await import("../lib/workspace/workspaces.ts");
  await checkStart();
  const home = await homeWorkspace(), people = await sql("select m.id, m.email, p.role, p.workspace_id, p.created_at = m.created_at as since from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id order by m.email");
  expect(await sql("select id, name, trial_ends_at, closed_at from frondsight.workspaces")).toEqual([{ id: home, name: "FrondSight", trial_ends_at: null, closed_at: null }]);
  expect(people.map(({ id, ...row }) => row)).toEqual([{ email: "ann@example.com", role: "admin", workspace_id: home, since: true }, { email: "vic@example.com", role: "viewer", workspace_id: home, since: true }]);
  for (const { id, role } of people) expect((await sitesFor(id)).map(site => [site.id, site.role])).toEqual([["s1", role], ["s2", role]]);
  const opens = async (token: string) => (await readerFor(new Headers({ authorization: `Bearer ${token}` })))?.sites.map(site => site.id);
  expect([await opens("fs_app_one"), await opens("fs_app_all")]).toEqual([["s1"], ["s1", "s2"]]);
  expect(await sql("select site_id, url_env, address_enc from frondsight.sources")).toEqual([{ site_id: "s2", url_env: "SOURCE_MAIN_URL", address_enc: null }]);
  // Whoever offers the service to others later locks nobody out who was there before.
  const off = hostedOn();
  try { await checkStart(); expect(await standing(home)).toMatchObject({ state: "open", reports: true, collects: true, deletesAt: null }); } finally { off(); }
});

it("keeps what the alerts sent before in sight, and tells nobody twice", async () => {
  const { siteById } = await import("../lib/core/sites.ts"), { evaluateAlerts } = await import("../lib/alerts/rules.ts"), { listSent } = await import("../lib/alerts/sent.ts"), site = (await siteById("s1", true))!;
  const list = async () => (await listSent(site)).rows.map(({ rule, account, words, places: [place] }) => [rule?.name, account, place.kind, place.state, place.why, words && words.lines.length]);
  const before = [["Stuck", "lately", "unknown", "sent", null, null], ["Stuck", "unheard", "unknown", "failed", "Slack answered 500", null]];
  expect(await list()).toEqual(before);
  // What had not got through yet goes on where it was.
  expect([await evaluateAlerts(site), await evaluateAlerts(site)]).toEqual([{ fired: 0, delivered: 1 }, { fired: 0, delivered: 0 }]);
  expect(await list()).toEqual([["Stuck", "waits", "none", "failed", expect.any(String), 1], ...before]);
});

it("finds out about sites that are younger than the setting whether people share accounts there", async () => {
  const added = new URL(main); added.pathname = `/${name}_added`;
  await run(main, `drop database if exists "${name}_added" with (force)`, `create database "${name}_added"`);
  const client = new pg.Client({ connectionString: added.href }); await client.connect();
  try {
    await client.query("create schema frondsight");
    for (const { id, sql } of migrations) {
      if (id === "018_arrivals") {
        await client.query("insert into frondsight.workspaces (id, name) values ('00000000-0000-4000-8000-000000000001', 'Acme'); insert into frondsight.sites (id, workspace_id, name) select x, '00000000-0000-4000-8000-000000000001', x from unnest('{alike,bought,companies,nobody,users}'::text[]) x");
        // A server said who is in which company. A user has an account of the same name. A payment and a purchase without a name made the accounts that two users are in.
        await client.query("insert into frondsight.accounts (site_id, id) values ('companies', 'acme'), ('alike', '1'), ('bought', 'cus_a'), ('bought', 'ctm_a'), ('bought', 'buyer_a'); insert into frondsight.stripe_customers (site_id, customer_id, account_id) values ('bought', 'cus_a', 'cus_a'), ('bought', 'ctm_a', 'ctm_a')");
        await client.query("insert into frondsight.users (site_id, id, account_id) values ('companies', '1', 'acme'), ('companies', '2', null), ('alike', '1', '1'), ('users', '1', null), ('bought', '1', 'cus_a'), ('bought', '2', 'ctm_a'), ('bought', '3', 'buyer_a')");
      }
      await client.query(sql);
    }
    expect((await client.query("select id from frondsight.sites where own_accounts")).rows).toEqual([{ id: "companies" }]);
  } finally { await client.end(); await run(main, `drop database "${name}_added" with (force)`); }
});

it("makes no workspace for an install that nobody has used yet", async () => {
  const empty = new URL(main); empty.pathname = `/${name}_empty`;
  await run(main, `drop database if exists "${name}_empty" with (force)`, `create database "${name}_empty"`);
  const client = new pg.Client({ connectionString: empty.href }); await client.connect();
  try {
    await client.query("create schema frondsight");
    for (const { sql } of migrations) await client.query(sql);
    expect((await client.query("select 1 from frondsight.workspaces")).rowCount).toBe(0);
  } finally { await client.end(); await run(main, `drop database "${name}_empty" with (force)`); }
});
