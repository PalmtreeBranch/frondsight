/**
 * Nothing that a site shows depends on what another workspace holds. The demo site is asked for every page, table and report
 * while it has a twin in another workspace: the same data, but each customer id belongs to another customer, as when two
 * companies both number theirs 1, 2, 3. Then the twin goes, and every answer has to be what it was. A site that has just begun
 * and an empty one are asked the same: whatever they show beyond their own can only come from somebody else.
 */
import { signedIn, type Browser } from "./signed-in.ts";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leadAccounts, previewSpend } from "../app/actions/growth.ts";
import { weeklyMessage } from "../lib/alerts/weekly.ts";
import { sql } from "../lib/core/db.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { reports } from "../lib/reports/registry.ts";
import { FILES } from "../lib/workspace/download.ts";
import { demo } from "../scripts/demo.ts";
import { hostedOn, insert, makeMember, makeSite, reset, stop, workspaceIn } from "./helpers.ts";

const BY = ["channel", "referrer", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "entry", "country", "device"], EVENT = "lead", QUARTER = "range=90d";
/** What each page below /<site> can be asked for. */
const PAGES: Record<string, string[]> = {
  "": ["", `${QUARTER}&channel=Email`, "page=/pricing", "event=signup_clicked"], live: [""], visits: ["", `${QUARTER}&channel=Email`, "page=/pricing", "event=signup_completed"], "visits/[id]": [""], journeys: ["", "unit=account&show=events", "show=both&start=signup_clicked"],
  sources: ["", "by=utm_campaign&credit=last&goal=first_real_call", `by=link&${QUARTER}`, "view=links", "view=spend", "view=rules", "view=search"], leads: ["", `by=utm_campaign&${QUARTER}`, "by=status", "by=prop:size", "kind=demorequest", "view=setup"],
  revenue: ["", `by=prop:plan&${QUARTER}`, "by=link", "view=recurring", "view=recurring&split=channel&credit=last", "view=recurring&split=prop:plan", "view=recurring&split=sub:interval"],
  events: ["", "sort=accounts", "origin=server"], "events/[name]": ["", `by=channel&${QUARTER}`, `by=prop:kind&${QUARTER}`, "by=prop:minutes"], funnels: [""], "funnels/new": ["", "start=signup_completed"], "funnels/[id]": ["", "by=country", `by=prop:plan&step=2&${QUARTER}`], "funnels/[id]/edit": [""],
  buyers: ["", "by=country&order=paid&payments=all&cells=revenue"], retention: ["", "entity=user&period=month&start=signup_completed", "back=first_real_call&mode=after"], accounts: ["", "sort=events", "sort=revenue", "status=active&sort=created", "status=excluded", "q=Partner", "p=2"], "accounts/[id]": ["", "pages=hide"],
  import: [""], notes: ["", "kind=releases", "q=launch"], bots: ["", `class=answer&${QUARTER}`, "bot=company:openai&unconfirmed=1", "q=/blog/*"], alerts: ["", "tab=sent"], "alerts/new": ["", "kind=payment"], "alerts/[id]": [""], "alerts/[id]/edit": [""], settings: ["", ...["install", "database", "stripe", "exclusions", "sharing", "bots", "claude", "notifications"].map(tab => `tab=${tab}`)],
};
/** Filters about the visit, about whoever it was and about their account, and two that nobody fits. Each page is asked with two of them, and each table with one, because all of it takes minutes. */
const FILTERED = [`${QUARTER}&reached=first_real_call&country=SE`, `${QUARTER}&account:plan=Pro`, `${QUARTER}&visits.least=2&reached.not=paid&channel.not=Email`, `${QUARTER}&event=invoice_paid&city=Kiruna`];
const turn = (i: number) => FILTERED[i % FILTERED.length];
for (const [i, page] of ["", "sources", "leads", "revenue", "events", "events/[name]", "funnels", "funnels/[id]", "retention", "journeys", "accounts", "visits"].entries()) PAGES[page].push(turn(i), turn(i + 1 + (i >> 2))); PAGES.revenue.push(...FILTERED.slice(0, 2).map(filters => `view=recurring&${filters}`));
/** A segment of the site that is asked, alone and with more on top of it. */
for (const [page, filters] of [["", ""], ["accounts", "&country=SE"], ["sources", "&channel.not=Email"], ["live", ""]]) PAGES[page].push(`${QUARTER}&segment=SEGMENT${filters}`);
const TABLES = ["accounts&sort=revenue", "accounts&sort=events", "accounts&q=Partner", "sources&goal=first_real_call", "sources&by=link", "leads", "leads&by=status", "lead_list", "revenue", "revenue&by=prop:plan", "recurring", "recurring&split=channel", "changes", "alert&id=RULE", "stopped&step=2&id=FUNNEL", "events", "event&by=channel", "event&by=prop:kind", "event_accounts", "sent", "sent&rule=RULE&result=failed"];
/** What the routes below /api/app/<site> can be asked for. */
const ROUTES = ["icon", "alert", "notes", "notes?from=2026-01-01&to=2099-01-01", "bots", "live", "live?page=/pricing", "live?history", "live?today", "live?brief", "status", `props?event=${EVENT}`, ...["", "&pages=hide", "&before=OWN", "&before=FOREIGN", "&before=FOREIGN&pages=hide"].map(more => `timeline?account=ACCOUNT${more}`), "breakdown?by=event", "breakdown?by=page&event=signup_clicked", ...[...BY, "exit", "browser", "os"].map(by => `breakdown?by=${by}&${QUARTER}`), ...TABLES.map(table => `export?${QUARTER}&name=${EVENT}&report=${table}`), ...TABLES.map((table, i) => `export?${turn(i)}&name=${EVENT}&report=${table}`),
  "values", ...["channel", "event", "city", "reached", "visits", "account:plan"].map(by => `values?by=${by}`), ...FILTERED.map(filters => `breakdown?by=country&choose=1&results=1&${filters}`), `live?history&${FILTERED[0]}`, `live?${FILTERED[1]}`, "segments", `breakdown?by=channel&results=1&${QUARTER}&segment=SEGMENT`, `export?${QUARTER}&report=accounts&segment=SEGMENT`, "live?segment=SEGMENT", ...FILES.map(({ table }) => `download?table=${table}`)];

