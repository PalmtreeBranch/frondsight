import type { Site } from "../core/sites.ts";
import { sql } from "../core/db.ts";
import { valueLabel } from "../labels.ts";
import { describeRule, listRules, matches } from "../alerts/rules.ts";
import { accountCounts, accountDetail, accountTimeline, listAccounts, productTotals } from "../query/accounts.ts";
import { isModel, MODELS, type Model } from "../query/attribution-math.ts";
import { accountPath, isMoneyBy, isSourceBy, moneyReport, SOURCE_BY, sourceReport } from "../query/attribution.ts";
import { getFunnel, listFunnels, runFunnel, stoppedAt } from "../query/funnels.ts";
import { DIMENSIONS, FILTER_KEYS, readFilters } from "../query/filters.ts";
import { journeys } from "../query/journeys.ts";
import { resolveRange } from "../query/range.ts";
import { retention } from "../query/retention.ts";
import { breakdown, live, webOverview, type BreakdownKey } from "../query/web.ts";
import { eventNames } from "../ingest/record.ts";
import { parseCondition } from "../query/conditions.ts";

/**
 * Every report that can be read from outside, once. The HTTP API and the MCP server both serve this list, so an
 * assistant sees the same numbers as the dashboard.
 */
export interface Report { name: string; title: string; description: string; input: { type: "object"; properties: Record<string, any>; required?: string[]; additionalProperties: false }; run(site: Site, args: Record<string, any>): Promise<unknown> }

const RANGE = {
  range: { type: "string", enum: ["today", "yesterday", "7d", "30d", "90d", "12m"], description: "Period, in the site's time zone. Default 30d. Ignored when from and to are given." },
  from: { type: "string", description: "First day, YYYY-MM-DD. Use together with to." },
  to: { type: "string", description: "Last day, YYYY-MM-DD, included." },
};
const FILTERS = { filters: { type: "object", description: `Narrow to visits that match, for example {"channel":"Organic search"}. Keys: ${FILTER_KEYS.join(", ")}.`, additionalProperties: { type: "string" } } };
const object = (properties: Record<string, any>, required?: string[]) => ({ type: "object" as const, properties, ...(required ? { required } : {}), additionalProperties: false as const });
const rangeOf = (site: Site, args: Record<string, any>) => resolveRange(args, site.timezone);
const said = (range: ReturnType<typeof rangeOf>) => ({ from: range.from.toISOString(), to: range.to.toISOString(), comparedWith: { from: range.previousFrom.toISOString(), to: range.previousTo.toISOString() } });
const limitOf = (value: unknown, fallback: number, max: number) => Math.min(max, Math.max(1, Math.round(Number(value) || fallback)));
const uuid = (value: unknown) => { if (typeof value !== "string" || !/^[0-9a-f-]{36}$/i.test(value)) throw new Error("That id is not valid. List the items first and use an id from there."); return value; };
const percent = (value: number) => Math.round(value * 1000) / 10;

const modelOf = (value: unknown): Model => { if (value === undefined || value === "") return "first"; if (!isModel(value)) throw new Error(`credit must be one of ${Object.keys(MODELS).join(", ")}.`); return value; };
const CREDIT = { credit: { type: "string", enum: Object.keys(MODELS), description: `Which visit gets the credit when several led to one signup or payment. Default first. ${Object.entries(MODELS).map(([key, { hint }]) => `${key}: ${hint}`).join(" ")}` } };
/** Shared credit gives long fractions, which only cost an assistant tokens. */
const tidy = <T>(value: T): T => JSON.parse(JSON.stringify(value, (_, item) => (typeof item === "number" ? Math.round(item * 100) / 100 : item)));
const linkNames = async (siteId: string) => Object.fromEntries((await sql<{ id: string; name: string }>("select id, name from frondsight.links where site_id = $1", [siteId])).map(link => [link.id, link.name]));

