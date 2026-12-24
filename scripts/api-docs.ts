/**
 * Writes `lib/docs/examples.json`, the answers that stand in the reference of the API. They come from the made-up site and never
 * from a hand, so they look like what a program will get. Run it after an answer has changed:
 *
 *     node --env-file-if-exists=.env scripts/api-docs.ts
 *
 * It makes the made-up site anew, as `npm run demo` does. A test compares the fields of every answer with what the reference says
 * about them, in `tests/docs-api.test.ts`.
 */
import { writeFileSync } from "node:fs";
import { tellWhatHappened } from "../lib/alerts/happen.ts";
import { saveRule } from "../lib/alerts/save.ts";
import { scores } from "../lib/chores/scores.ts";
import { pool, ready, sql } from "../lib/core/db.ts";
import { publicUrl } from "../lib/core/env.ts";
import { siteById } from "../lib/core/sites.ts";
import { ANSWERS } from "../lib/docs/answers.ts";
import { tidy } from "../lib/docs/tidy.ts";
import { recordServerEvents } from "../lib/ingest/record.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { demo } from "./demo.ts";

const DEMO = "demo";
/** A visit of somebody whose account counts. Some are left out of every report, and their visits with them. */
const COUNTED = "exists (select 1 from frondsight.accounts a where a.site_id = s.site_id and a.id = s.account_id and not a.excluded)";
const ask = async (name: string, args: Record<string, unknown> = {}): Promise<any> => reportByName(name)!.run((await siteById(DEMO, true))!, args);

/** The made-up site with what it does not have by itself, such as somebody on it at this moment, a score for its accounts, a connected database, and what the reports of today need besides. */
export async function prepared(): Promise<void> {
  await demo();
  // The latest visits happen now. Whoever has an account among them comes first, and visits of one page say little.
  const moved = `with moved as (select id, now() - row_number() over (order by account_id is null, started_at desc) * interval '40 seconds' - last_at as ahead from (
    (select * from frondsight.sessions s where s.site_id = $1 and s.pageviews > 1 and ${COUNTED} order by s.started_at desc limit 1) union all (select * from frondsight.sessions where site_id = $1 and account_id is null and pageviews > 1 order by started_at desc limit 2)) latest)`;
  await sql(`${moved} update frondsight.events e set ts = e.ts + moved.ahead from moved where e.site_id = $1 and e.session_id = moved.id`, [DEMO]);
  await sql(`${moved} update frondsight.sessions s set started_at = s.started_at + moved.ahead, last_at = s.last_at + moved.ahead from moved where s.site_id = $1 and s.id = moved.id`, [DEMO]);
  await sql("update frondsight.sites set score = true where id = $1", [DEMO]);
  const learned = await scores.run((await siteById(DEMO, true))!, { state: {}, now: new Date(), signal: new AbortController().signal });
  if (learned?.state) await sql("insert into frondsight.chores (id, site_id, state) values ('scores', $1, $2)", [DEMO, learned.state]);
  await sql("insert into frondsight.segments (site_id, name, filters, position) values ($1, 'Nordics', '{\"country\":[\"SE\",\"NO\",\"DK\",\"FI\"]}', 1), ($1, 'Paying from search', '{\"channel\":\"Organic search\",\"reached\":\"paid\"}', 2)", [DEMO]);
  await sql("insert into frondsight.sources (site_id, name, url_env, mapping, last_started_at, last_ok_at, warnings) values ($1, 'Product database', 'SOURCE_MAIN_URL', '{}', now() - interval '3 minutes', now() - interval '3 minutes', $2)", [DEMO, JSON.stringify(["accounts: 2 rows have no id, so they were left out."])]);
  // Two payments a while ago, and an alert that is older than both. What it wrote counts as arrived, because there is nobody to send it to.
  const site = (await siteById(DEMO, true))!; await saveRule(site, { name: "Large payments", kind: "payment", config: { which: "all", from: 100 } });
  await sql("update frondsight.alert_rules set created_at = now() - interval '1 day' where site_id = $1 and kind = 'payment'", [DEMO]);
  const payers = await sql<{ id: string }>("select id from frondsight.accounts where site_id = $1 and not excluded order by last_seen_at desc, id limit 2", [DEMO]);
  for (const [i, { id }] of payers.entries()) {
    await recordServerEvents(site, [{ event: "invoice_paid", accountId: id, revenue: 149 + i * 100, currency: "EUR", timestamp: new Date(Date.now() - (2 - i) * 5 * 60_000).toISOString() }]); await tellWhatHappened();
    await sql("update frondsight.sent set at = at - interval '1 minute' * $2, place = 'slack', delivered_at = at - interval '1 minute' * $2 + interval '3 seconds', try_at = null, last_error = null where site_id = $1 and delivered_at is null", [DEMO, (2 - i) * 5]);
  }
  // Stripe knows the first of them by a number of its own.
  await sql("insert into frondsight.stripe_customers (site_id, customer_id, account_id) values ($1, 'cus_QWERTY12345678', $2)", [DEMO, payers[0].id]);
  // Only an install that takes names has one.
  process.env.OWN_DOMAIN_TARGET ??= "names.example.net";
  await sql(`insert into frondsight.site_names (site_id, name, state, good_until, checked_at, certificate_until, try_at, seen_at)
    values ($1, 'stats.example.com', 'good', now() + interval '14 days', now() - interval '3 hours', now() + interval '60 days', now() + interval '20 hours', now() - interval '2 minutes')`, [DEMO]);
  // Some pages that do not count, a rush of fake visits that is still held back, and what came before it on its way out.
  const over = new Date(Date.now() - 40 * 60_000).toISOString(), want = { kind: "visits", from: over, to: over, filters: { service: "spam.example" }, short: true };
  await sql(`update frondsight.sites set left_out = $2, removing = $3, shield_since = date_trunc('minute', now()) - interval '1 hour', shield_until = date_trunc('minute', now()) + interval '5 hours' where id = $1`, [DEMO, { paths: ["/admin/*", "/thanks"], hosts: ["staging.example.com"], countries: ["AQ"], addresses: ["203.0.113.0/24"] },
    { id: "example", want, what: "Visits, 2026-05-04, source spam.example, one page in less than a second", of: 1_240, done: 1_240, at: over, over }]);
  await sql("insert into frondsight.skipped (site_id, day, why, hits) values ($1, (now() at time zone 'utc')::date, 'page', 31), ($1, (now() at time zone 'utc')::date, 'rush', 12400) on conflict do nothing", [DEMO]);
  // Stripe is connected, and what the server sends counts as well.
  await sql("insert into frondsight.stripe_connections (site_id, key_enc, key_end, asked_at, ok_at, heard_at) values ($1, '', '7890', now() - interval '4 minutes', now() - interval '4 minutes', now())", [DEMO]);
  await sql("insert into frondsight.chores (id, site_id, state) values ('twice', $1, $2)", [DEMO, { found: { at: new Date(Date.now() - 9 * 3_600_000).toISOString(), days: 90, payments: 12, amounts: { EUR: 588 }, providers: ["stripe"], own: ["server"], some: [], alone: 3, aloneAmounts: { EUR: 447 } } }]);
}
/** Without what is only there for an example, such as a database that nobody could read. */
export const tidied = async () => { await sql("update frondsight.sites set left_out = '{}', removing = null, shield_since = null, shield_until = null where id = $1", [DEMO]); await sql("delete from frondsight.skipped where site_id = $1", [DEMO]); for (const gone of ["sources where site_id = $1 and url_env = 'SOURCE_MAIN_URL'", "alert_rules where site_id = $1 and kind = 'payment'", "site_names where site_id = $1 and name = 'stats.example.com'", "stripe_connections where site_id = $1", "segments where site_id = $1", "chores where site_id = $1 and id = 'twice'"]) await sql(`delete from frondsight.${gone}`, [DEMO]); };

