import { goalIn } from "@/lib/aim.ts";
import { json } from "@/lib/api/http.ts";
import { getRule, looksAtAccounts, matches } from "@/lib/alerts/rules.ts";
import { askedOf, listSent, OTHERS, RESULTS } from "@/lib/alerts/sent.ts";
import { can, type Role } from "@/lib/auth/roles.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { Gate, isBusy } from "@/lib/core/gate.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { toCsv } from "@/lib/csv.ts";
import { givenId } from "@/lib/ingest/leads.ts";
import { ORIGINS, valueLabel } from "@/lib/labels.ts";
import { whereToTurn } from "@/lib/operator.ts";
import { listAccounts, type AccountSort, type AccountStatus } from "@/lib/query/accounts.ts";
import { isModel, MODELS, UNKNOWN, type Model } from "@/lib/query/attribution-math.ts";
import { isMoneyBy, isSourceBy, moneyReport, SOURCE_BY, sourceReport } from "@/lib/query/attribution.ts";
import { eventAccounts, eventList, isEventBy, pickEvents, splitEvent, splitLabel, splitName, whoOf } from "@/lib/query/events.ts";
import { DIMENSIONS, readFilters, type Filters } from "@/lib/query/filters.ts";
import { getFunnel, runFunnel, stoppedAt } from "@/lib/query/funnels.ts";
import { isLeadBy, LEAD_BY, leadKinds, leadReport, leadRows, type LeadRow } from "@/lib/query/leads.ts";
import { placesNamed } from "@/lib/places/credit.ts";
import { listRows, outcomes } from "@/lib/query/outcomes.ts";
import { periodOf } from "@/lib/query/period.ts";
import { isoDate, type Range } from "@/lib/query/range.ts";
import { KINDS, lossRate, type Kind } from "@/lib/query/recurring-math.ts";
import { hasSubscriptions, isRecurringBy, recurringReport } from "@/lib/query/recurring.ts";
import { isBreakdownKey } from "@/lib/query/web.ts";
import { forMember } from "../../access.ts";

type Query = Record<string, string>;
const names = Object.keys(MODELS) as Model[], kinds = Object.keys(KINDS) as Kind[];
const cents = (value: number) => Math.round(value * 100) / 100;
const linkNames = async (siteId: string) => Object.fromEntries((await sql<{ id: string; name: string }>("select id, name from frondsight.links where site_id = $1", [siteId])).map(link => [link.id, link.name]));

const keysOf = (rows: { props: Record<string, unknown> }[]) => [...new Set(rows.flatMap(row => Object.keys(row.props)))].slice(0, 60);
class Missing extends Error { status = 404; }
class TooLarge extends Missing { status = 413; }
const askedFor = (site: Site, range: Range, query: Query, filters: Filters) => leadReport(site, range, { by: isLeadBy(query.by) ? query.by : "channel", model: isModel(query.credit) ? query.credit : "first", filters, kind: query.kind || null });
/** Tables of how things are now, whatever the period says. */
const NOW = new Set(["accounts", "alert", "sent"]);

