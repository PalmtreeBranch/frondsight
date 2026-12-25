import type { Site } from "../core/sites.ts";
import type { Props } from "../ingest/privacy.ts";
import type { Origin } from "../labels.ts";
import { ask, askOne } from "./ask.ts";
import { credit, median, type Model } from "./attribution-math.ts";
import { boughtBy, costsOf, early, follow, isSourceBy, leadsIn, NONE, paidPart, partOf, priced, share, UNKNOWN, wayTo, type SourceBy } from "./attribution.ts";
import { wantsVisit, type Filters } from "./filters.ts";
import { before, slotAt, slotsOf, type Range } from "./range.ts";

/**
 * Leads, and what became of them.
 *
 * A report is about the leads that came in during a period. It says what they are by now: signed up, a customer, and what those
 * customers paid. An account with several leads counts once, and its leads share it the way visits share a payment. The period
 * before is judged after the same time, because a lead of last week has had fewer days to buy anything than one of last month.
 */
export const LEAD_BY = { kind: "Kind", status: "Status", page: "Page" } as const;
export type LeadBy = SourceBy | keyof typeof LEAD_BY | `prop:${string}`;
export const isLeadBy = (value: unknown): value is LeadBy => isSourceBy(value) || (typeof value === "string" && (Object.hasOwn(LEAD_BY, value) || (/^prop:./.test(value) && value.length <= 80)));

const DAY = 86_400_000;
/** The form and the payment can be a moment apart, on two clocks. */
const LEEWAY = 10 * 60_000;

export interface LeadFigures {
  leads: number;
  /** Accounts behind them. Can be a fraction, when several leads or visits share the credit. */
  accounts: number;
  /** Accounts that became customers after they asked, what those have paid, and what their subscriptions are worth a month. */
  customers: number; revenue: number; recurring: number;
}
export interface LeadTotals extends LeadFigures { /** Leads from somebody who was a customer already. They count as leads, and not as new customers. */ already: number; /** The usual number of days from asking to becoming a customer. */ days: number | null }
export interface LeadPoint { at: string; leads: number; customers: number }
/** Whether whoever asked is a customer: since how many days after asking, or already before it. */
export type Became = { days: number } | "already";
interface Against { leads: number; customers: number }
/** A row of a lead, how much of the lead belongs to it, and whether the costs of its channel were known by then. */
type Part = [value: string, share: number, counts: boolean];
export interface LeadReport {
  by: LeadBy; model: Model; totals: LeadTotals; previous: LeadTotals;
  /** By kind, the value is its key. */
  rows: (LeadFigures & { value: string; cost: number | null; /** What to hold against the cost, as in `SourceRow`. */ against: Against })[];
  points: (LeadPoint & { before: Omit<LeadPoint, "at"> | null })[];
  /** What went to ads, and the leads credited to the channels it went to. */
  ads: { spent: number; leads: number; /** Leads from before the costs of their channel were known. They are not among the others. */ before?: number } | null; /** As in `SourceReport`. */ costsSince: Date | null;
  /** Every lead that counts, the latest first, and what became of those that are customers. */
  listed: string[]; became: Map<string, Became>; truncated: boolean;
}
export interface LeadQuestion { by?: LeadBy; model?: Model; filters?: Filters; /** The key of one kind. */ kind?: string | null }

const nothing = (): LeadFigures => ({ leads: 0, accounts: 0, customers: 0, revenue: 0, recurring: 0 });

