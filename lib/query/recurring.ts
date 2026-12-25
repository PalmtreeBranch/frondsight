import type { Site } from "../core/sites.ts";
import type { Status } from "../ingest/subscriptions.ts";
import { Params } from "../core/db.ts";
import { ask } from "./ask.ts";
import type { Model } from "./attribution-math.ts";
import { epoch, follow, isMoneyBy, NONE, pathOf, share, wonBefore, type MoneyBy } from "./attribution.ts";
import { linkedSql, type Filters } from "./filters.ts";
import { before, isoDate, slotsOf, type Range } from "./range.ts";
import { addTo, figuresOf, movesOf, nothing, pointsOf, splitLines, stretches, total, withoutShort, type Figures, type Kind, type Line, type Point, type SameDay } from "./recurring-math.ts";

/**
 * Recurring revenue: what every customer pays a month, how that changed, and where those customers came from.
 *
 * Everything is worked out from what each subscription was worth and since when, so the numbers of a past period stay what they
 * were. A subscription that is not tied to an account counts as well. Whoever pays it is then the customer in Stripe, or the
 * subscription itself.
 */
export type RecurringBy = "plan" | `sub:${string}` | MoneyBy;
export const isRecurringBy = (value: unknown): value is RecurringBy => value === "plan" || (typeof value === "string" && /^sub:./.test(value)) || isMoneyBy(value);

const MAX_SUBSCRIPTIONS = 100_000, DAY = 86_400_000;
/** So many days is what the page suggests, when many subscriptions end soon after they began. */
export const SHORT = 14;

interface Sub { id: string; account: string | null; customer: string | null; plan: string | null; status: Status; monthly: number; started: number; trial: number | null; ends: number | null; ended: number | null; props: Record<string, unknown> }

/** Whether two moments fall on the same day where the site is. Working out a date is slow, so that is done once per quarter of an hour. */
function sameDayIn(timeZone: string): SameDay {
  const days = new Map<number, string>(), dayOf = (at: number) => { const quarter = Math.floor(at / 900_000); return days.get(quarter) ?? days.set(quarter, isoDate(new Date(quarter * 900_000), timeZone)).get(quarter)!; };
  return (a, b) => a === b || (Math.abs(a - b) < 25 * 3_600_000 && dayOf(a) === dayOf(b));
}

/** The subscriptions that count, `s`, each with its account `a` if it has one. The filters ask for the visit that brought the account. */
const counted = (params: Params, site: Site, filters: Filters, currency: "=" | "<>" = "=") => { const { beside, tests } = linkedSql(params, site.id, filters, "s"); return `left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id${beside} where ${[`s.site_id = ${params.add(site.id)}`, `s.currency ${currency} ${params.add(site.currency)}`, "not coalesce(a.excluded, false)", ...tests].join(" and ")}`; };

async function load(site: Site, filters: Filters) {
  const params = new Params(), tied = counted(params, site, filters), { values } = params;
  const [found, changes] = await Promise.all([
    ask<Sub>(site.id, `select s.id, s.account_id as account, s.customer_id as customer, s.plan, s.status, s.monthly::float8 as monthly, ${epoch("s.started_at")} as started, ${epoch("s.trial_ends_at")} as trial, ${epoch("s.ends_at")} as ends, ${epoch("s.ended_at")} as ended, s.props
      from frondsight.subscriptions s ${tied} order by s.status in ('active', 'late') desc, s.started_at desc, s.id limit ${MAX_SUBSCRIPTIONS + 1}`, values),
    ask<{ id: string; at: number; monthly: number; plan: string | null }>(site.id, `select c.subscription_id as id, ${epoch("c.at")} as at, c.monthly::float8 as monthly, c.plan
      from frondsight.subscription_changes c join frondsight.subscriptions s on s.site_id = c.site_id and s.id = c.subscription_id ${tied} and c.monthly is not null and c.how <> 'planned' and c.at <= now() order by c.subscription_id, c.at`, values),
  ]);
  const subs = new Map(found.slice(0, MAX_SUBSCRIPTIONS).map(sub => [sub.id, sub])), lines = new Map<string, Line>();
  for (const { id, ...worth } of changes) {
    const sub = subs.get(id);
    if (!sub) continue;
    const line = lines.get(id) ?? lines.set(id, { id, payer: sub.account !== null ? `a:${sub.account}` : sub.customer ? `c:${sub.customer}` : `s:${id}`, worth: [] }).get(id)!;
    line.worth.push(worth);
  }
  const sameDay = sameDayIn(site.timezone), all = [...lines.values()], { lines: kept, short } = withoutShort(all, site.short_days, sameDay);
  return { subs, lines: kept, moves: movesOf(kept, sameDay), short, sameDay, truncated: found.length > MAX_SUBSCRIPTIONS };
}
type Loaded = Awaited<ReturnType<typeof load>>;

