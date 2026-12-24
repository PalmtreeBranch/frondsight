import { goalIn } from "@/lib/aim.ts";
import { json } from "@/lib/api/http.ts";
import { getRule, looksAtAccounts, matches } from "@/lib/alerts/rules.ts";
import { askedOf, listSent, OTHERS, RESULTS } from "@/lib/alerts/sent.ts";
import { can } from "@/lib/auth/roles.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { Busy, Gate } from "@/lib/core/gate.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { toCsv } from "@/lib/csv.ts";
import { givenId } from "@/lib/ingest/leads.ts";
import { ORIGINS, valueLabel } from "@/lib/labels.ts";
import { whereToTurn } from "@/lib/operator.ts";
import { isPays, listAccounts, PAYS, SORTS, type AccountSort, type AccountStatus } from "@/lib/query/accounts.ts";
import { busyText } from "@/lib/query/busy.ts";
import { isModel, MODELS, UNKNOWN, type Model } from "@/lib/query/attribution-math.ts";
import { isMoneyBy, isSourceBy, moneyReport, SOURCE_BY, sourceReport } from "@/lib/query/attribution.ts";
import { hiddenEvents, titles } from "@/lib/event-names.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import { eventAccounts, eventList, isEventBy, pickEvents, splitEvent, splitLabel, splitName, whoOf } from "@/lib/query/events.ts";
import { DIMENSIONS, type Filters, type Subject } from "@/lib/query/filters.ts";
import { getFunnel, peopleAt, seeFunnel, type AtStep } from "@/lib/query/funnels.ts";
import { isLeadBy, LEAD_BY, leadKinds, leadReport, leadRows, type LeadRow } from "@/lib/query/leads.ts";
import { placesNamed } from "@/lib/places/credit.ts";
import { REVENUE_PARTS, withRenewals } from "@/lib/query/money.ts";
import { choiceRows, listRows, outcomes } from "@/lib/query/outcomes.ts";
import { newcomers, newIn, newRows } from "@/lib/query/newcomers.ts";
import { periodOf } from "@/lib/query/period.ts";
import { isoDate, type Range } from "@/lib/query/range.ts";
import { KINDS, lossRate, type Kind } from "@/lib/query/recurring-math.ts";
import { hasSubscriptions, isRecurringBy, recurringReport } from "@/lib/query/recurring.ts";
import { cohortsAsked, retention } from "@/lib/query/retention.ts";
import { notSingly } from "@/lib/query/singly.ts";
import { isBreakdownKey } from "@/lib/query/web.ts";
import { linkParts, readLink } from "@/lib/query/whole-link.ts";
import { whom } from "@/lib/query/whom.ts";
import { filtersIn } from "@/lib/segments.ts";
import { memberView, type Viewer } from "@/lib/share/view.ts";
import { forMember } from "../../access.ts";

type Query = Record<string, string>;
const names = Object.keys(MODELS) as Model[], kinds = Object.keys(KINDS) as Kind[];
const cents = (value: number) => Math.round(value * 100) / 100;
const linkNames = async (siteId: string) => Object.fromEntries((await sql<{ id: string; name: string }>("select id, name from frondsight.links where site_id = $1", [siteId])).map(link => [link.id, link.name]));

/** What says which row it is. A whole link has a column for each of its parts. */
const LINK = ["First page", "Campaign source", "Campaign medium", "Campaign", "Ad or link", "Search term"];
/** The licence of the file of places ends on a table without its name, and the head of the column is the only place for it. */
const called = async (by: string, label: string) => (by === "whole_link" ? LINK : [[label, ...(by === "region" || by === "city" ? (await placesNamed()).places_from ?? [] : [])].join(", ")]);
const nameOf = (by: string, value: string, names?: Record<string, string>) => { const link = by === "whole_link" ? readLink(value) : null; return link ? Object.values(linkParts(link)) : [valueLabel(by, value, names), ...(by === "whole_link" ? LINK.slice(1).map(() => null) : [])]; };

