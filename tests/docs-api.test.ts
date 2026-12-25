/**
 * What the reference says about an answer is what an answer holds. Every report is asked of the made-up site in many ways, and
 * each field has to have its sentence, and each sentence its field.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { odd, paths } from "./docs-fits.ts";
import { reset, stop } from "./helpers.ts";
import { saveBotSettings } from "../lib/bots/settings.ts";
import { sql } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { ANSWERS } from "../lib/docs/answers.ts";
import examples from "../lib/docs/examples.json" with { type: "json" };
import { kindKey } from "../lib/ingest/leads.ts";
import { reportByName, reports } from "../lib/reports/registry.ts";
import { notePassed } from "../lib/through/path.ts";
import { ids, prepared, shortened } from "../scripts/api-docs.ts";

/** The day on which something happens in the made-up site that does not happen on others. */
const STRANGE = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
/** What else to ask of a report, so that every part of its answer is seen at least once. */
const MORE: Record<string, Record<string, unknown>[]> = {
  get_overview: [{ goal: "first_real_call" }, { renewals: false }, { range: "today", versus: "none" }, { range: "12m" }], get_breakdown: [{ by: "event", goal: "first_real_call" }, { by: "region" }, { by: "city" }, { by: "whole_link" }],
  get_visits: [{ limit: 100, range: "90d" }, { account_id: ":account" }, { range: "90d", filters: { event: "signup_clicked" } }, { range: "90d", account_id: ":trying" }], get_sources: [{ renewals: false }, { range: "12m" }, { by: "utm_campaign", goal: "first_real_call", credit: "linear" }, { by: "entry" }, { by: "whole_link", goal: "first_real_call" }], get_leads: [{ by: "prop:size", range: "90d", limit: 100 }, { range: "12m" }, { by: "kind", versus: "none" }, { by: "whole_link", range: "90d" }],
  get_revenue: [{ renewals: false }, { by: "prop:plan", versus: "none" }, { by: "referrer", range: "12m" }, { by: "whole_link" }], get_recurring: [{ by: "sub:interval", range: "90d", versus: "none" }, { by: "channel", range: "7d" }, { by: "whole_link", range: "90d" }], get_event: [{ event: "invoice_paid" }, { event: "signup_clicked", versus: "none" }, { event: "call_answered", by: "prop:minutes", limit: 1 }, { event: "signup_clicked" }, { event: "first_real_call" }],
  run_funnel: [{ steps: [{ page: "/pricing" }, { event: "signup_completed" }], counts: "mixed", versus: "none" }, { steps: [{ page: "/pricing" }, { event: "signup_completed" }], counts: "visitor" }, { steps: [{ event: "signup_completed" }, { event: "invoice_paid", absent: true }] }, { funnel_id: ":off" }], list_events: [{}, { hidden: true, versus: "none" }], explain_funnel: [{ steps: [{ page: "/pricing" }, { event: "signup_completed" }], counts: "mixed" }],
  get_stuck_accounts: [{ funnel_id: ":funnel", step: 1, limit: 50 }, { steps: [{ event: "signup_completed" }, { event: "first_real_call", absent: true }, { event: "invoice_paid" }], step: 1, limit: 50 }, { steps: [{ page: "/pricing" }, { event: "signup_completed" }], counts: "mixed", step: 1 }], get_retention: [{ entity: "user", period: "month" }], get_journeys: [{ unit: "account", show: "events" }, { unit: "account", show: "events", filters: { country: "SE" } }], list_accounts: [{ sort: "revenue" }, { status: "excluded" }, { pays: "customers", sort: "first_paid" }, { pays: "trial", sort: "trial_ends" }, { pays: "cancelled", sort: "canceled" }, { new: "paid", range: "90d" }, { search: ":user" }], get_buyers: [{ range: "12m", by: "country" }, { range: "7d", parts: ["when", "time"] }],
  get_bots: [{ range: "12m", unconfirmed: true }], get_bot_pages: [{ range: "90d", missing: true }], list_notes: [{ range: "90d" }, { from: STRANGE, to: STRANGE }, { range: "90d", limit: 1 }],
  get_account: [{ account_id: ":left" }, { account_id: ":account", text: true }], get_visit: [{ visit_id: ":paid" }, { visit_id: ":visit", text: true }], get_sent_messages: [{ rule: "summaries" }, { limit: 100 }],
  draft_alert: [{ kind: "stuck", conditions: { until: { event: "first_real_call" }, hours: 48 } }, { kind: "traffic" }, { kind: "event", conditions: { event: { page: "/pricing" } }, text: "é".repeat(1_500) }],
};
/** Every report that can be narrowed is asked so too: for a channel, for two things at once, for places where few people live, for something that nobody has, and for a segment. */
const NARROWED: Record<string, unknown>[] = [...[{ channel: "Email" }, { country: "SE", device: "Mobile" }, { region: "SE:Gotland" }, { city: "SE:Stockholm:Vaxholm" }, { channel: "Nowhere" }].map(filters => ({ filters })), { segment: "nordics" }];
/** Everything that a report can be split by, as it says itself. Some answers have a field more for one of them. */
const splits = (name: string): string[] => { const { enum: all, description = "" } = reportByName(name)!.input.properties.by ?? {}; return all ?? /one of ([\w, ]+), or /i.exec(description)?.[1].split(", ") ?? []; };
/** What neither the made-up site nor what is added to it here has a reason to say. */
const UNSEEN: Record<string, string> = {
  "get_live.eventsSince": "only with filters on a site with more than 5,000 visits a day",
  "*.gap": "after a full month on a service", "*.sorting": "while a rule sorts older visits", "*.truncated": "after more visits than one question reads", "*.rows.imported": "after an import from another tool", "*.visitsSince": "after the oldest visits went", "get_overview.adsBefore.earnedBefore": "when a channel earned something in the earlier period before its first cost, which is in it too", "get_overview.webBeforeLeftOut": "after visits went without totals", "*.totals": "after an import, or when old visits went", "*.totals.source": "with them", "*.totals.from": "with them", "*.totals.to": "with them", "*.daysLeftOut": "when totals cannot answer", "*.daysLeftOut.from": "with them", "*.daysLeftOut.to": "with them", "*.since": "with it", "*.notPlaced": "when a filter asks totals for what is too small for a row", "get_event.cameWithReadFrom": "for an event that came more than 20,000 times",
  "get_visits.lookedBackTo": "after looking through very many visits", "get_alerts.waits": "while something is missing", "draft_alert.traffic.usual": "after some weeks", "get_account.likely.couldBring": "once customers are a year old", "get_buyers.likely.accounts.couldBring": "the same", "get_buyers.where.largestSharePaid": "when one source did better than chance explains", "list_accounts.accounts.couldBring": "the same", "*.visits.chance.couldBring": "the same", "get_visit.chance.couldBring": "the same", "get_live.people.chance.couldBring": "the same", "get_account.account.is_user": "in a version that comes",
  "list_exclusions.removal.stopped": "after somebody stopped one",
  "get_domain.names.warning": "while something is in the way of a name",
  "get_payment_connections.providers.key.endsAt": "with a key that ends by itself", "get_payment_connections.providers.webhook.lastMessageAt": "after a message of a webhook",
  ...Object.fromEntries(["first", "all"].flatMap(which => ["payments", "revenue"].map(what => [`get_buyers.when.${which}Payments.${what}`, "where most payments come with a date and no time"]))),
  // On which hours the first payments fall in the made-up site changes from day to day, and often two have as many.
  ...Object.fromEntries(["", ".weekday", ".hours"].map(what => [`get_buyers.when.peakOfFirstPayments${what}`, "when one time has more first payments than every other"])),
  "list_segments.leftOut": "for somebody who may not see customers",
  ...Object.fromEntries(["", ".weekday", ".hours"].map(part => [`get_buyers.when.peakOfFirstPayments${part}`, "when enough first payments fell on the same hours, which hangs on the hour that the example is drawn at"])),
};
/** Things that happen on a real site, and that the made-up one knows nothing of. */
async function lived(): Promise<void> {
  notePassed("demo", false); await saveBotSettings("demo", { unseen: ["gptbot", "company:openai"] });
  const latest = "(select id from frondsight.sessions where site_id = 'demo' and account_id is null order by last_at desc limit 1)", day = STRANGE;
  await sql("update frondsight.sessions set hostname = 'www.demo.example', region = 'Stockholm', city = 'Stockholm', lat = 59.3, lon = 18.1 where site_id = 'demo' and country = 'SE'");
  await sql(`insert into frondsight.events (site_id, ts, name, source, visitor_id, session_id, revenue, currency, was, was_currency) select site_id, last_at, 'invoice_paid', 'stripe', visitor_id, id, 49, 'EUR', 55, 'USD' from frondsight.sessions where id = ${latest}`);
  await sql("insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency, props) select site_id, now() - interval '1 minute', 'invoice_paid', 'stripe', id, 20, 'USD', '{\"reason\":\"renewal\"}' from frondsight.accounts where site_id = 'demo' and id = $1", [known.account]);
  await sql("update frondsight.links set utm_term = 'crm' where site_id = 'demo'"); await sql("update frondsight.spend set impressions = 900, clicks = 12 where site_id = 'demo'");
  await sql("insert into frondsight.chores (id, state) values ('places', '{\"used\":[\"DBIP-City-Lite\"]}')");
  await sql("update frondsight.accounts set country = 'SE', region = 'Stockholm', device = 'Mobile', browser = 'Safari', os = 'iOS', hostname = 'www.demo.example', made_by = (select id from frondsight.sources where site_id = 'demo') where site_id = 'demo'");
  // Of some a server told, so nobody knows where they are.
  await sql("update frondsight.accounts set country = null, region = null where site_id = 'demo' and id <> $1 and hashtext(id) % 3 = 0", [known.account]);
  await sql("update frondsight.accounts set excluded = true, excluded_by = 'manual' where site_id = 'demo' and id = $1", [known.left]);
  await sql("update frondsight.funnels set steps = jsonb_set(steps, '{0,filters}', '[{\"key\":\"plan\",\"op\":\"is_not\",\"value\":\"Free\"}]') where site_id = 'demo' and position = 1");
  known.off = (await sql("insert into frondsight.funnels (site_id, name, entity, window_hours, steps, position, off_at) values ('demo', 'Old', 'account', 24, $1, 9, now()) returning id", [JSON.stringify([{ page: "pricing", match: "has", host: "www.demo.example" }, { event: "signup_completed" }, { event: "left", absent: true }])]))[0].id;
  await sql("update frondsight.events set props = '{\"place\":\"top\"}' where site_id = 'demo' and name = 'signup_clicked'");
  // What the generator draws depends on the hour. So one account has been through everything: an ad behind every visit, a call before the first of them, and another question after it had paid.
  const ad = "referrer_host = 'google.com', utm_source = 'google', utm_medium = 'cpc', utm_campaign = 'bookings', utm_content = 'open-all-night', utm_term = 'answering service', campaign_id = '21837465910'";
  await sql(`update frondsight.accounts set ${ad}, landing_path = '/pricing', attributed_by = 'visit' where site_id = 'demo' and id = $1`, [known.account]);
  await sql(`update frondsight.sessions set ${ad} where site_id = 'demo' and account_id = $1`, [known.account]);
  for (const [id, at] of [["s:called", "(select min(started_at) - interval '1 day' from frondsight.sessions where site_id = 'demo' and account_id = $2)"], ["s:asked", "now() - interval '10 seconds'"]]) await sql(`insert into frondsight.leads (site_id, id, source, at, kind, kind_key, account_id, path, status, props, channel, auto_channel, referrer_host, utm_source, utm_campaign) values ('demo', $1, 'server', ${at}, 'Phone call', $3, $2, '/pricing', 'won', '{"minutes":4}', 'Paid social', 'Paid social', 'instagram.com', 'instagram', 'autumn-video')`, [id, known.account, kindKey("Phone call")]);
  known.paid = (await sql("select id::text from frondsight.sessions where site_id = 'demo' and account_id = $1 order by started_at desc limit 1", [known.account]))[0].id;
  [known.user] = (await sql("update frondsight.users set props = '{\"role\":\"owner\"}' where site_id = 'demo' and account_id = $1 returning id", [known.account])).map(row => row.id);
  // Somebody who has not paid yet is on the site.
  [known.trying] = ((await reportByName("list_accounts")!.run((await siteById("demo", true))!, { sort: "likely" })) as any).accounts.filter((row: any) => row.likely && row.firstVisit).map((row: any) => row.id);
  await sql("update frondsight.sessions set started_at = now() - interval '2 minutes', last_at = now() where id = (select id from frondsight.sessions where site_id = 'demo' and account_id = $1 order by started_at desc limit 1)", [known.trying]);
  // Whoever makes the call has a company, and the others have none. The channel says the same.
  await sql("update frondsight.accounts a set props = a.props || jsonb_build_object('company', x.made), channel = case when x.made then 'Partner' else 'Fair' end from (select id, exists (select 1 from frondsight.events e where e.site_id = 'demo' and e.account_id = b.id and e.name = 'first_real_call') as made from frondsight.accounts b where site_id = 'demo') x where a.site_id = 'demo' and a.id = x.id");
  // Right after they sign up, those who will make it read something, and those who will not leave something out.
  await sql("insert into frondsight.events (site_id, ts, name, source, account_id) select e.site_id, e.ts + interval '1 second', case when a.props ? 'company' and a.props->>'company' = 'true' then 'guide_read' else 'guide_closed' end, 'server', a.id from frondsight.events e join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id where e.site_id = 'demo' and e.name = 'signup_completed'");
  await sql("insert into frondsight.subscriptions (site_id, id, source, customer_id, status, currency, monthly, started_at, ended_at) select 'demo', 'other-' || n, 'stripe', 'cus_other' || n, case when n < 3 then 'active' else 'ended' end, case when n < 3 then 'USD' else 'EUR' end, 10, now() - interval '9 days', case when n < 3 then null else now() - interval '8 days' end from generate_series(1, 40) n");
  await sql("insert into frondsight.subscription_changes (site_id, subscription_id, at, monthly, how) select site_id, id, started_at, 10, 'start' from frondsight.subscriptions where site_id = 'demo' and ended_at is not null and id like 'other-%' union all select site_id, id, ended_at, 0, 'seen' from frondsight.subscriptions where site_id = 'demo' and id like 'other-%' and ended_at is not null");
  await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, pageviews, entry_path, exit_path, channel, referrer_host, country) select gen_random_uuid(), 'demo', 'crowd-' || n, $1, $1, 1, '/', '/', 'Referral', 'news.ycombinator.com', 'US' from generate_series(1, 900) n", [`${day}T11:00:00Z`]);
  // A summary that nobody got, a message whose words are gone, and one that only counts. And an alert with words and places of its own.
  await sql("insert into frondsight.sent (site_id, kind, key, place, at, last_error) values ('demo', 'weekly', 'weekly:1', 'none', now() - interval '3 days', 'No place is set up.')");
  await sql("insert into frondsight.sent (site_id, kind, key, place, at, events, about, delivered_at) values ('demo', 'alerts', 'held:1', 'slack', now() - interval '2 days', 12, '{\"held\":true,\"type\":\"alert.held\",\"path\":\"/demo/alerts\"}', now() - interval '2 days')");
  await sql("insert into frondsight.hooks (site_id, name, url_enc, secret_enc) values ('demo', 'Robot', '', '')");
  await sql("update frondsight.alert_rules set subject = 'Look at {{account}}', body = 'It is stuck.', to_whom = jsonb_build_object('hooks', jsonb_build_array((select id from frondsight.hooks where site_id = 'demo'))) where site_id = 'demo' and kind = 'stuck'");
  await sql("insert into frondsight.sources (site_id, name, url_env, mapping, last_started_at, last_error) values ('demo', 'Another', 'SOURCE_OTHER_URL', '{}', now(), 'The password is wrong.')");
  // Ads that ran before the script was on the site.
  await sql("insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, amount) select 'demo', d, d, 'Paid search', 'Paid search', 20 from (select (min(started_at) - interval '20 days')::date as d from frondsight.sessions where site_id = 'demo') x");
  // A customer of paid social from before the first day with a cost of it. Whether the generator draws one hangs on the hour.
  await sql("insert into frondsight.accounts (site_id, id, created_at, first_seen_at, last_seen_at) values ('demo', 'early', now() - interval '110 days', now() - interval '110 days', now() - interval '109 days')");
  await sql("insert into frondsight.sessions (id, site_id, visitor_id, account_id, started_at, last_at, pageviews, entry_path, exit_path, channel, auto_channel, country) values (gen_random_uuid(), 'demo', 'early', 'early', now() - interval '110 days', now() - interval '110 days', 1, '/', '/', 'Paid social', 'Paid social', 'SE')");
  await sql("insert into frondsight.events (site_id, ts, name, source, account_id, revenue, currency) values ('demo', now() - interval '109 days', 'invoice_paid', 'stripe', 'early', 30, 'EUR')");
  const [{ id }] = await sql("insert into frondsight.note_sources (site_id, kind) values ('demo', 'bluesky') returning id");
  await sql("insert into frondsight.notes (site_id, at, kind, body, link, word, source_id, made_by) values ('demo', $1, 'mention', 'Somebody wrote about us', 'https://bsky.app/profile/example.com/post/1', 'demo', $2, 'source')", [`${day}T10:00:00Z`, id]);
}