export const reports: Report[] = [
  {
    name: "get_overview", title: "Overview", input: object({ ...RANGE, ...FILTERS }),
    description: "Totals for a period and the one before it: visitors, visits, page views, bounce rate, active and new accounts, revenue. Start here. Cookieless visitors are counted once per day, so a person who returns on another day counts again.",
    async run(site, args) {
      const range = rangeOf(site, args), web = await webOverview(site, range, readFilters(args.filters ?? {}));
      const [product, before] = await Promise.all([productTotals(site, range.from, range.to), productTotals(site, range.previousFrom, range.previousTo)]);
      return { site: site.name, currency: site.currency, timezone: site.timezone, period: said(range), web: web.totals, webBefore: web.previous, product, productBefore: before, series: web.series };
    },
  },
  {
    name: "get_breakdown", title: "Breakdown", input: object({ by: { type: "string", enum: ["page", "event", ...Object.keys(DIMENSIONS)] }, limit: { type: "integer", minimum: 1, maximum: 200 }, ...RANGE, ...FILTERS }, ["by"]),
    description: "Visitors split by page, event, channel, referrer, campaign, country, device, browser or system. For page and event, extra is the number of views or events.",
    async run(site, args) {
      if (!["page", "event", ...Object.keys(DIMENSIONS)].includes(args.by)) throw new Error("Unknown breakdown.");
      const range = rangeOf(site, args);
      return { period: said(range), rows: await breakdown(site, range, args.by as BreakdownKey, readFilters(args.filters ?? {}), limitOf(args.limit, 25, 200)) };
    },
  },
  { name: "get_live", title: "Right now", description: "Visitors in the last five minutes, where they are, and the latest events.", input: object({}), run: site => live(site) },
  {
    name: "list_events", title: "Event names", description: "Every event name that has been recorded, with counts and when it last happened. Use it before building a question around an event.", input: object({}),
    run: site => eventNames(site.id),
  },
  {
    name: "list_funnels", title: "Funnels", description: "Saved funnels with their steps and ids.", input: object({}),
    async run(site) { return (await listFunnels(site.id)).map(({ id, name, entity, ordering, window_hours, steps }) => ({ id, name, counts: entity, ordering, window_hours, steps })); },
  },
  {
    name: "run_funnel", title: "Run a funnel", input: object({ funnel_id: { type: "string" }, by: { type: "string", description: 'Split by "channel", "country", "device" or an account property such as "prop:plan".' }, ...RANGE }, ["funnel_id"]),
    description: "How many entered a saved funnel in the period and reached each step. dropped means the time window ended; waiting means they still have time. When small is true, quote the counts and not the percentages.",
    async run(site, args) {
      const funnel = await getFunnel(site.id, uuid(args.funnel_id));
      if (!funnel) throw new Error("No funnel has that id.");
      const range = rangeOf(site, args), { progress: _, ...result } = await runFunnel(site, funnel, range, args.by);
      return { name: funnel.name, counts: funnel.entity, period: said(range), ...result, steps: result.steps.map(step => ({ ...step, fromPrevious: percent(step.fromPrevious), fromStart: percent(step.fromStart) })), units: "fromPrevious and fromStart are percentages" };
    },
  },
  {
    name: "get_stuck_accounts", title: "Stuck accounts", input: object({ funnel_id: { type: "string" }, step: { type: "integer", minimum: 1, description: "The last step they did, counted from 1." }, limit: { type: "integer", minimum: 1, maximum: 200 }, ...RANGE }, ["funnel_id", "step"]),
    description: "The accounts that did one funnel step and not the next, newest first.",
    async run(site, args) {
      const funnel = await getFunnel(site.id, uuid(args.funnel_id));
      if (!funnel) throw new Error("No funnel has that id.");
      const step = Number(args.step);
      if (!(step >= 1 && step < funnel.steps.length)) throw new Error(`step must be between 1 and ${funnel.steps.length - 1}.`);
      return { funnel: funnel.name, accounts: await stoppedAt(site, funnel, rangeOf(site, args), step - 1, new Date(), limitOf(args.limit, 50, 200)) };
    },
  },
  {
    name: "get_alerts", title: "Alerts", description: "Alert rules, and the accounts that match each of them right now.", input: object({}),
    async run(site) { return Promise.all((await listRules(site.id)).map(async rule => ({ id: rule.id, name: rule.name, enabled: rule.enabled, rule: describeRule(rule, site.account_noun), accounts: (await matches(site.id, rule, 50)).map(({ account_id, since, props }) => ({ account_id, since, props })) }))); },
  },
  {
    name: "list_accounts", title: "Accounts", input: object({ search: { type: "string", description: "Matches the id, a property or the channel." }, status: { type: "string", enum: ["all", "active", "quiet", "inactive", "excluded"] }, sort: { type: "string", enum: ["last_seen", "created", "events", "revenue"] }, page: { type: "integer", minimum: 1 } }),
    description: "Accounts with their properties, activity in the last 30 days, channel and revenue. Accounts are pseudonymous: there are ids and properties here, not names.",
    async run(site, args) {
      const allowed = { status: ["all", "active", "quiet", "inactive", "excluded"], sort: ["last_seen", "created", "events", "revenue"] };
      const pick = (key: "status" | "sort") => (allowed[key].includes(args[key]) ? args[key] : undefined);
      const [list, counts] = await Promise.all([listAccounts(site, { search: args.search && String(args.search), status: pick("status"), sort: pick("sort"), page: limitOf(args.page, 1, 10_000) }), accountCounts(site)]);
      return { counts, total: list.total, accounts: list.rows.map(({ total: _, ...row }: any) => row) };
    },
  },
  {
    name: "get_account", title: "One account", input: object({ account_id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 300 } }, ["account_id"]),
    description: "One account: properties, every visit that led to its first payment, how far it got in each funnel, its most common events and its latest timeline.",
    async run(site, args) {
      const id = String(args.account_id), detail = await accountDetail(site, id);
      if (!detail) throw new Error("No account has that id.");
      const [timeline, path] = await Promise.all([accountTimeline(site, id, { limit: limitOf(args.limit, 50, 300) }), accountPath(site, id)]);
      return { ...detail, path: { ...path, steps: path.steps.map(({ shares: _, ...step }) => step) }, timeline };
    },
  },
  {
    name: "get_sources", title: "Sources", input: object({ by: { type: "string", enum: Object.keys(SOURCE_BY), description: "Default channel. link means the campaign links saved in FrondSight." }, ...CREDIT, goal: { type: "string", description: "An event name from list_events, to count next to signups and payments." }, limit: { type: "integer", minimum: 1, maximum: 200 }, ...RANGE, ...FILTERS }),
    description: "Where visitors came from, and how many signups, new paying accounts and how much revenue each source led to, with ad spend when it is known. ads holds what was spent and the revenue credited to the channels it was spent on. Use filters to go into one source, for example by utm_campaign with the filter channel Paid search. Signups and customers can be fractions when credit is shared.",
    async run(site, args) {
      const by = args.by || "channel", range = rangeOf(site, args);
      if (!isSourceBy(by)) throw new Error(`by must be one of ${Object.keys(SOURCE_BY).join(", ")}.`);
      const [{ rows, totals, direct, truncated, ...rest }, names] = await Promise.all([sourceReport(site, range, { by, model: modelOf(args.credit), goal: args.goal ? String(args.goal).slice(0, 80) : null, filters: readFilters(args.filters ?? {}) }), by === "link" ? linkNames(site.id) : {}]);
      return tidy({ ...rest, currency: site.currency, period: said(range), totals, visitorsWithoutSource: direct, truncated, rows: rows.slice(0, limitOf(args.limit, 50, 200)).map(row => (by === "link" ? { ...row, value: valueLabel(by, row.value, names) } : row)) });
    },
  },
  {
    name: "get_revenue", title: "Revenue", input: object({ by: { type: "string", description: `One of ${Object.keys(SOURCE_BY).join(", ")}, or an account property such as "prop:plan". Default channel.` }, ...CREDIT, ...RANGE }),
    description: "Revenue and what led to it: totals with first and later payments, revenue per source under every way to give credit, the most common paths of visits before a first payment, and how long that took. Refunds are subtracted. Only the site's own currency is added up; other currencies are listed separately. (unknown) is money from accounts without a recorded visit.",
    async run(site, args) {
      const by = args.by || "channel", range = rangeOf(site, args);
      if (!isMoneyBy(by)) throw new Error(`by must be one of ${Object.keys(SOURCE_BY).join(", ")}, or prop: and the name of a property.`);
      const [{ rows, series: _, recent, ...rest }, names] = await Promise.all([moneyReport(site, range, { by, model: modelOf(args.credit) }), by === "link" ? linkNames(site.id) : {}]);
      return tidy({ ...rest, currency: site.currency, period: said(range), rows: rows.slice(0, 50).map(row => (by === "link" ? { ...row, value: valueLabel(by, row.value, names) } : row)), latestPayments: recent.slice(0, 10).map(({ ts, account_id, name, revenue, channel }) => ({ ts, account_id, name, revenue, channel })) });
    },
  },
  {
    name: "get_retention", title: "Retention", input: object({ entity: { type: "string", enum: ["account", "user"] }, period: { type: "string", enum: ["day", "week", "month"] }, cohorts: { type: "integer", minimum: 2, maximum: 24 }, start_event: { type: "string", description: "Cohorts start at the first time this happened. Left out: account creation, or a user's first event." }, return_event: { type: "string", description: "What counts as coming back. Left out: any event." }, mode: { type: "string", enum: ["on", "after"] } }),
    description: "Cohorts by period, and how many came back in each later period. partial marks the period that is still running.",
    async run(site, args) {
      const entity = args.entity === "user" ? "user" : "account";
      return retention(site, { entity, period: ["day", "week", "month"].includes(args.period) ? args.period : "week", cohorts: limitOf(args.cohorts, 8, 24), start: args.start_event ? parseCondition({ event: args.start_event }) : "created", back: args.return_event ? parseCondition({ event: args.return_event }) : "any", mode: args.mode === "after" ? "after" : "on" });
    },
  },
  {
    name: "get_journeys", title: "Journeys", input: object({ unit: { type: "string", enum: ["session", "account"] }, show: { type: "string", enum: ["pages", "events", "both"] }, start: { type: "string", description: "Begin at this page or event." }, depth: { type: "integer", minimum: 3, maximum: 6 }, ...RANGE }),
    description: "The most common orders in which pages or events follow each other, per visit or per account.",
    async run(site, args) {
      const range = rangeOf(site, args), result = await journeys(site, range, { unit: args.unit === "account" ? "account" : "session", show: ["pages", "events", "both"].includes(args.show) ? args.show : "pages", start: args.start && String(args.start), depth: limitOf(args.depth, 4, 6) });
      return { period: said(range), total: result.total, paths: result.paths, links: result.links.slice(0, 40).map(({ source, target, value }) => ({ from: result.nodes.find(node => node.id === source)?.label, to: result.nodes.find(node => node.id === target)?.label, value })) };
    },
  },
  {
    name: "get_data_status", title: "Data status", description: "Whether the synced databases are up to date. Check it when a number looks too low.", input: object({}),
    async run(site) { return sql("select name, enabled, last_ok_at, last_error, warnings from frondsight.sources where site_id = $1", [site.id]); },
  },
];

export const reportByName = (name: string) => reports.find(report => report.name === name);