async function judge(site: Site, range: Range, { by, model, filters, kind }: Required<LeadQuestion>, until: Date) {
  const narrowed = wantsVisit(filters), source: SourceBy = isSourceBy(by) ? by : "channel";
  const [found, costs] = await Promise.all([
    leadsIn<{ label: string | null }>(site, range, source, filters, kind ? params => `l.kind_key = ${params.add(kind)}` : undefined, params => `${by === "status" ? "l.status" : by === "page" ? "l.path" : by.startsWith("prop:") ? `l.props ->> ${params.add(by.slice(5))}` : "l.kind_key"} as label`),
    costsOf(site, range, "channel", filters),
  ]);
  const reach = new Map<string, number>();
  for (const lead of found) if (lead.who) reach.set(lead.who, Math.max(reach.get(lead.who) ?? 0, lead.at));
  const [{ people, truncated }, bought] = await Promise.all([follow(site, reach, source, filters), boughtBy(site, [...reach.keys()].filter(who => !who.startsWith("v:")), until)]);

  const rows = new Map<string, LeadFigures & { value: string; against: Against }>(), totals: LeadTotals = { ...nothing(), already: 0, days: null }, slots = slotsOf(range, site.timezone), points: LeadPoint[] = slots.map(({ at }) => ({ at, leads: 0, customers: 0 }));
  const became = new Map<string, Became>(), listed: string[] = [], groups = new Map<string, { at: number; parts: Part[] }[]>();
  const add = (parts: Part[], weight: number, amounts: Partial<LeadFigures>) => {
    for (const [value, part, counts] of parts) {
      const row = rows.get(value) ?? rows.set(value, { value, ...nothing(), against: { leads: 0, customers: 0 } }).get(value)!;
      if (counts) { row.against.leads += (amounts.leads ?? 0) * part * weight; row.against.customers += (amounts.customers ?? 0) * part * weight; }
      for (const [key, amount] of Object.entries(amounts) as [keyof LeadFigures, number][]) { row[key] += amount * part * weight; totals[key] += amount * part * weight; }
    }
  };
  let forAds = 0, before = 0;
  for (const lead of found) {
    const path = wayTo(lead, people), parts: Part[] = [];
    if (isSourceBy(by)) share(undefined, path, model, narrowed, (value, part, step) => parts.push([value, part, priced(costs, step, lead.at)]));
    else { const part = partOf(path, model, narrowed); if (part) parts.push([lead.label ?? NONE, part, true]); }
    if (!parts.length) continue;
    const slot = points[slotAt(slots, lead.at)], sum = parts.reduce((total, [, part]) => total + part, 0);
    listed.push(lead.id); add(parts, 1, { leads: 1 }); forAds += paidPart(path, model, costs, lead.at); before += paidPart(path, model, costs, lead.at, true);
    if (slot) slot.leads += sum;
    if (!lead.who || lead.who.startsWith("v:")) continue;
    const customer = bought.get(lead.who);
    if (customer && customer.won < lead.at - LEEWAY) { totals.already++; became.set(lead.id, "already"); continue; }
    if (customer) became.set(lead.id, { days: Math.max(0, (customer.won - lead.at) / DAY) });
    (groups.get(lead.who) ?? groups.set(lead.who, []).get(lead.who)!).push({ at: lead.at, parts });
  }
  const took: number[] = [];
  for (const [who, group] of groups) {
    group.reverse();
    const customer = bought.get(who), weights = credit(group.map(({ at }) => ({ at, direct: false })), model), revenue = customer?.payments.reduce((sum, payment) => sum + payment.revenue, 0) ?? 0;
    group.forEach(({ at, parts }, i) => {
      add(parts, weights[i], { ...(who.startsWith("a:") ? { accounts: 1 } : {}), ...(customer ? { customers: 1, revenue, recurring: customer.monthly } : {}) });
      const slot = customer && points[slotAt(slots, at)];
      if (slot) slot.customers += weights[i] * parts.reduce((sum, [, part]) => sum + part, 0);
    });
    if (customer) took.push(Math.max(0, (customer.won - group[0].at) / DAY));
  }
  totals.days = median(took);
  const spent = [...costs.paid?.values() ?? []].reduce((sum, amount) => sum + amount, 0);
  return { totals, rows: [...rows.values()], points, became, listed, ads: spent > 0 ? { spent, leads: forAds, ...early(before) } : null, costsSince: costs.since, truncated };
}