/** The tables of the dashboard, whole and as they are filtered on screen. */
const tables: Record<string, (site: Site, range: Range, query: Query, filters: Filters, role: Role) => Promise<string>> = {
  async sources(site, range, query, filters) {
    const by = isSourceBy(query.by) ? query.by : "channel", goal = query.goal || null, [report, links, recurring] = await Promise.all([sourceReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first", goal, filters }), linkNames(site.id), hasSubscriptions(site.id)]);
    return toCsv([SOURCE_BY[by].label, "Visitors", "Leads", ...(goal ? [goal] : []), "New accounts", "New paying", ...(recurring ? [`New recurring revenue a month ${site.currency}`] : []), `Revenue ${site.currency}`, `Ad spend ${site.currency}`], report.rows.map(row => [valueLabel(by, row.value, links), row.visitors, row.leads, ...(goal ? [row.goals] : []), row.signups, row.customers, ...(recurring ? [cents(row.recurring)] : []), row.revenue, row.cost]));
  },
  async breakdown(site, range, query, filters) {
    const by = isBreakdownKey(query.by) ? query.by : "page", goal = goalIn(query.goal, site.aim), [{ by: lists }, links, recurring] = await Promise.all([outcomes(site, range, { by: [by], filters, goal }), linkNames(site.id), hasSubscriptions(site.id)]);
    const rows = await listRows(site, range, by, { filters, limit: 50_000, brought: lists.get(by) }), own = by === "page" ? { name: "Page", extra: "Views" } : by === "event" ? { name: "Event", extra: "Times" } : { name: DIMENSIONS[by].label, extra: null };
    // A table has no other place for it, and the licence of the file of places ends on a table without it.
    const { places_from = [] } = by === "region" || by === "city" ? await placesNamed() : {};
    return toCsv([[own.name, ...places_from].join(", "), "Visitors", ...(own.extra ? [own.extra] : []), "Leads", ...(goal ? [goal] : []), "New accounts", "New paying", ...(recurring ? [`New recurring revenue a month ${site.currency}`] : []), `Revenue ${site.currency}`],
      rows.map(({ value, visitors, extra, brought }) => [by === "event" && value !== UNKNOWN ? value : valueLabel(by, value, links), visitors, ...(own.extra ? [extra ?? 0] : []), brought!.leads, ...(goal ? [brought!.goals] : []), brought!.signups, brought!.customers, ...(recurring ? [cents(brought!.recurring)] : []), brought!.revenue]));
  },
  async leads(site, range, query, filters) {
    const by = isLeadBy(query.by) ? query.by : "channel", [{ rows }, links, kinds] = await Promise.all([askedFor(site, range, query, filters), linkNames(site.id), leadKinds(site.id)]), names = { ...links, ...Object.fromEntries(kinds.map(kind => [kind.key, kind.label])) };
    return toCsv([by.startsWith("prop:") ? by.slice(5) : isSourceBy(by) ? SOURCE_BY[by].label : LEAD_BY[by as keyof typeof LEAD_BY], "Leads", "Signed up", "Customers", `New recurring revenue a month ${site.currency}`, `Revenue ${site.currency}`, `Ad spend ${site.currency}`], rows.map(row => [valueLabel(by, row.value, names), row.leads, row.accounts, row.customers, cents(row.recurring), cents(row.revenue), row.cost]));
  },
  async lead_list(site, range, query, filters) {
    const { listed, became } = await askedFor(site, range, query, filters), rows: LeadRow[] = [];
    for (let i = 0; i < listed.length; i += 5_000) rows.push(...await leadRows(site.id, listed.slice(i, i + 5_000)));
    const keys = keysOf(rows), then = (id: string) => { const what = became.get(id); return what === "already" ? ["before", null] : what ? ["yes", Math.round(what.days * 10) / 10] : ["no", null]; };
    return toCsv(["When", "Kind", "Id", "Status", "Page", "Channel", "Campaign source", "Medium", "Campaign", "Ad or link", "Search term", "Referring site", "First page", "Country", "Device", "Sent from", "Account", "Customer", "Days to customer", ...keys],
      rows.map(row => [row.at, row.kind, givenId(row.id), row.status, row.page, row.channel, row.source, row.medium, row.campaign, row.content, row.term, row.referrer, row.entry, row.country, row.device, ORIGINS[row.origin], row.accountId, ...then(row.id), ...keys.map(key => row.props[key])]));
  },
  async revenue(site, range, query) {
    const by = isMoneyBy(query.by) ? query.by : "channel", [report, links] = await Promise.all([moneyReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first" }), linkNames(site.id)]);
    return toCsv([by.startsWith("prop:") ? by.slice(5) : SOURCE_BY[by as keyof typeof SOURCE_BY].label, `Revenue ${site.currency}`, "New paying", `Ad spend ${site.currency}`, ...names.map(name => `Revenue, ${MODELS[name].label.toLowerCase()}`)], report.rows.map(row => [valueLabel(by, row.value, links), row.revenue, row.customers, row.cost, ...names.map(name => row.models[name])]));
  },
  async recurring(site, range, query) {
    const by = isRecurringBy(query.split) ? query.split : "plan", [{ rows }, links] = await Promise.all([recurringReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first", limit: 0 }), linkNames(site.id)]);
    return toCsv([by === "plan" ? "Plan" : /^(prop|sub):/.test(by) ? by.slice(by.indexOf(":") + 1) : SOURCE_BY[by as keyof typeof SOURCE_BY].label, `A month at the end ${site.currency}`, `A month at the start ${site.currency}`, "Paying at the end", "Paying at the start", ...kinds.flatMap(kind => [KINDS[kind].label, `${KINDS[kind].label} ${site.currency}`]), "Lost per month"],
      rows.map(({ value, figures }) => { const rate = lossRate(figures); return [valueLabel(by, value, links), cents(figures.closing), cents(figures.opening), figures.payers, figures.openingPayers, ...kinds.flatMap(kind => [figures.moves[kind].payers, cents(figures.moves[kind].monthly)]), rate === null ? null : Math.round(rate * 10_000) / 10_000]; }));
  },
  async changes(site, range) {
    const { changes } = await recurringReport(site, range, { limit: 50_000 }), keys = keysOf(changes.map(row => ({ props: row.props ?? {} })));
    return toCsv(["When", "Id", "Customer in Stripe", "What", "Plan before", "Plan after", `A month before ${site.currency}`, `A month after ${site.currency}`, ...keys], changes.map(row => [row.at, row.accountId, row.customer, KINDS[row.kind].label, row.from, row.to, cents(row.before), cents(row.after), ...keys.map(key => row.props?.[key])]));
  },
  async alert(site, _, query) {
    const rule = await getRule(site.id, query.id);
    if (!rule) throw new Missing("This alert no longer exists.");
    if (!looksAtAccounts(rule)) throw new Missing(`This alert is about what happens, so there is no list of ${plural(site.account_noun)} that match.`);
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
    const held = range.versus !== "none";
    return toCsv(["Event", "Sent from", "Times", ...(held ? [range.versus === "year" ? "Times a year before" : "Times before"] : []), "Accounts", "Visitors", "Last seen"], rows.map(row => [row.name, row.origins.map(origin => ORIGINS[origin]).join(", "), row.count, ...(held ? [row.previous] : []), row.accounts, row.visitors, row.last]));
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
    const { rows } = await listAccounts(site, { search: query.q, status: pick<AccountStatus>(query.status, ["all", "active", "quiet", "inactive", "excluded"]), sort: pick<AccountSort>(query.sort, ["last_seen", "created", "events", "revenue", "likely"]), perPage: 50_000 }), keys = keysOf(rows), rated = rows.some(row => row.score !== null);
    return toCsv(["Id", "Created", "Last seen", "Channel", "Active days, 30 days", "Events, 30 days", "Users", `Revenue ${site.currency}`, ...(rated ? ["Likely to pay, 1 to 5"] : []), ...keys], rows.map(row => [row.id, row.created_at, row.last_seen_at, row.channel, row.activeDays, row.events, row.users, row.revenue, ...(rated ? [row.score] : []), ...keys.map(key => row.props[key])]));
  },
  /** A line for each message and place. Whose address it went to, and what went wrong there, is for those who can change it. */
  async sent(site, _, query, _filters, role) {
    const all = can(role, "manage"), asked = askedOf(query), { rows } = await listSent(site, { ...asked, limit: 20_000 });
    return toCsv(["When", "Alert or summary", "Subject", "Text", "Id", "Where to", "Result", "Arrived", "Why not"], rows.flatMap(({ at, kind, rule, account, words, places }) => places.filter(place => !asked.result || place.state === asked.result).map(place =>
      [at, rule?.name ?? OTHERS[kind] ?? kind, words?.subject, words && [words.body.map(part => part.text).join(""), ...words.lines].filter(Boolean).join("\n"), account, all ? place.name : place.sort, RESULTS[place.state], place.state === "sent" ? place.at : null, all ? place.why : null])));
  },
};

/**
 * A table can take a gigabyte of memory while it is made, so a service makes one at a time. Then it is kept until somebody
 * has fetched it, on however slow a line. That holds up nobody but the next table of the same workspace: there is room for
 * eight, for ten minutes each.
 */
const turns = { each: 1, line: 5, lineAll: 50, patience: 120_000 }, making = new Gate({ ...turns, all: 1 }), keeping = new Gate({ ...turns, all: 8 });
const HELD = 600_000, PIECE = 65_536, LARGEST = 64 * 2 ** 20;
const inTurn = (site: Site, gone: AbortSignal, make: () => Promise<string>) => new Promise<ReadableStream>((answer, fail) => {
  keeping.run(site.workspace_id, async () => {
    const bytes = await making.run(site.workspace_id, async () => {
      // Whoever closed the page needs no table any more, whether they waited for their turn or for the table.
      gone.throwIfAborted(); const text = await make(); gone.throwIfAborted();
      if (Buffer.byteLength(text) > LARGEST) throw new TooLarge("This table is too large for one file. Choose a shorter period or a filter.");
      return new TextEncoder().encode(text);
    });
    await new Promise<void>(done => {
      let at = 0, late: NodeJS.Timeout;
      const end = () => { clearTimeout(late); done(); };
      gone.addEventListener("abort", end);
      answer(new ReadableStream({
        // The download fails then. Half a table that looks like a whole one would be worse.
        start(file) { late = setTimeout(() => { file.error(new Error("Nobody fetched this table in time.")); done(); }, HELD).unref(); },
        pull(file) { if (at < bytes.length) file.enqueue(bytes.subarray(at, (at += PIECE))); else { file.close(); end(); } },
        cancel: end,
      }));
    });
  }).catch(fail);
});

export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const { searchParams } = new URL(request.url), query: Query = Object.fromEntries(searchParams);
  if (!Object.hasOwn(tables, query.report ?? "")) return json({ error: "There is no such table." }, 404);
  const range = await periodOf(site, query), last = isoDate(new Date(range.to.getTime() - 1), site.timezone), make = () => tables[query.report](site, range, query, readFilters(searchParams), member.role);
  try {
    return new Response(hosted() ? await inTurn(site, request.signal, make) : await make(), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${query.report}-${NOW.has(query.report) ? "" : `${isoDate(range.from, site.timezone)}-to-`}${last}.csv"`, "cache-control": "no-store" } });
  } catch (error) {
    if (isBusy(error)) throw error;
    if (error instanceof Missing) return json({ error: error.message }, error.status);
    if (error !== request.signal.reason) console.error("[frondsight] export failed:", error);
    return json({ error: `The table could not be made. ${whereToTurn()}` }, 500);
  }
});