export interface RecurringTotals { totals: Figures; previous: Figures }
const both = ({ moves }: Pick<Loaded, "moves">, range: Range): RecurringTotals => ({ totals: total(moves.values(), range.from.getTime(), range.to.getTime()), previous: total(moves.values(), range.previousFrom.getTime(), range.previousTo.getTime()) });
export const recurringTotals = async (site: Site, range: Range, filters: Filters = {}): Promise<RecurringTotals> => both(await load(site, filters), range);

export interface RecurringMove { at: Date; accountId: string | null; customer: string | null; kind: Kind; before: number; after: number; from: string | null; to: string | null; props: Record<string, unknown> | null }
export interface Coming { at: Date | null; what: "trial" | "ends" | "late"; accountId: string | null; customer: string | null; plan: string | null; monthly: number; props: Record<string, unknown> | null }
interface Sum { subscriptions: number; monthly: number }
export interface RecurringReport extends RecurringTotals {
  by: RecurringBy; model: Model;
  /** With as many of the period before, each beside the one it stands for. */
  points: Point[]; previousPoints: Point[];
  rows: { value: string; figures: Figures }[];
  /** Trials that were over in the period, and how many of them went on to pay. */
  trials: { over: number; paid: number }; previousTrials: { over: number; paid: number };
  /** What is known to come from today on, whatever the period. */
  coming: { trial: Sum; ends: Sum; late: Sum; first: Coming[] };
  /** Newest first. */
  changes: RecurringMove[]; changed: number;
  left: {
    /** Ended so soon in this period that the site does not count them. */
    short: number;
    /** So many of all that ended did so within two weeks, while nothing is left out yet. */
    soon: { short: number; ended: number } | null;
    /** Paid by somebody who is not tied to an account. */
    unlinked: { payers: number; monthly: number };
    free: number; currencies: { currency: string; subscriptions: number; monthly: number }[];
  };
  truncated: boolean;
}