const every = (answer: any, name: string, seen: Set<string>) => { const { list, bare, answer: fields } = ANSWERS[name], of = !list && Array.isArray(answer) ? bare!.answer : fields; return [...new Set([answer].flat().flatMap(one => odd(one, of, name, seen)))]; };
let known: Record<string, string>;
beforeAll(async () => { await reset(); await prepared(); known = await ids(); [known.left] = (await sql("select id from frondsight.accounts where site_id = 'demo' and id <> $1 order by last_seen_at, id limit 1", [known.account])).map(row => row.id); await lived(); }, 60_000);
afterAll(stop);

it("says something about every report, and about none that is not there", () => {
  expect(Object.keys(ANSWERS).toSorted()).toEqual(reports.map(report => report.name).toSorted());
  expect(Object.keys(examples)).toEqual(Object.keys(ANSWERS));
  for (const [name, { about }] of Object.entries(ANSWERS)) expect(about, name).toMatch(/^[A-Z].{10,108}[.]$/);
});

it("says what every setting means, and what a report takes when it is left out", async () => {
  const site = (await siteById("demo", true))!, still = (answer: unknown) => JSON.stringify(answer).replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, "then");
  for (const { name, input, run } of reports) {
    const { settings = {}, ask } = ANSWERS[name], silent = Object.entries(input.properties as Record<string, { description?: string }>).filter(([, { description }]) => !description).map(([setting]) => setting);
    // Words that the report has by now are said once, there.
    expect(Object.keys(settings).toSorted(), name).toEqual(silent.toSorted());
    for (const [setting, says] of Object.entries(settings)) {
      expect(says, `${name}: ${setting}`).toMatch(/^[A-Z`].{8,}[.]$/); const [, taken] = /Left out, it is `?(\w+)/.exec(says) ?? []; expect(Boolean(taken), `${name}: ${setting}`).toBe(!input.required?.includes(setting)); if (!taken) continue;
      const { [setting]: _, ...rest } = Object.fromEntries(Object.entries(ask).map(([key, value]) => [key, value.startsWith(":") ? known[value.slice(1)] : value])); expect(still(await run(site, { ...rest, [setting]: taken })), `${name}: ${setting}`).toBe(still(await run(site, rest)));
    }
  }
});

describe("the answer of", () => {
  it("many reports depends on what they are split by", () => expect(reports.filter(report => splits(report.name).length > 15).map(report => report.name)).toEqual(["get_breakdown", "run_funnel", "get_sources", "get_leads", "get_revenue", "get_recurring"]));
  // What stands there by hand is held against real answers in a test of its own.
  it.each(reports.map(report => report.name).filter(name => !ANSWERS[name].given))("%s holds what the reference says", async name => {
    const site = (await siteById("demo", true))!, seen = new Set<string>(), filled = (settings: Record<string, unknown>) => Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, typeof value === "string" && value.startsWith(":") ? known[value.slice(1)] : value]));
    const { ask } = ANSWERS[name], narrowed = "filters" in reportByName(name)!.input.properties ? NARROWED.map(more => ({ ...ask, ...more })) : [];
    for (const settings of [ask, ...(MORE[name] ?? []), ...splits(name).map(by => ({ ...ask, by })), ...narrowed]) {
      // What an account does not keep, a report about accounts says that it cannot follow.
      const found = await reportByName(name)!.run(site, filled(settings)).catch((error: Error) => { if (narrowed.includes(settings) && /^This report cannot follow \w+\. /.test(error.message)) return null; throw error; }); if (!found) continue;
      const answer = JSON.parse(JSON.stringify(found));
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