const keysOf = (rows: { props: Record<string, unknown> }[]) => [...new Set(rows.flatMap(row => Object.keys(row.props)))].slice(0, 60);
/** One cell for each property. Every object has something under "constructor", and only what somebody sent counts. */
const cellsOf = (keys: string[], props?: Record<string, unknown> | null) => keys.map(key => (props && Object.hasOwn(props, key) ? props[key] : null));
class Missing extends Error { status = 404; }
class TooLarge extends Missing { status = 413; }
const askedFor = (site: Site, range: Range, query: Query, filters: Filters) => leadReport(site, range, { by: isLeadBy(query.by) ? query.by : "channel", model: isModel(query.credit) ? query.credit : "first", filters, kind: query.kind || null });
/** Tables with a line for each account, lead or change. */
const SINGLY = new Set(["lead_list", "changes", "stopped", "reached", "event_accounts", "accounts", "newcomers"]);
/** Tables of how things are now, whatever the period says. */
const NOW = new Set(["accounts", "alert", "retention", "sent"]);

/** What each table is made of, as its page is, so that both follow the same filters. An alert has conditions of its own. */
const SUBJECTS: Partial<Record<string, Subject>> = { sources: "money", breakdown: "money", leads: "money", lead_list: "money", revenue: "money", recurring: "accounts", changes: "accounts", stopped: "funnels", reached: "funnels", events: "events", event: "events", event_accounts: "events", accounts: "accounts", newcomers: "money", retention: "accounts" };

/** Who is at a step of a funnel. Of a visitor without an account it is the visit in which they reached it. */
async function atStep(site: Site, range: Range, query: Query, filters: Filters, who: AtStep): Promise<string> {
  const funnel = await getFunnel(site.id, query.id ?? ""), step = Number(query.step) - 1;
  if (!funnel || !(Number.isInteger(step) && step >= 0 && step < funnel.steps.length - (who === "stopped" ? 1 : 0))) throw new Missing("This funnel, or this step of it, no longer exists.");
  if (funnel.entity === "visitor" && !site.single_visits) throw new Missing("This site does not show visits one by one.");
  const { progress, now } = await seeFunnel(site, funnel, range, undefined, filters), rows = await peopleAt(site, funnel, progress, step, who, now, { limit: 50_000 }), keys = keysOf(rows), account = funnel.entity === "account", last = step === funnel.steps.length - 1, visits = !account && site.single_visits;
  return toCsv(["Id", ...(account ? [] : ["Account"]), "Reached this step", "Time to finish ends", ...(who === "stopped" ? ["Still has time"] : last ? [] : ["Went on"]), "Last seen", "Channel", ...(visits ? ["Visit", "Country", "First page"] : []), ...keys],
    rows.map(row => [row.entity, ...(account ? [] : [row.accountId]), row.since, row.deadline, ...(who === "reached" && last ? [] : [(who === "stopped" ? row.waiting : row.wentOn) ? "yes" : "no"]), row.lastSeen, row.channel, ...(visits ? [row.visit?.id, row.visit?.country, row.visit?.entry] : []), ...cellsOf(keys, row.props)]));
}