type Things = { account: string; funnel: string; rule: string; visit: string; last: string; segment: string };
let ann: Browser, mine: Things, theirs: Things, workspace: string, off = () => {};
PAGES.settings.push("tab=domain"); ROUTES.push("names");
const at = async (path: string) => import(/* @vite-ignore */ fileURLToPath(new URL(`../app/${path}`, import.meta.url)));
/** Of the customer who did most, and of whom the other site knows nothing special. */
const thingsOf = async (site: string) => (await sql<Things>(`select a.id as account, (select id from frondsight.funnels where site_id = $1 order by position limit 1) as funnel, (select s.id from frondsight.sessions s where s.site_id = $1 and s.account_id = a.id order by s.started_at limit 1) as visit, (select id from frondsight.alert_rules where site_id = $1 order by name limit 1) as rule, (select max(id)::text from frondsight.events where site_id = $1 and account_id = a.id) as last, (select id from frondsight.segments where site_id = $1 limit 1) as segment
  from frondsight.accounts a where site_id = $1 and not excluded order by (select count(*) from frondsight.events e where e.site_id = $1 and e.account_id = a.id) desc, id limit 1`, [site]))[0];

/** Every customer gets the id of one who was last seen a little earlier, half of the visitors get other names, each amount is three times as high, and all of it happened a day earlier. */
async function copy(from: string, to: string) {
  // Backwards by name, so that rules come before what they found, and subscriptions before their changes.
  const tables = await sql(`select table_name as name, string_agg(column_name, ', ') as names, bool_or(column_name = 'account_id') as owned, string_agg(case when column_name = 'site_id' then '$2::text' when column_name = 'account_id' or table_name = 'accounts' and column_name = 'id' then 'swap.other' when udt_name = 'uuid' then 'md5(t.' || column_name || '::text)::uuid'
      when udt_name = 'timestamptz' then 't.' || column_name || ' - interval ''26 hours''' when udt_name = 'numeric' then 't.' || column_name || ' * 3' when column_name = 'visitor_id' then 'case when t.visitor_id < ''demo-8'' then t.visitor_id else ''v'' || t.visitor_id end' else 't.' || column_name end, ', ') as values
    from information_schema.columns c where table_schema = 'frondsight' and is_identity = 'NO' and table_name not in ('api_keys', 'oauth_grants') and exists (select 1 from information_schema.columns s where s.table_schema = 'frondsight' and s.table_name = c.table_name and s.column_name = 'site_id') group by 1 order by table_name collate "C" desc`);
  for (const { name, names, owned, values } of tables) await sql(`with everyone as (select id, row_number() over (order by last_seen_at, id) - 1 as place, count(*) over () as n from frondsight.accounts where site_id = $1), swap as (select a.id, b.id as other from everyone a join everyone b on b.place = (a.place + a.n - 5) % a.n)
    insert into frondsight.${name} (${names}) select ${values} from frondsight.${name} t left join swap on ${owned ? "swap.id = t.account_id" : name === "accounts" ? "swap.id = t.id" : "false"} where t.site_id = $1`, [from, to]);
}

