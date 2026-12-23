/**
 * What the reference says about an answer is what an answer holds. Every report is asked of the made-up site in many ways, and
 * each field has to have its sentence, and each sentence its field.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reset, stop } from "./helpers.ts";
import { sql } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { ANSWERS, type Field, type Fields } from "../lib/docs/answers.ts";
import examples from "../lib/docs/examples.json" with { type: "json" };
import { reportByName, reports } from "../lib/reports/registry.ts";
import { ids, prepared, shortened } from "../scripts/api-docs.ts";

/** The day on which something happens in the made-up site that does not happen on others. */
const STRANGE = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
/** What else to ask of a report, so that every part of its answer is seen at least once. */
const MORE: Record<string, Record<string, unknown>[]> = {
  get_overview: [{ goal: "first_real_call" }, { range: "today", versus: "none" }], get_breakdown: [{ by: "event", goal: "first_real_call" }, { by: "region" }, { by: "city" }],
  get_visits: [{ limit: 100, range: "90d" }, { account_id: ":account" }], get_sources: [{ by: "utm_campaign", goal: "first_real_call", credit: "linear" }, { by: "entry" }], get_leads: [{ by: "prop:size", range: "90d", limit: 100 }, { by: "kind", versus: "none" }],
  get_revenue: [{ by: "prop:plan", versus: "none" }, { by: "referrer", range: "12m" }], get_recurring: [{ by: "sub:interval", range: "90d", versus: "none" }, { by: "channel", range: "7d" }], get_event: [{ event: "invoice_paid" }, { event: "signup_clicked", versus: "none" }, { event: "call_answered", by: "prop:minutes" }],
  run_funnel: [{ steps: [{ page: "/pricing" }, { event: "signup_completed" }], counts: "mixed", versus: "none" }], explain_funnel: [{ steps: [{ page: "/pricing" }, { event: "signup_completed" }], counts: "mixed" }],
  get_stuck_accounts: [{ funnel_id: ":funnel", step: 1, limit: 50 }], get_retention: [{ entity: "user", period: "month" }], get_journeys: [{ unit: "account", show: "events" }], list_accounts: [{ sort: "revenue" }, { status: "excluded" }],
  get_bots: [{ range: "12m", unconfirmed: true }], get_bot_pages: [{ range: "90d", missing: true }], list_notes: [{ range: "90d" }, { from: STRANGE, to: STRANGE }, { range: "90d", limit: 1 }],
  get_account: [{ account_id: ":left" }],
};
/** What neither the made-up site nor what is added to it here has a reason to say. */
const UNSEEN: Record<string, string> = {
  "*.gap": "after a full month on a service", "*.sorting": "while a rule sorts older visits", "*.truncated": "after more visits than one question reads", "*.rows.imported": "after an import from another tool",
  "get_visits.lookedBackTo": "after looking through very many visits", "get_visits.note": "for a small town", "get_alerts.waits": "while something is missing", "get_account.likely.couldBring": "once customers are a year old", "get_account.account.is_user": "in a version that comes",
};
/** Things that happen on a real site, and that the made-up one knows nothing of. */
async function lived(): Promise<void> {
  const latest = "(select id from frondsight.sessions where site_id = 'demo' and account_id is null order by last_at desc limit 1)", day = STRANGE;
  await sql("update frondsight.sessions set hostname = 'www.demo.example', region = 'Stockholm', city = 'Stockholm', lat = 59.3, lon = 18.1 where site_id = 'demo' and country = 'SE'");
  await sql(`insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, revenue, currency) select site_id, last_at, 'invoice_paid', 'stripe', visitor_id, id, 49, 'EUR' from frondsight.sessions where id = ${latest}`);
  await sql("insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency, props) select site_id, now() - interval '1 minute', 'invoice_paid', 'stripe', id, 20, 'USD', '{\"reason\":\"renewal\"}' from frondsight.accounts where site_id = 'demo' order by id limit 1");
  await sql("update frondsight.accounts set country = 'SE', region = 'Stockholm', device = 'Mobile', browser = 'Safari', os = 'iOS', hostname = 'www.demo.example', made_by = (select id from frondsight.sources where site_id = 'demo') where site_id = 'demo'");
  await sql("update frondsight.accounts set excluded = true, excluded_by = 'manual' where site_id = 'demo' and id = $1", [known.left]);
  await sql("update frondsight.funnels set steps = jsonb_set(steps, '{0,filters}', '[{\"key\":\"plan\",\"op\":\"is_not\",\"value\":\"Free\"}]') where site_id = 'demo' and position = 1");
  // Whoever makes the call has a company, and the others have none. The channel says the same.
  await sql("update frondsight.accounts a set props = a.props || jsonb_build_object('company', x.made), channel = case when x.made then 'Partner' else 'Fair' end from (select id, exists (select 1 from frondsight.events e where e.site_id = 'demo' and e.account_id = b.id and e.name = 'first_real_call') as made from frondsight.accounts b where site_id = 'demo') x where a.site_id = 'demo' and a.id = x.id");
  await sql("insert into frondsight.subscriptions (site_id, id, source, customer_id, status, currency, monthly, started_at, ended_at) select 'demo', 'other-' || n, 'stripe', 'cus_other' || n, case when n < 3 then 'active' else 'ended' end, case when n < 3 then 'USD' else 'EUR' end, 10, now() - interval '9 days', case when n < 3 then null else now() - interval '8 days' end from generate_series(1, 40) n");
  await sql("insert into frondsight.subscription_changes (site_id, subscription_id, at, monthly, how) select site_id, id, started_at, 10, 'start' from frondsight.subscriptions where site_id = 'demo' and ended_at is not null and id like 'other-%' union all select site_id, id, ended_at, 0, 'seen' from frondsight.subscriptions where site_id = 'demo' and id like 'other-%' and ended_at is not null");
  await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, entry_path, exit_path, channel, referrer_host, country) select gen_random_uuid(), 'demo', 'crowd-' || n, $1, $1, 1, '/', '/', 'Referral', 'news.ycombinator.com', 'US' from generate_series(1, 900) n", [`${day}T11:00:00Z`]);
  await sql("insert into frondsight.sources (site_id, name, url_env, mapping, last_started_at, last_error) values ('demo', 'Another', 'SOURCE_OTHER_URL', '{}', now(), 'The password is wrong.')");
  const [{ id }] = await sql("insert into frondsight.note_sources (site_id, kind) values ('demo', 'bluesky') returning id");
  await sql("insert into frondsight.notes (site_id, at, kind, body, link, word, source_id, made_by) values ('demo', $1, 'mention', 'Somebody wrote about us', 'https://bsky.app/profile/example.com/post/1', 'demo', $2, 'source')", [`${day}T10:00:00Z`, id]);
}