/** The tables of the dashboard, whole and as they are filtered on screen. */
const tables: Record<string, (site: Site, range: Range, query: Query, filters: Filters, viewer: Viewer) => Promise<string>> = {
  async sources(site, range, query, filters) {
    const by = isSourceBy(query.by) ? query.by : "channel", goal = goalIn(query.goal, null), [report, links, recurring] = await Promise.all([sourceReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first", goal, filters, renewals: withRenewals(query) }), linkNames(site.id), hasSubscriptions(site.id)]);
    return toCsv([...await called(by, SOURCE_BY[by].label), "Visitors", "Leads", ...(goal ? [goal] : []), "New accounts", "New paying", ...(recurring ? [`New recurring revenue a month ${site.currency}`] : []), "Payments", `Revenue ${site.currency}`, `Ad spend ${site.currency}`], report.rows.map(row => [...nameOf(by, row.value, links), row.visitors, row.leads, ...(goal ? [row.goals] : []), row.signups, row.customers, ...(recurring ? [cents(row.recurring)] : []), row.payments, row.revenue, row.cost]));
  },
  async breakdown(site, range, query, filters, viewer) {
    const by = isBreakdownKey(query.by) ? query.by : "page", goal = goalIn(query.goal, site.aim), limit = 50_000, [rows, links, recurring] = await Promise.all([
      "choose" in query ? choiceRows(site, range, by, { filters, limit, results: true, goal, renewals: withRenewals(query), viewer }) : outcomes(site, range, { by: [by], filters, goal, renewals: withRenewals(query) }).then(({ by: lists }) => listRows(site, range, by, { filters, limit, viewer, brought: lists.get(by) })), linkNames(site.id), hasSubscriptions(site.id)]);
    const own = by === "page" ? { name: "Page", extra: "Views" } : by === "event" ? { name: "Event", extra: "Times" } : { name: by === "whole_link" ? "" : DIMENSIONS[by].label, extra: null };
    return toCsv([...await called(by, own.name), "Visitors", ...(own.extra ? [own.extra] : []), "Leads", ...(goal ? [goal] : []), "New accounts", "New paying", ...(recurring ? [`New recurring revenue a month ${site.currency}`] : []), "Payments", `Revenue ${site.currency}`],
      rows.map(({ value, visitors, extra, brought }) => [...(by === "event" && value !== UNKNOWN ? [value] : nameOf(by, value, links)), visitors, ...(own.extra ? [extra ?? 0] : []), brought!.leads, ...(goal ? [brought!.goals] : []), brought!.signups, brought!.customers, ...(recurring ? [cents(brought!.recurring)] : []), brought!.payments, brought!.revenue]));
  },
  async leads(site, range, query, filters) {
    const by = isLeadBy(query.by) ? query.by : "channel", [{ rows }, links, kinds] = await Promise.all([askedFor(site, range, query, filters), linkNames(site.id), leadKinds(site.id)]), names = { ...links, ...Object.fromEntries(kinds.map(kind => [kind.key, kind.label])) };
    return toCsv([...await called(by, by.startsWith("prop:") ? by.slice(5) : isSourceBy(by) ? SOURCE_BY[by].label : LEAD_BY[by as keyof typeof LEAD_BY]), "Leads", "Signed up", "Customers", `New recurring revenue a month ${site.currency}`, `Revenue ${site.currency}`, `Ad spend ${site.currency}`], rows.map(row => [...nameOf(by, row.value, names), row.leads, row.accounts, row.customers, cents(row.recurring), cents(row.revenue), row.cost]));
  },
  async lead_list(site, range, query, filters) {
    const { listed, became } = await askedFor(site, range, query, filters), rows: LeadRow[] = [];
    for (let i = 0; i < listed.length; i += 5_000) rows.push(...await leadRows(site.id, listed.slice(i, i + 5_000)));
    const keys = keysOf(rows), then = (id: string) => { const what = became.get(id); return what === "already" ? ["before", null] : what ? ["yes", Math.round(what.days * 10) / 10] : ["no", null]; };
    return toCsv(["When", "Kind", "Id", "Status", "Page", "Channel", "Campaign source", "Medium", "Campaign", "Ad or link", "Search term", "Referring site", "First page", "Country", "Device", "Sent from", "Account", "Customer", "Days to customer", ...keys],
      rows.map(row => [row.at, row.kind, givenId(row.id), row.status, row.page, row.channel, row.source, row.medium, row.campaign, row.content, row.term, row.referrer, row.entry, row.country, row.device, ORIGINS[row.origin], row.accountId, ...then(row.id), ...cellsOf(keys, row.props)]));
  },
  async revenue(site, range, query, filters) {
    const by = isMoneyBy(query.by) ? query.by : "channel", [report, links] = await Promise.all([moneyReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first", filters, renewals: withRenewals(query) }), linkNames(site.id)]);
    return toCsv([...await called(by, by.startsWith("prop:") ? by.slice(5) : SOURCE_BY[by as keyof typeof SOURCE_BY].label), `Revenue ${site.currency}`, "New paying", `Ad spend ${site.currency}`, ...names.map(name => `Revenue, ${MODELS[name].label.toLowerCase()}`), ...REVENUE_PARTS.map(({ label }) => `${label} ${site.currency}`)], report.rows.map(row => [...nameOf(by, row.value, links), cents(row.revenue), row.customers, row.cost, ...names.map(name => cents(row.models[name])), ...REVENUE_PARTS.map(({ key }) => cents(row[key]))]));
  },
  async recurring(site, range, query, filters) {
    const by = isRecurringBy(query.split) ? query.split : "plan", [{ rows }, links] = await Promise.all([recurringReport(site, range, { by, model: isModel(query.credit) ? query.credit : "first", limit: 0, filters }), linkNames(site.id)]);
    return toCsv([...await called(by, by === "plan" ? "Plan" : /^(prop|sub):/.test(by) ? by.slice(by.indexOf(":") + 1) : SOURCE_BY[by as keyof typeof SOURCE_BY].label), `A month at the end ${site.currency}`, `A month at the start ${site.currency}`, "Paying at the end", "Paying at the start", ...kinds.flatMap(kind => [KINDS[kind].label, `${KINDS[kind].label} ${site.currency}`]), "Lost per month"],
      rows.map(({ value, figures }) => { const rate = lossRate(figures); return [...nameOf(by, value, links), cents(figures.closing), cents(figures.opening), figures.payers, figures.openingPayers, ...kinds.flatMap(kind => [figures.moves[kind].payers, cents(figures.moves[kind].monthly)]), rate === null ? null : Math.round(rate * 10_000) / 10_000]; }));
  },
  async changes(site, range, _, filters) {
    const { changes } = await recurringReport(site, range, { limit: 50_000, filters }), keys = keysOf(changes.map(row => ({ props: row.props ?? {} })));
    return toCsv(["When", "Id", "Customer in Stripe", "What", "Plan before", "Plan after", `A month before ${site.currency}`, `A month after ${site.currency}`, ...keys], changes.map(row => [row.at, row.accountId, row.customer, KINDS[row.kind].label, row.from, row.to, cents(row.before), cents(row.after), ...cellsOf(keys, row.props)]));
  },
  async alert(site, _, query) {
    const rule = await getRule(site.id, query.id);
    if (!rule) throw new Missing("This alert no longer exists.");
    if (!looksAtAccounts(rule)) throw new Missing(`This alert is about what happens, so there is no list of ${plural(site.account_noun)} that match.`);
    const rows = await matches(site.id, rule, 50_000), keys = keysOf(rows);
    return toCsv(["Id", "Since", "Over the limit since", "Last seen", "Channel", ...keys], rows.map(row => [row.account_id, row.since, row.due, row.last_seen_at, row.channel, ...cellsOf(keys, row.props)]));
  },
  stopped: (site, range, query, filters) => atStep(site, range, query, filters, "stopped"),
  reached: (site, range, query, filters) => atStep(site, range, query, filters, "reached"),
  async retention(site, _, query, filters) {
    const { asked } = cohortsAsked(query), { cohorts } = await retention(site, asked, filters), name = asked.period.charAt(0).toUpperCase() + asked.period.slice(1);
    // Empty is what nobody can know yet. The period that is still running can only go up.
    return toCsv(["Started", asked.entity === "user" ? "Users" : "Accounts", ...Array.from({ length: asked.cohorts }, (_, k) => `${name} ${k}`), "Not over yet"], cohorts.map(cohort => [cohort.start, cohort.size, ...cohort.counts, cohort.partial === null ? null : `${name} ${cohort.partial}`]));
  },
  async events(site, range, query, filters) {
    const [found, hidden, named] = await Promise.all([eventList(site, range, filters), hiddenEvents(site.id), titles(site.id)]), rows = pickEvents(found.rows.filter(row => !hidden.has(row.name)), query, named);
    const held = range.versus !== "none";
    return toCsv(["Event", "Sent from", "Times", ...(held ? [range.versus === "year" ? "Times a year before" : "Times before"] : []), "Accounts", "Visitors", "Last seen", "Called", `Revenue ${site.currency}`], rows.map(row => [row.name, row.origins.map(origin => ORIGINS[origin]).join(", "), row.count, ...(held ? [row.previous] : []), row.accounts, row.visitors, row.last, eventTitle(row.name, named), row.revenue]));
  },
  async event(site, range, query, filters) {
    if (!query.name || !isEventBy(query.by)) throw new Missing("Choose an event, and what to split it by.");
    const by = query.by, who = await whoOf(site.id, query.name), { rows } = await splitEvent(site, range, query.name, by, who, 5000, filters);
    return toCsv([splitName(by), "Times", who === "account" ? "Accounts" : "Visitors"], rows.map(row => [splitLabel(by, row.value), row.count, row.people]));
  },
  async event_accounts(site, range, query, filters) {
    const rows = await eventAccounts(site, range, query.name ?? "", 50_000, filters), keys = keysOf(rows.map(row => ({ props: row.props ?? {} })));
    return toCsv(["Id", "Times", "First", "Last", `Revenue ${site.currency}`, ...keys], rows.map(row => [row.id, row.count, row.first, row.last, row.revenue, ...cellsOf(keys, row.props)]));
  },
  async accounts(site, _, query, filters) {
    const pick = <T extends string>(value: string | undefined, allowed: readonly T[]) => allowed.find(item => item === value);
    const { rows } = await listAccounts(site, { search: query.q, status: pick<AccountStatus>(query.status, ["all", "active", "quiet", "inactive", "excluded"]), sort: pick<AccountSort>(query.sort, SORTS) ?? (isPays(query.pays) ? PAYS[query.pays].sort : undefined), pays: isPays(query.pays) ? query.pays : null, perPage: 50_000, filters }), keys = keysOf(rows), rated = rows.some(row => row.score !== null);
    return toCsv(["Id", "Created", "Last seen", "Channel", "Active days, 30 days", "Events, 30 days", "Users", `Revenue ${site.currency}`, ...(rated ? ["Likely to pay, 1 to 5"] : []), "Paid first", "First visit", "Trial ends", "Cancelled on", "Runs until", "Country", "Device", "Browser", "System", ...keys], rows.map(row => [row.id, row.created_at, row.last_seen_at, row.channel, row.activeDays, row.events, row.users, row.revenue, ...(rated ? [row.score] : []), row.firstPaid, row.firstVisit, row.trialEnds, row.canceled, row.runsUntil, row.country, row.device, row.browser, row.os, ...cellsOf(keys, row.props)]));
  },
  async newcomers(site, range, query, filters) {
    const asked = newIn(query);
    if (!asked) throw new Missing("Say whether it is about those who signed up, or about those who paid.");
    const { people } = await newcomers(site, range, asked, filters), rows = await newRows(site, people), keys = keysOf(rows.map(row => ({ props: row.known?.props ?? {} })));
    return toCsv(["Id", "User, when there is no account", asked.what === "paid" ? "Paid first" : "Signed up", "Counts for", "Last seen", `Revenue ${site.currency}`, "Channel", ...keys], rows.map(row => [row.account, row.user, new Date(row.at), Math.round(row.part * 1000) / 1000, row.known?.last_seen_at ?? null, cents(row.revenue), row.channel, ...cellsOf(keys, row.known?.props)]));
  },
  /** A line for each message and place. Whose address it went to, and what went wrong there, is for those who can change it. */
  async sent(site, _, query, _filters, viewer) {
    const all = !!viewer.role && can(viewer.role, "manage"), asked = askedOf(query), { rows } = await listSent(site, { ...asked, limit: 20_000 });
    return toCsv(["When", "Alert or summary", "Subject", "Text", "Id", "Where to", "Result", "Arrived", "Why not"], rows.flatMap(({ at, kind, rule, account, words, places }) => places.filter(place => !asked.result || place.state === asked.result).map(place =>
      [at, rule?.name ?? OTHERS[kind] ?? kind, words?.subject, words && [words.body.map(part => part.text).join(""), ...words.lines].filter(Boolean).join("\n"), account, all ? place.name : place.sort, RESULTS[place.state], place.state === "sent" ? place.at : null, all ? place.why : null])));
  },
};

/**
 * A table can take a gigabyte of memory while it is made, so a service makes one at a time. Then it is kept until somebody
 * has fetched it, on however slow a line, for ten minutes at most. There is room for eight, two of them of one workspace.
 * The next one of the same workspace begins as soon as the one before is fetched, or after a minute, so whoever is next
 * never waits for a slow line. After three minutes in line it is over, and the reader hears that there is a lot going on.
 */
const first = new Gate({ each: 1, all: 8, line: 5, lineAll: 50 }), keeping = new Gate({ each: 2, all: 8 }), making = new Gate({ each: 1, all: 1 });
const PATIENCE = 180_000, SLOW = 60_000, HELD = 600_000, PIECE = 65_536, LARGEST = 64 * 2 ** 20;
const inTurn = (site: Site, gone: AbortSignal, make: () => Promise<string>) => new Promise<ReadableStream>((answer, fail) => {
  const workspace = site.workspace_id, late = new AbortController(), over = setTimeout(() => late.abort(new Busy()), PATIENCE).unref(), signal = AbortSignal.any([gone, late.signal]);
  first.run(workspace, () => new Promise<void>((next, broke) => void keeping.run(workspace, async () => {
    const bytes = await making.run(workspace, async () => {
      clearTimeout(over); const text = await make();
      // Whoever closed the page needs no table any more.
      gone.throwIfAborted();
      if (Buffer.byteLength(text) > LARGEST) throw new TooLarge("This table is too large for one file. Choose a shorter period or a filter.");
      return new TextEncoder().encode(text);
    }, signal);
    const slow = setTimeout(next, SLOW).unref();
    await new Promise<void>(done => {
      let at = 0, kept: NodeJS.Timeout;
      const end = () => { clearTimeout(kept); done(); };
      gone.addEventListener("abort", end);
      answer(new ReadableStream({
        // The download fails then. Half a table that looks like a whole one would be worse.
        start(file) { kept = setTimeout(() => { file.error(new Error("Nobody fetched this table in time.")); done(); }, HELD).unref(); },
        pull(file) { if (at < bytes.length) file.enqueue(bytes.subarray(at, (at += PIECE))); else { file.close(); end(); } },
        cancel: end,
      }));
    });
    clearTimeout(slow);
  }, signal).then(next, broke)), signal).catch(fail).finally(() => clearTimeout(over));
});

export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const { searchParams } = new URL(request.url), query: Query = Object.fromEntries(searchParams), viewer = memberView(member.role, member.all);
  if (!Object.hasOwn(tables, query.report ?? "")) return json({ error: "There is no such table." }, 404);
  // What the page cannot follow it says there, and its table leaves it out as well.
  const range = await periodOf(site, query), of = NOW.has(query.report) ? isoDate(new Date(), site.timezone) : `${isoDate(range.from, site.timezone)}-to-${isoDate(new Date(range.to.getTime() - 1), site.timezone)}`, subject = SUBJECTS[query.report], asked = subject ? (await filtersIn(site, subject, viewer, searchParams)).filters : {}, hidden = SINGLY.has(query.report) ? notSingly(asked) : null;
  if (hidden) return json({ error: hidden }, 403);
  const make = async () => tables[query.report](site, range, query, await whom(site, viewer, asked), viewer);
  try {
    return new Response(hosted() ? await inTurn(site, request.signal, make) : await make(), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${query.report}-${of}.csv"`, "cache-control": "no-store" } });
  } catch (error) {
    if (busyText(error) || error === request.signal.reason) throw error;
    if (error instanceof Missing) return json({ error: error.message }, error.status);
    console.error("[frondsight] export failed:", error);
    return json({ error: `The table could not be made. ${whereToTurn()}` }, 500);
  }
}, { reader: request, guests: true });