beforeAll(async () => {
  await reset(); await demo(new Date(Date.now() - 3 * 3_600_000)); await sql("update frondsight.accounts set excluded = true where id > 'f'"); await insert("segments", { site_id: "demo", name: "Nordic customers", filters: JSON.stringify({ country: ["SE", "NO", "DK"], reached: "paid" }) }); mine = await thingsOf("demo");
  // Whatever turns a whole number of days old while the test runs would move from one number to another.
  for (const [table, column] of [["events", "ts"], ["sessions", "started_at"], ["sessions", "last_at"], ["accounts", "last_seen_at"], ["leads", "at"], ["subscriptions", "started_at"], ["subscription_changes", "at"]]) await sql(`delete from frondsight.${table} where mod(extract(epoch from now() - ${column}), 86400) not between 60 and 85200`);
  // What the demo does not have. Stripe waits for its turn already, because whoever asks for Live has the payments asked for, and the settings say so from then on.
  const now = new Date(), old = new Date(Date.now() - 5 * 3_600_000), of = (table: string, row: object, site_id = "demo") => insert(table, { site_id, ...row }), source = await of("sources", { name: "Main", url_env: "SOURCE_MAIN_URL", mapping: "{}", last_ok_at: old });
  await of("site_icons", { host: "demo.example", type: "image/png", body: "x" }); await of("signals", { kind: "host", detail: "app.demo.example" }); await of("stripe_connections", { key_enc: "x", key_end: "1234", heard_at: old, asked_at: null, ok_at: old }); await of("alert_firings", { rule_id: mine.rule, account_id: mine.account, dedupe: "x", since: old });
  for (const [name, revenue, currency] of [["invoice_paid", 5, "USD"], ["refund", -5, "EUR"]]) await of("events", { ts: old, name, source: "stripe", account_id: mine.account, revenue, currency }); await of("subscriptions", { id: "usd", source: "server", account_id: mine.account, status: "active", currency: "USD", monthly: 5, started_at: old }); await of("subscription_changes", { subscription_id: "usd", at: old, monthly: 5, plan: "Pro", how: "start" });

  // It is about noon in all of them, so that no day ends while they are asked.
  const hour = now.getUTCHours(), timezone = `Etc/GMT${hour < 12 ? "-" : "+"}${Math.abs(hour - 12)}`;
  // More files than somebody gets in an hour, and more pages than a workspace gets in a minute.
  vi.spyOn(limits.download, "allow").mockReturnValue(true); vi.spyOn(limits.pages, "allow").mockReturnValue(true);
  off = hostedOn(); const ours = await workspaceIn("active", { name: "Ours" }); workspace = await workspaceIn("active", { name: "Theirs" }); const admin = await makeMember("ann@example.com", "admin", ours), other = await makeMember("bob@example.com", "admin", workspace); ann = await signedIn(admin);
  await sql("update frondsight.sites set workspace_id = $1, timezone = $2", [ours, timezone]); forgetSite("demo"); await sql("delete from frondsight.workspaces where id not in ($1, $2)", [ours, workspace]); for (const [id, workspace_id] of [["empty", ours], ["begun", ours], ["twin", workspace]]) await makeSite(id, { workspace_id, timezone });
  const visit = async (site: string, started_at: Date, names: string[]) => { const session = await of("sessions", { id: randomUUID(), visitor_id: "somebody", started_at, last_at: started_at, entry_path: "/", exit_path: "/", channel: "Direct" }, site); for (const name of names) await of("events", { ts: started_at, name, source: "browser", visitor_id: "somebody", session_id: session.id, path: "/" }, site); };
  await visit("begun", old, ["$pageview"]); await of("leads", { id: "1", source: "server", at: old, kind: "Demo", kind_key: "demo", visitor_id: "somebody" }, "begun");
  await copy("demo", "twin"); theirs = await thingsOf("twin"); await sql("update frondsight.accounts set excluded = not excluded where site_id = 'twin' and id < '8'"); await sql("update frondsight.sessions set channel = 'Other campaign', utm_source = 'only_there' where site_id = 'twin' and channel = 'Podcast'");
  await visit("twin", now, ["$pageview", "a_only_there", "only_there", "z_only_there"]); await sql("update frondsight.segments set name = 'only_there', filters = '{\"country\":\"DE\"}' where site_id = 'twin'");
  // What an alert said, once in each of them.
  for (const [site, { rule, account }, word] of [["demo", mine, "Not there yet."], ["twin", theirs, "only_there"]] as const) await of("sent", { rule_id: rule, rule: "Stuck", kind: "stuck", key: "stuck:1", place: "none", account_id: account, about: JSON.stringify({ type: "alert.accounts", path: `/${site}/accounts/${account}`, account, words: { subject: `Stuck: ${account}`, body: word, ready: true } }), at: old, try_at: null, last_error: "Nobody is chosen." }, site);
  await insert("oauth_clients", { id: "app", name: "Claude", redirect_uris: "{https://claude.ai/cb}" }); const [twins] = await sql("select id from frondsight.sources where site_id = 'twin'"); for (const id of [source.id, twins.id]) await insert("source_cursors", { source_id: id, stream: "accounts", rows_synced: 7 });
  for (const [site, member, workspace_id] of [["demo", admin, ours], ["twin", other, workspace]] as const) for (const kind of ["read", "write"]) { await of("api_keys", { name: `Key of ${site}`, kind, prefix: "fs_x", hash: `${site} ${kind}`, created_by: member.id, last_used_at: old }, site); await of("oauth_grants", { client_id: "app", member_id: member.id, workspace_id, redirect_uri: "https://claude.ai/cb", turn: 1, refresh_expires_at: new Date(Date.now() + 1e9) }, site); }
  // The demo site waits for a name that the twin has, and has one that the twin waits for. All of them have just been looked at, so nobody is asked about them.
  for (const [site, name, state] of [["demo", "stats.acme.com", "good"], ["demo", "visits.acme.com", "waiting"], ["twin", "visits.acme.com", "good"], ["twin", "stats.acme.com", "waiting"]]) await of("site_names", { name, state, error: state === "good" ? null : "proof", checked_at: now, ...(state === "good" && { good_until: new Date(+now + 864e5), certificate_until: new Date(+now + 60 * 864e5), seen_at: old }) }, site);
  // Whoever is there now stays there for as long as this takes.
  await sql("update frondsight.sessions set last_at = now() where last_at > now() - interval '10 minutes'");
  await sql("analyze"); vi.useFakeTimers({ toFake: ["Date"], now });
}, 120_000);
afterAll(async () => { vi.useRealTimers(); off(); await stop(); });

