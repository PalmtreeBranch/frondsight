import { json } from "@/lib/api/http.ts";
import { currentMember } from "@/lib/auth/session.ts";
import { getRule, matches } from "@/lib/alerts/rules.ts";
import { sql } from "@/lib/core/db.ts";
import { siteById, type Site } from "@/lib/core/sites.ts";
import { toCsv } from "@/lib/csv.ts";
import { ORIGINS, valueLabel } from "@/lib/labels.ts";
import { listAccounts, type AccountSort, type AccountStatus } from "@/lib/query/accounts.ts";
import { isModel, MODELS, type Model } from "@/lib/query/attribution-math.ts";
import { isMoneyBy, isSourceBy, moneyReport, SOURCE_BY, sourceReport } from "@/lib/query/attribution.ts";
import { eventAccounts, eventList, isEventBy, pickEvents, splitEvent, splitLabel, splitName, whoOf } from "@/lib/query/events.ts";
import { readFilters } from "@/lib/query/filters.ts";
import { getFunnel, runFunnel, stoppedAt } from "@/lib/query/funnels.ts";
import { isoDate, resolveRange, type Range } from "@/lib/query/range.ts";

type Query = Record<string, string>;
const names = Object.keys(MODELS) as Model[];
const linkNames = async (siteId: string) => Object.fromEntries((await sql<{ id: string; name: string }>("select id, name from frondsight.links where site_id = $1", [siteId])).map(link => [link.id, link.name]));

const keysOf = (rows: { props: Record<string, unknown> }[]) => [...new Set(rows.flatMap(row => Object.keys(row.props)))].slice(0, 60);
class Missing extends Error {}
/** Tables of how things are now, whatever the period says. */
const NOW = new Set(["accounts", "alert"]);

/** The tables of the dashboard, whole and as they are filtered on screen. */
const tables: Record<string, (site: Site, range: Range, query: Query) => Promise<string>> = {
  async sources(site, range, query) {
    const by = isSourceBy(query.by) ? query.by : "channel", goal = query.goal || null, [report, links] = await Promise.all([sourceReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first", goal, filters: readFilters(query) }), linkNames(site.id)]);
    return toCsv([SOURCE_BY[by].label, "Visitors", ...(goal ? [goal] : []), "New accounts", "New paying", `Revenue ${site.currency}`, `Ad spend ${site.currency}`], report.rows.map(row => [valueLabel(by, row.value, links), row.visitors, ...(goal ? [row.goals] : []), row.signups, row.customers, row.revenue, row.cost]));
  },
  async revenue(site, range, query) {
    const by = isMoneyBy(query.by) ? query.by : "channel", [report, links] = await Promise.all([moneyReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first" }), linkNames(site.id)]);
    return toCsv([by.startsWith("prop:") ? by.slice(5) : SOURCE_BY[by as keyof typeof SOURCE_BY].label, `Revenue ${site.currency}`, "New paying", `Ad spend ${site.currency}`, ...names.map(name => `Revenue, ${MODELS[name].label.toLowerCase()}`)], report.rows.map(row => [valueLabel(by, row.value, links), row.revenue, row.customers, row.cost, ...names.map(name => row.models[name])]));
  },
  async alert(site, _, query) {
    const rule = await getRule(site.id, query.id);
    if (!rule) throw new Missing("This alert no longer exists.");
    const rows = await matches(site.id, rule, 50_000), keys = keysOf(rows);
    return toCsv(["Id", "Since", "Over the limit since", "Last seen", "Channel", ...keys], rows.map(row => [row.account_id, row.since, row.due, row.last_seen_at, row.channel, ...keys.map(key => row.props[key])]));
  },
  async stopped(site, range, query) {
    const funnel = await getFunnel(site.id, query.id ?? ""), step = Number(query.step) - 1;
    if (!funnel || !(Number.isInteger(step) && step >= 0 && step < funnel.steps.length - 1)) throw new Missing("This funnel, or this step of it, no longer exists.");
    const now = new Date(), { progress } = await runFunnel(site, funnel, range, undefined, now), rows = await stoppedAt(site, funnel, progress, step, now, 50_000), keys = keysOf(rows);
    return toCsv(["Id", ...(funnel.entity === "account" ? [] : ["Account"]), "Reached this step", "Time to finish ends", "Still has time", "Last seen", "Channel", ...keys], rows.map(row => [row.entity, ...(funnel.entity === "account" ? [] : [row.accountId]), row.since, row.deadline, row.waiting ? "yes" : "no", row.lastSeen, row.channel, ...keys.map(key => row.props[key])]));
  },
  async events(site, range, query) {
    const rows = pickEvents((await eventList(site, range)).rows, query);
    return toCsv(["Event", "Sent from", "Times", "Times before", "Accounts", "Visitors", "Last seen"], rows.map(row => [row.name, row.origins.map(origin => ORIGINS[origin]).join(", "), row.count, row.previous, row.accounts, row.visitors, row.last]));
  },
  async event(site, range, query) {
    if (!query.name || !isEventBy(query.by)) throw new Missing("Choose an event, and what to split it by.");
    const by = query.by, who = await whoOf(site.id, query.name), { rows } = await splitEvent(site, range, query.name, by, who, 5000);
    return toCsv([splitName(by), "Times", who === "account" ? "Accounts" : "Visitors"], rows.map(row => [splitLabel(by, row.value), row.count, row.people]));
  },
  async event_accounts(site, range, query) {
    const rows = await eventAccounts(site, range, query.name ?? "", 50_000), keys = keysOf(rows.map(row => ({ props: row.props ?? {} })));
    return toCsv(["Id", "Times", "First", "Last", `Revenue ${site.currency}`, ...keys], rows.map(row => [row.id, row.count, row.first, row.last, row.revenue, ...keys.map(key => row.props?.[key])]));
  },
  async accounts(site, _, query) {
    const pick = <T extends string>(value: string | undefined, allowed: readonly T[]) => allowed.find(item => item === value);
    const { rows } = await listAccounts(site, { search: query.q, status: pick<AccountStatus>(query.status, ["all", "active", "quiet", "inactive", "excluded"]), sort: pick<AccountSort>(query.sort, ["last_seen", "created", "events", "revenue"]), perPage: 50_000 }), keys = keysOf(rows);
    return toCsv(["Id", "Created", "Last seen", "Channel", "Active days, 30 days", "Events, 30 days", "Users", `Revenue ${site.currency}`, ...keys], rows.map(row => [row.id, row.created_at, row.last_seen_at, row.channel, row.activeDays, row.events, row.users, row.revenue, ...keys.map(key => row.props[key])]));
  },
};

export async function GET(request: Request, { params }: { params: Promise<{ site: string }> }) {
  if (!(await currentMember())) return json({ error: "Sign in again." }, 401);
  const site = await siteById((await params).site), query: Query = Object.fromEntries(new URL(request.url).searchParams);
  if (!site) return json({ error: "This site no longer exists." }, 404);
  if (!Object.hasOwn(tables, query.report ?? "")) return json({ error: "There is no such table." }, 404);
  const range = resolveRange(query, site.timezone), last = isoDate(new Date(range.to.getTime() - 1000), site.timezone);
  try {
    const text = await tables[query.report](site, range, query);
    return new Response(text, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${query.report}-${NOW.has(query.report) ? "" : `${isoDate(range.from, site.timezone)}-to-`}${last}.csv"`, "cache-control": "no-store" } });
  } catch (error) { if (error instanceof Missing) return json({ error: error.message }, 404); console.error("[frondsight] export failed:", error); return json({ error: "The table could not be made. The server log has the details." }, 500); }
}