/** Goes through an answer with what is said about it. `seen` collects the paths that had something in them. */
function odd(value: any, fields: Fields, path: string, seen: Set<string>): string[] {
  const out: string[] = [];
  for (const name of Object.keys(value)) if (!(name in fields)) out.push(`${path}.${name} has no sentence: ${JSON.stringify(value[name])?.slice(0, 80)}`);
  for (const [name, field] of Object.entries(fields)) {
    const here = `${path}.${name}`, one = value[name];
    if (one === undefined) { if (!field.sometimes) out.push(`${here} is not there`); continue; }
    if (one === null) { if (!field.empty) out.push(`${here} is null`); continue; }
    seen.add(here); out.push(...wrong(one, field, here, seen));
  }
  return out;
}
const PLAIN: Record<string, (value: unknown) => boolean> = {
  number: value => typeof value === "number", text: value => typeof value === "string" && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/.test(value), "true or false": value => typeof value === "boolean",
  moment: value => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value), day: value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value),
};
function wrong(value: any, field: Field, here: string, seen: Set<string>): string[] {
  if (field.kind === "object") return value && typeof value === "object" && !Array.isArray(value) ? (field.of ? odd(value, field.of, here, seen) : []) : [`${here} is no object`];
  if (field.kind !== "list") return PLAIN[field.kind](value) ? [] : [`${here} is not a ${field.kind}: ${JSON.stringify(value).slice(0, 60)}`];
  if (!Array.isArray(value)) return [`${here} is no list`];
  return value.flatMap(one => (one === null ? (field.holes ? [] : [`${here} has a null in it`]) : field.of ? odd(one, field.of, here, seen) : PLAIN[field.each!](one) ? [] : [`${here} holds something that is not a ${field.each}: ${JSON.stringify(one).slice(0, 60)}`]));
}
const every = (answer: any, name: string, seen: Set<string>) => [...new Set(ANSWERS[name].list ? (answer as any[]).flatMap(one => odd(one, ANSWERS[name].answer, name, seen)) : odd(answer, ANSWERS[name].answer, name, seen))];
const paths = (fields: Fields, path: string): string[] => Object.entries(fields).flatMap(([name, field]) => [`${path}.${name}`, ...(field.of ? paths(field.of, `${path}.${name}`) : [])]);