/** The overview waits for the unusual days only when they are there before its figures, and that depends on how busy the machine is. Here they never are, and what they say is compared by itself. */
const strange: Promise<unknown>[] = [];
vi.mock("../lib/query/unusual.ts", async real => { const all = await real<typeof import("../lib/query/unusual.ts")>(); return { ...all, unusualDays: (...asked: Parameters<typeof all.unusualDays>) => { strange.push(all.unusualDays(...asked)); return new Promise(() => {}); } }; });
/** The page Live goes by the clock of the database, which no test holds, so what only says when it was asked is left out. */
const still = (route: string, text: string) => (route.startsWith("live") ? JSON.stringify(JSON.parse(text), (key, value) => (["at", "minutes"].includes(key) ? undefined : value)) : text);
/** Every answer about a site, by what was asked. The demo site is asked for its own things, and the others for those of the twin. */
async function everything(site: string) {
  const { account, funnel, rule, visit, last, segment } = site === "demo" ? mine : theirs, found: Record<string, string> = {}; found.layout = String(await ann.show((await at("[site]/layout.tsx")).default, { site }));
  for (const [path, queries] of Object.entries(PAGES)) { const page = (await at(`[site]/${path && `${path}/`}page.tsx`)).default, id = path.startsWith("funnels") ? funnel : path.startsWith("alerts") ? rule : path.startsWith("visits") ? visit : account; for (const query of queries) { found[`/${path}?${query}`] = String(await ann.show(page, { site, name: EVENT, id }, Object.fromEntries(new URLSearchParams(query.replace("SEGMENT", segment))))); if (strange.length) found[`/${path}?${query} unusual`] = JSON.stringify(await Promise.all(strange.splice(0))); } }
  for (const route of ROUTES) { const { GET } = await at(`api/app/[site]/${route.split("?")[0]}/route.ts`), answer = await ann.ask(GET, `/api/app/${site}/${route.replace("ACCOUNT", account).replace("FUNNEL", funnel).replace("RULE", rule).replace("OWN", last).replace("FOREIGN", theirs.last).replace("SEGMENT", segment)}`, { site }); found[`/api/${route}`] = `${answer.status} ${still(route, await answer.text())}`; }
  const steps = [{ event: "$pageview" }, { event: "signup_completed" }], asked: Record<string, object[]> = {
    get_breakdown: [{ by: "event" }, { by: "page" }], get_event: [{ event: EVENT }, { event: EVENT, by: "channel" }], run_funnel: [{ funnel_id: funnel }, { funnel_id: funnel, by: "channel" }, { steps, counts: "visitor" }, { steps, counts: "mixed", ordering: "any" }], explain_funnel: [{ funnel_id: funnel, step: 2 }], get_stuck_accounts: [{ funnel_id: funnel, step: 2 }],
    get_payments: [{}, { for: "renewals" }, { for: "refunds", limit: 1 }], get_buyers: [{}, { by: "country" }], get_bots: [{}, { class: "search", bot: "company:google" }], get_bot_pages: [{}, { missing: true }, { page: "/blog/*" }], get_account: [{ account_id: account }], get_visits: [{}, { account_id: account }, { filters: { page: "/pricing" } }], get_visit: [{ visit_id: visit }], get_sources: BY.map(by => ({ by })), get_leads: [{}, { by: "kind" }], get_revenue: [{}, { by: "prop:plan" }], get_recurring: [{}, { by: "channel" }], get_overview: [{}, { segment }],
    get_sent_messages: [{}, { limit: 1 }], draft_alert: [{ kind: "event", conditions: { event: { event: EVENT } } }, { kind: "payment" }, { kind: "quiet", conditions: { days: 7 } }],
  };
  // What somebody sees while they write a funnel, an alert or a cost, and what is sent on Mondays.
  const say = async (name: string, answer: unknown) => { found[name] = JSON.stringify(await answer); }, { POST } = await at("api/app/[site]/funnel/route.ts");
  for (const entity of ["account", "user", "visitor", "mixed"]) { const body = JSON.stringify({ entity, window_hours: 336, steps, range: { range: "90d" } }), answer = await ann.ask(POST, `/api/app/${site}/funnel`, { site }, { method: "POST", body }); found[`/api/funnel ${entity}`] = `${answer.status} ${await answer.text()}`; }
  const { POST: tryIt } = await at("api/app/[site]/try/route.ts"), tried = await ann.ask(tryIt, `/api/app/${site}/try`, { site }, { method: "POST", body: JSON.stringify({ report: "get_sources", settings: "by=channel&range=90d" }) }); found["/api/try"] = `${tried.status} ${await tried.text()}`;
  const { POST: preview } = await at("api/app/[site]/alert/route.ts");
  for (const [kind, config] of [["stuck", { after: "created", until: { event: "first_real_call" }, hours: 24 }], ["stuck", { after: steps[1], until: { event: "first_real_call" }, hours: 24 }], ["quiet", { event: "any", days: 7 }], ["quiet", { event: { event: EVENT }, days: 7 }], ["event", { event: { event: EVENT } }], ["payment", { which: "all" }], ["trial", { what: "begins" }], ["traffic", { jump: true, stop: true }]] as const) {
    const answer = await ann.ask(preview, `/api/app/${site}/alert`, { site }, { method: "POST", body: JSON.stringify({ name: "x", kind, config }) }); found[`${kind} ${JSON.stringify(config)}`] = `${answer.status} ${await answer.text()}`;
  }
  const day = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10); await say("costs", ann.run(() => previewSpend(site, `date,source,campaign,amount\n${day},kitchen-table,autumn-season,10\n${day},google,,20`, { channel: "Podcast" })));
  await say("customers", ann.run(() => leadAccounts(site))); await say("week", weeklyMessage((await siteById(site))!));
  // An app that hears what is wrong with its question learns as little from it as from an answer.
  for (const report of reports) for (const args of asked[report.name] ?? [{}]) found[`${report.name} ${JSON.stringify(args)}`] = JSON.stringify(await report.run((await siteById(site))!, args).catch(error => String(error)));
  return found;
}