export async function recurringReport(site: Site, range: Range, options: { by?: RecurringBy; model?: Model; limit?: number; filters?: Filters } = {}): Promise<RecurringReport> {
  const { by = "plan", model = "first", limit = 25, filters = {} } = options, from = range.from.getTime(), to = range.to.getTime(), now = Date.now(), other = new Params(), foreign = counted(other, site, filters, "<>");
  const [data, currencies] = await Promise.all([load(site, filters), ask<RecurringReport["left"]["currencies"][number]>(site.id,
    `select s.currency, count(*) as subscriptions, sum(s.monthly)::float8 as monthly from frondsight.subscriptions s ${foreign} and s.status in ('active', 'late') and s.monthly > 0 group by 1 order by 1`, other.values)]);
  const { subs, lines, moves, short, sameDay } = data, { rows, truncated } = await split(site, data, range, by, model);

  const paidFrom = new Map(lines.map(line => [line.id, line.worth.find(worth => worth.monthly > 0)?.at])), mistaken = new Set(lines.filter(line => !line.worth.length).map(line => line.id));
  const trialsIn = (start: number, end: number) => {
    let over = 0, paid = 0;
    for (const sub of subs.values()) {
      if (sub.trial === null || sub.trial <= sub.started || mistaken.has(sub.id)) continue;
      const began = paidFrom.get(sub.id);
      // It cost something from its first day on, so what ended there was free time for somebody who paid before.
      if (began !== undefined && began < sub.started + DAY && began < sub.trial - DAY) continue;
      // Whoever still says "trial" a day after its last day will not pay by itself any more. Until then a first payment can be on its way.
      const at = began ?? sub.ended ?? ((sub.status === "trial" || sub.status === "active") && sub.trial > now - DAY ? null : sub.trial);
      if (at !== null && at >= start && at < end) { over++; if (began !== undefined) paid++; }
    }
    return { over, paid };
  };

  const coming: Omit<Coming, "props">[] = [], sums = { trial: { subscriptions: 0, monthly: 0 }, ends: { subscriptions: 0, monthly: 0 }, late: { subscriptions: 0, monthly: 0 } };
  let free = 0;
  for (const sub of subs.values()) {
    const running = sub.status === "active" || sub.status === "late", what = sub.status === "trial" && sub.ends === null && (sub.trial === null || sub.trial > now) ? "trial" : running && sub.ends !== null && sub.ends > now ? "ends" : sub.status === "late" ? "late" : null;
    if (running && !sub.monthly) free++;
    if (!what || !sub.monthly) continue;
    const at = what === "trial" ? sub.trial : what === "ends" ? sub.ends : null;
    // What nobody has paid for since its trial counts as nothing until now, so nothing of it can be lost.
    sums[what].subscriptions++; if (what === "trial" || paidFrom.get(sub.id) !== undefined) sums[what].monthly += sub.monthly;
    coming.push({ at: at === null ? null : new Date(at), what, accountId: sub.account, customer: sub.customer, plan: sub.plan, monthly: sub.monthly });
  }
  const first = coming.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0) || b.monthly - a.monthly).slice(0, 12);

  const changed = [...moves.values()].flat().filter(move => move.at >= from && move.at < to).sort((a, b) => b.at - a.at || (a.payer < b.payer ? -1 : 1)), latest = changed.slice(0, limit);
  const wanted = [...new Set([...first.map(item => item.accountId), ...latest.map(move => (move.payer.startsWith("a:") ? move.payer.slice(2) : null))])].filter(id => id !== null);
  const props = new Map((wanted.length ? await ask<{ id: string; props: Record<string, unknown> }>(site.id, "select id, props from frondsight.accounts where site_id = $1 and id = any($2)", [site.id, wanted]) : []).map(row => [row.id, row.props]));

  const over = site.short_days ? [] : [...moves.values()].flatMap(stretches), soon = over.filter(([start, end]) => end - start < SHORT * DAY).length;
  const unlinked = { payers: 0, monthly: 0 };
  for (const [payer, own] of moves) if (!payer.startsWith("a:")) { const { payers, closing } = figuresOf(own, from, to); unlinked.payers += payers; unlinked.monthly += closing; }
  return {
    ...both(data, range), by, model, rows, truncated: truncated || data.truncated, points: pointsOf(moves.values(), slotsOf(range, site.timezone), from, to), previousPoints: range.versus === "none" ? [] : pointsOf(moves.values(), slotsOf(before(range), site.timezone), range.previousFrom.getTime(), range.previousTo.getTime()),
    trials: trialsIn(from, to), previousTrials: trialsIn(range.previousFrom.getTime(), range.previousTo.getTime()),
    coming: { ...sums, first: first.map(item => ({ ...item, props: item.accountId === null ? null : props.get(item.accountId) ?? null })) },
    changed: changed.length,
    changes: latest.map(({ at, payer, kind, before, after, from: was, to: is, line }) => { const accountId = payer.startsWith("a:") ? payer.slice(2) : null; return { at: new Date(at), accountId, customer: subs.get(line)?.customer ?? null, kind, before, after, from: was, to: is, props: accountId === null ? null : props.get(accountId) ?? null }; }),
    left: { short: short.filter(([, end]) => end >= from && end < to).length, soon: soon >= 3 && soon >= over.length / 5 ? { short: soon, ended: over.length } : null, unlinked, free, currencies },
  };
}