export async function leadReport(site: Site, range: Range, question: LeadQuestion = {}, now = new Date()): Promise<LeadReport> {
  const { by = "channel", model = "first", filters = {}, kind = null } = question, asked = { by, model, filters, kind };
  const [report, past, cost] = await Promise.all([
    judge(site, range, asked, now), judge(site, before(range), { ...asked, by: "kind" }, new Date(now.getTime() - (range.from.getTime() - range.previousFrom.getTime()))),
    isSourceBy(by) ? costsOf(site, range, by, filters).then(({ cost }) => cost) : null,
  ]);
  const last = (value: string) => (value === UNKNOWN ? 2 : value === NONE ? 1 : 0), rows = report.rows.map(row => ({ ...row, cost: cost ? cost.get(row.value) ?? 0 : null }));
  for (const [value, amount] of cost ?? []) if (!report.rows.some(row => row.value === value)) rows.push({ value, ...nothing(), cost: amount, against: { leads: 0, customers: 0 } });
  return {
    ...report, by, model, previous: past.totals, points: report.points.map((point, i) => ({ ...point, before: past.points[i] ?? null })),
    rows: rows.sort((a, b) => last(a.value) - last(b.value) || b.leads - a.leads || b.customers - a.customers || (a.value < b.value ? -1 : 1)),
  };
}

/** The kinds a site has, the most common first. Each goes by the spelling that was used most. */
export const leadKinds = (siteId: string) => ask<{ key: string; label: string; count: number }>(siteId,
  `select kind_key as key, mode() within group (order by kind) as label, count(*) as count from frondsight.leads l where site_id = $1 and not exists (select 1 from frondsight.accounts x where x.site_id = l.site_id and x.id = l.account_id and x.excluded) group by 1 order by 3 desc, 1 limit 100`, [siteId]);
/** The details that leads were sent with, the most common first. */
export const leadKeys = async (siteId: string) => (await ask<{ key: string }>(siteId,
  "select key, count(*) from (select props from frondsight.leads where site_id = $1 order by at desc limit 5000) l, jsonb_object_keys(l.props) as key group by 1 order by 2 desc, 1 limit 40", [siteId])).map(row => row.key);
export const hasLeads = async (siteId: string) => !!(await askOne(siteId, "select 1 from frondsight.leads where site_id = $1 limit 1", [siteId]));

export interface LeadRow {
  id: string; at: Date; origin: Origin; kind: string; kindKey: string; status: string | null; page: string | null; props: Props; accountId: string | null; accountProps: Record<string, unknown> | null; userId: string | null;
  /** The account was named by a person, your server or your database, and not by the visit. */
  tied: boolean;
  /** From the visit in which they asked, or what the lead says itself. */
  channel: string | null; source: string | null; medium: string | null; campaign: string | null; content: string | null; term: string | null; referrer: string | null; entry: string | null; country: string | null; device: string | null;
}
const FROM = { channel: "channel", source: "utm_source", medium: "utm_medium", campaign: "utm_campaign", content: "utm_content", term: "utm_term", referrer: "referrer_host" };
/** These leads with everything that is known about them, in the order they are asked for. */
export const leadRows = (siteId: string, ids: string[]) => ask<LeadRow>(siteId,
  `select l.id, l.at, l.source as origin, l.kind, l.kind_key as "kindKey", l.status, l.path as page, l.props, l.account_id as "accountId", a.props as "accountProps", l.user_id as "userId", l.account_id is not null and l.account_id is distinct from s.account_id as tied,
     ${Object.entries(FROM).map(([name, column]) => `case when l.channel is null then s.${column} else l.${column} end as ${name}`).join(", ")}, case when l.channel is null then s.entry_path else l.landing_path end as entry, s.country, s.device
   from unnest($2::text[]) with ordinality as x (id, place) join frondsight.leads l on l.site_id = $1 and l.id = x.id left join frondsight.sessions s on s.site_id = l.site_id and s.id = l.session_id left join frondsight.accounts a on a.site_id = l.site_id and a.id = l.account_id
   order by x.place`, [siteId, ids]);
/** Everything one account asked for, the first one first. */
export const accountLeads = async (siteId: string, accountId: string) => leadRows(siteId, (await ask<{ id: string }>(siteId, "select id from frondsight.leads where site_id = $1 and account_id = $2 order by at, id limit 100", [siteId, accountId])).map(row => row.id));