describe("what a site shows", () => {
  it("is asked for here on every page, and by every route", () => {
    const below = (path: string, file: RegExp) => readdirSync(fileURLToPath(new URL(`../app/${path}`, import.meta.url)), { recursive: true }).map(String).filter(name => file.test(name)).map(name => name.replace(file, "")).sort();
    expect(Object.keys(PAGES).sort()).toEqual(below("[site]", /(^|\/)page\.tsx$/)); expect([...new Set(["funnel", "import/[id]/[n]", "leave", "search/connect", "try", "view", ...ROUTES.map(route => route.split("?")[0])])].sort()).toEqual(below("api/app/[site]", /\/route\.ts$/));
  });
  it("does not depend on what another workspace holds", async () => {
    const all = async () => ({ demo: await everything("demo"), begun: await everything("begun"), empty: await everything("empty") }), next = await all();
    await sql("delete from frondsight.workspaces where id = $1", [workspace]); await sql("analyze"); const alone = await all();
    for (const site of ["demo", "begun", "empty"] as const) for (const [asked, answer] of Object.entries(next[site])) expect(answer, `${site} ${asked}`).toBe(alone[site][asked]);
    for (const word of ["only_there", "Key of twin", "Theirs", "bob@"]) expect(JSON.stringify(next)).not.toContain(word);
    // All that was asked about the demo site is there, except what Google keeps behind a door that nobody opened here. So none of this was compared by looking at the same error twice.
    expect(Object.entries(alone.demo).filter(([, answer]) => /^([345]\d\d\b|"\w*Error|\{"ok":false)/.test(answer)).map(([asked]) => asked)).toEqual(["get_search_terms {}"]);
    // It opens every page and every report of three sites twice, so it takes longer with each one that is added.
  }, 900_000);
});