/** The ids that `:visit`, `:funnel` and `:account` stand for: one who did much and paid, and whose visit is over. */
export async function ids(): Promise<Record<string, string>> {
  const [found] = await sql<Record<string, string>>(`select (select id from frondsight.funnels where site_id = $1 order by position limit 1) as funnel,
    (select a.id from frondsight.accounts a where a.site_id = $1 and not a.excluded and exists (select 1 from frondsight.leads l where l.site_id = $1 and l.account_id = a.id) and exists (select 1 from frondsight.events e where e.site_id = $1 and e.account_id = a.id and e.revenue > 0) order by a.last_seen_at desc limit 1) as account,
    (select s.id::text from frondsight.sessions s where s.site_id = $1 and ${COUNTED} and s.last_at < now() - interval '1 hour' and s.pageviews > 2 and s.referrer_host is not null order by s.started_at desc limit 1) as visit`, [DEMO]);
  return found;
}
/** The answers to what the examples ask, whole. */
export async function answers(): Promise<Record<string, { ask: Record<string, string>; answer: unknown }>> {
  const known = await ids(), all: Record<string, { ask: Record<string, string>; answer: unknown }> = {};
  for (const [name, { ask: asked, given }] of Object.entries(ANSWERS)) {
    if (given) { all[name] = { ask: asked, answer: given }; continue; }
    const settings = Object.fromEntries(Object.entries(asked).map(([key, value]) => [key, value.startsWith(":") ? known[value.slice(1)] : value]));
    all[name] = { ask: settings, answer: JSON.parse(JSON.stringify(await ask(name, settings))) };
  }
  return all;
}

/** Short enough to read: a few entries of every list, and no more of a text than a line or two. */
export function shortened(value: any): any {
  if (Array.isArray(value)) return value.slice(0, value.every(one => typeof one !== "object" || one === null) ? 5 : JSON.stringify(value[0]).length < 110 ? 4 : 2).map(shortened);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shortened(inner)]));
  // Links lead to the reader's own install, and to the site they have chosen.
  return typeof value === "string" ? value.replaceAll(`${publicUrl()}/${DEMO}`, "https://analytics.example.com/your-site-id") : value;
}

if (process.argv[1]?.endsWith("api-docs.ts")) {
  await ready(); await prepared();
  try {
    const all = Object.entries(await answers()).map(([name, { ask, answer }]) => [name, { ask, answer: shortened(answer) }]);
    writeFileSync(new URL("../lib/docs/examples.json", import.meta.url), `${tidy(Object.fromEntries(all), 88)}\n`);
    console.log(`Wrote the answers of ${all.length} reports.`);
  } finally { await tidied(); await pool().end(); }
}