/** The same figures for every plan, detail, source or property. Sources share a customer between the visits that won them, as they do on the other pages. */
async function split(site: Site, { subs, lines, moves, sameDay }: Loaded, range: Range, by: RecurringBy, model: Model): Promise<{ rows: RecurringReport["rows"]; truncated: boolean }> {
  const from = range.from.getTime(), to = range.to.getTime(), rows = new Map<string, Figures>();
  let truncated = false;
  if (by === "plan" || by.startsWith("sub:")) {
    const key = by.slice(4), valueOf = by === "plan" ? (_: Line, plan: string | null) => plan ?? NONE : (line: Line) => { const { props } = subs.get(line.id)!; return String((Object.hasOwn(props, key) ? props[key] : null) ?? NONE); };
    for (const [value, figures] of splitLines(lines, moves, valueOf, from, to, sameDay)) rows.set(value, figures);
  } else {
    const won = await wonBefore(site, range.to), own = new Map<string, Figures>(), until = new Map<string, number>();
    for (const [payer, list] of moves) {
      const figures = figuresOf(list, from, to);
      if (!some(figures)) continue;
      own.set(payer, figures);
      if (payer.startsWith("a:")) until.set(payer, won.get(payer) ?? list[0].since);
    }
    const followed = await follow(site, until, by as MoneyBy);
    truncated = followed.truncated;
    for (const [payer, figures] of own) {
      const person = followed.people.get(payer);
      share(person, person ? pathOf(person, until.get(payer)!) : [], model, false, (value, part) => addTo(rows.get(value) ?? rows.set(value, nothing()).get(value)!, figures, part));
    }
  }
  return { truncated, rows: [...rows].filter(([, figures]) => some(figures)).map(([value, figures]) => ({ value, figures })).sort((a, b) => b.figures.closing - a.figures.closing || b.figures.opening - a.figures.opening || (a.value < b.value ? -1 : 1)) };
}
const some = (figures: Figures) => !!(figures.opening || figures.closing || Object.values(figures.moves).some(move => move.payers));

export const hasSubscriptions = async (siteId: string): Promise<boolean> => (await ask(siteId, "select 1 from frondsight.subscriptions where site_id = $1 limit 1", [siteId])).length > 0;
/** What subscriptions come with besides their plan, such as how often they are billed. */
export const subscriptionKeys = async (siteId: string): Promise<string[]> => (await ask<{ key: string }>(siteId, "select key from (select props from frondsight.subscriptions where site_id = $1 order by started_at desc limit 5000) s, jsonb_object_keys(s.props) as key group by key order by count(*) desc, key limit 30", [siteId])).map(row => row.key);

export interface OwnSubscription { id: string; customer: string | null; plan: string | null; status: Status; currency: string; monthly: number; started: Date; trialEnds: Date | null; canceled: Date | null; ends: Date | null; ended: Date | null; props: Record<string, unknown> }
/** Every subscription of one account, the ones that run first. */
export const accountSubscriptions = (siteId: string, accountId: string) => ask<OwnSubscription>(siteId, `
  select s.id, s.customer_id as customer, s.plan, s.status, s.currency, s.monthly::float8 as monthly, s.started_at as started, s.trial_ends_at as "trialEnds", s.canceled_at as canceled, s.ends_at as ends, s.ended_at as ended, s.props
  from frondsight.subscriptions s where s.site_id = $1 and s.account_id = $2 order by s.status = 'ended', s.started_at desc limit 50`, [siteId, accountId]);