let known: Record<string, string>;
beforeAll(async () => { await reset(); await prepared(); known = await ids(); [known.left] = (await sql("select id from frondsight.accounts where site_id = 'demo' and id <> $1 order by id desc limit 1", [known.account])).map(row => row.id); await lived(); }, 60_000);
afterAll(stop);

it("says something about every report, and about none that is not there", () => {
  expect(Object.keys(ANSWERS).toSorted()).toEqual(reports.map(report => report.name).toSorted());
  expect(Object.keys(examples)).toEqual(Object.keys(ANSWERS));
  for (const [name, { about }] of Object.entries(ANSWERS)) expect(about, name).toMatch(/^[A-Z].{10,108}[.]$/);
});

describe("the answer of", () => {
  it.each(reports.map(report => report.name))("%s holds what the reference says", async name => {
    const site = (await siteById("demo", true))!, seen = new Set<string>(), filled = (settings: Record<string, unknown>) => Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, typeof value === "string" && value.startsWith(":") ? known[value.slice(1)] : value]));
    for (const settings of [ANSWERS[name].ask, ...(MORE[name] ?? [])]) {
      const answer = JSON.parse(JSON.stringify(await reportByName(name)!.run(site, filled(settings))));
      expect(every(answer, name, seen), JSON.stringify(settings)).toEqual([]);
      expect(every(shortened(answer), name, new Set())).toEqual([]);
    }
    if (name === "get_recurring") { await sql("update frondsight.sites set short_days = 3 where id = 'demo'"); expect(every(JSON.parse(JSON.stringify(await reportByName(name)!.run((await siteById("demo", true))!, {}))), name, seen)).toEqual([]); }
    if (name === "get_visit") for (const { id } of (await reportByName("get_visits")!.run(site, { limit: 60, range: "90d" }) as any).visits) expect(every(JSON.parse(JSON.stringify(await reportByName(name)!.run(site, { visit_id: id }))), name, seen)).toEqual([]);
    if (name === "get_account") for (const sort of ["likely", "revenue", "events"]) for (const { id } of (await reportByName("list_accounts")!.run(site, { sort }) as any).accounts.slice(0, 40)) expect(every(JSON.parse(JSON.stringify(await reportByName(name)!.run(site, { account_id: id, limit: 100 }))), name, seen)).toEqual([]);
    expect(paths(ANSWERS[name].answer, name).filter(path => !seen.has(path) && !(path in UNSEEN) && !(path.replace(/^\w+/, "*") in UNSEEN)), "a sentence without a field").toEqual([]);
  });
});

it("shows examples that still look like the answers", () => {
  for (const [name, { answer }] of Object.entries(examples)) expect(every(answer, name, new Set()), `Run scripts/api-docs.ts again: ${name}`).toEqual([]);
});
