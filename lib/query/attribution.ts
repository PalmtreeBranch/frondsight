import { Params, sql } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { collapse, credit, median, MODELS, type Model } from "./attribution-math.ts";
import { notExcluded, sessionWhere } from "./filters.ts";
import { isoDate, type Range } from "./range.ts";

/**
 * Where signups and money came from.
 *
 * Every account has a path: the visits that were linked to it, oldest first. A payment is shared out over the visits up to
 * the account's first payment, and later payments follow the same shares, because the same visits won that customer. Direct
 * visits after signup are people using the product and are left out. What your own signup recorded counts as more certain
 * than a visit, so it takes the place of the visit it belongs to.
 */
export const SOURCE_BY = {
  channel: { label: "Channel", column: "channel", stored: "channel" },
  referrer: { label: "Referring site", column: "referrer_host", stored: "referrer_host" },
  utm_source: { label: "Campaign source", column: "utm_source", stored: "utm_source" },
  utm_medium: { label: "Campaign medium", column: "utm_medium", stored: "utm_medium" },
  utm_campaign: { label: "Campaign", column: "utm_campaign", stored: "utm_campaign" },
  utm_content: { label: "Ad or link", column: "utm_content", stored: "utm_content" },
  utm_term: { label: "Search term", column: "utm_term", stored: "utm_term" },
  entry: { label: "First page", column: "entry_path", stored: "landing_path" },
  country: { label: "Country", column: "country", stored: null },
  device: { label: "Device", column: "device", stored: null },
} as const;
export type SourceBy = keyof typeof SOURCE_BY;
export const isSourceBy = (value: unknown): value is SourceBy => typeof value === "string" && Object.hasOwn(SOURCE_BY, value);

/** The visit carried no such value, for example no campaign. */
export const NONE = "(none)";
/** No visit is known at all. */
export const UNKNOWN = "(unknown)";

const DAY = 86_400_000, MAX_PEOPLE = 50_000, MAX_STEPS = 100;

interface Step { at: number; channel: string; value: string; direct: boolean }
interface Person { who: string; born: number | null; firstPaid: number | null; steps: Step[]; recorded: Step | null; stored: Step | null }
interface Payment { who: string | null; slot: string; revenue: number; fresh: number; refunds: number; first_paid: number | null }

interface Loaded { people: Map<string, Person>; payments: Payment[]; signups: string[]; goals: Map<string, number>; truncated: boolean }

const epoch = (column: string) => `(extract(epoch from ${column}) * 1000)::float8`;

async function load(site: Site, range: Range, by: SourceBy, goal: string | null, need: { signups: boolean }): Promise<Loaded> {
  const [payments, created, goals] = await Promise.all([
    sql<Payment>(
      `with money as (
         select coalesce('a:' || e.account_id, 'u:' || e.user_id) as who, e.ts, e.revenue::float8 as revenue from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
         where e.site_id = $1 and e.revenue is not null and e.currency = $4 and e.ts < $3 and not coalesce(a.excluded, false)),
       firsts as (select who, min(ts) as at from money where revenue > 0 and who is not null group by who)
       select m.who, to_char(date_trunc('${range.bucket}', m.ts at time zone $5), 'YYYY-MM-DD"T"HH24:MI') as slot, sum(m.revenue) as revenue, coalesce(sum(m.revenue) filter (where m.ts = f.at and m.revenue > 0), 0) as fresh,
         coalesce(sum(m.revenue) filter (where m.revenue < 0), 0) as refunds, ${epoch("min(f.at)")} as first_paid
       from money m left join firsts f using (who) where m.ts >= $2 group by 1, 2`, [site.id, range.from, range.to, site.currency, site.timezone]),
    need.signups ? sql<{ id: string; at: number }>(
      `select id, ${epoch("created_at")} as at from frondsight.accounts where site_id = $1 and not excluded and created_at >= $2 and created_at < $3 order by created_at desc limit ${MAX_PEOPLE + 1}`, [site.id, range.from, range.to]) : [],
    goal ? sql<{ who: string; at: number }>(
      `select who, ${epoch("min(ts)")} as at from (select coalesce('a:' || e.account_id, 'u:' || e.user_id, 'v:' || e.visitor_id) as who, e.ts from frondsight.events e
         where e.site_id = $1 and e.name = $4 and e.ts >= $2 and e.ts < $3 and ${notExcluded("e")}) x where who is not null group by who order by 2 desc limit ${MAX_PEOPLE + 1}`, [site.id, range.from, range.to, goal]) : [],
  ]);

  const until = new Map<string, number>(), firstPaid = new Map<string, number>();
  const reach = (who: string, at: number) => until.set(who, Math.max(until.get(who) ?? 0, at));
  for (const row of payments) if (row.who && row.first_paid !== null) { firstPaid.set(row.who, row.first_paid); reach(row.who, row.first_paid); }
  for (const row of created) reach(`a:${row.id}`, row.at);
  for (const row of goals) reach(row.who, row.at);
  const truncated = until.size > MAX_PEOPLE, wanted = [...until].slice(0, MAX_PEOPLE), people = new Map<string, Person>();
  for (const [who] of wanted) people.set(who, { who, born: null, firstPaid: firstPaid.get(who) ?? null, steps: [], recorded: null, stored: null });

  const field = SOURCE_BY[by], ids = (kind: string) => wanted.filter(([who]) => who.startsWith(kind));
  const accounts = ids("a:");
  if (accounts.length) {
    const rows = await sql(`select id, ${epoch("created_at")} as born, ${epoch("coalesce(created_at, first_seen_at)")} as known, channel, ${field.stored ? field.stored : "null::text"} as value, attributed_by from frondsight.accounts where site_id = $1 and id = any($2)`, [site.id, accounts.map(([who]) => who.slice(2))]);
    for (const row of rows) {
      const person = people.get(`a:${row.id}`)!;
      person.born = row.born;
      if (!row.channel) continue;
      const step: Step = { at: row.known ?? 0, channel: row.channel, value: row.value ?? NONE, direct: row.channel === "Direct" };
      if (row.attributed_by === "visit" || row.born === null) person.stored = step; else person.recorded = step;
    }
  }
  await Promise.all(([["a:", "account_id"], ["u:", "user_id"], ["v:", "visitor_id"]] as const).map(async ([kind, column]) => {
    const list = ids(kind);
    if (!list.length) return;
    const rows = await sql<{ who: string; at: number; channel: string; value: string | null }>(
      `select who, ${epoch("started_at")} as at, channel, value from (
         select '${kind}' || p.id as who, s.started_at, s.channel, s.${field.column} as value, row_number() over (partition by p.id order by s.started_at, s.id) as i, row_number() over (partition by p.id order by s.started_at desc, s.id desc) as j
         from unnest($2::text[], $3::timestamptz[], $4::timestamptz[]) as p (id, until, born)
         join frondsight.sessions s on s.site_id = $1 and s.${column} = p.id and s.started_at <= p.until and (s.channel <> 'Direct' or p.born is null or s.started_at <= p.born)) x
       where i = 1 or j < ${MAX_STEPS} order by started_at`,
      [site.id, list.map(([who]) => who.slice(2)), list.map(([, at]) => new Date(at)), list.map(([who]) => { const born = people.get(who)!.born; return born === null ? null : new Date(born); })]);
    for (const row of rows) people.get(row.who)!.steps.push({ at: row.at, channel: row.channel, value: row.value ?? NONE, direct: row.channel === "Direct" });
  }));
  return { people, payments, signups: created.map(row => `a:${row.id}`).filter(who => people.has(who)), goals: new Map(goals.map(row => [row.who, row.at])), truncated };
}

/** The visits that count for something that happened at `end`. */
function pathOf(person: Person, end: number): Step[] {
  const steps = person.steps.filter(step => step.at <= end);
  if (person.recorded && person.born !== null && person.born <= end + DAY) {
    // The signup form noted where this account came from. That replaces the visit it was made in, or stands in for it.
    const born = person.born;
    let near = -1;
    steps.forEach((step, i) => { if (Math.abs(step.at - born) <= DAY && (near < 0 || Math.abs(step.at - born) <= Math.abs(steps[near].at - born))) near = i; });
    if (near >= 0) steps[near] = { ...person.recorded, at: steps[near].at, value: person.recorded.value === NONE && steps[near].channel === person.recorded.channel ? steps[near].value : person.recorded.value };
    else { steps.push({ ...person.recorded, at: Math.min(born, end) }); steps.sort((a, b) => a.at - b.at); }
  }
  return steps.length ? steps : person.stored ? [person.stored] : [];
}

/** Shares one thing out over the values of its path. */
function share(path: Step[], model: Model, add: (value: string, share: number) => void) {
  if (!path.length) return add(UNKNOWN, 1);
  credit(path, model).forEach((weight, i) => { if (weight) add(path[i].value, weight); });
}

export interface SpendRow { id: string; first_day: string; last_day: string; channel: string; utm_source: string | null; utm_campaign: string | null; amount: number }

/** What was spent in the range, per value. A row that covers more days than the range counts for its part of them. */
export async function spendIn(site: Site, range: Range, by: SourceBy): Promise<Map<string, number> | null> {
  if (!["channel", "utm_source", "utm_campaign"].includes(by)) return null;
  const rows = await sql<{ value: string | null; amount: number }>(
    `select ${by} as value, sum(amount * (least(last_day, $3::date) - greatest(first_day, $2::date) + 1) / (last_day - first_day + 1))::float8 as amount
     from frondsight.spend where site_id = $1 and first_day <= $3::date and last_day >= $2::date group by 1`, [site.id, isoDate(range.from, site.timezone), isoDate(new Date(range.to.getTime() - 1000), site.timezone)]);
  return rows.length ? new Map(rows.map(row => [row.value ?? NONE, row.amount])) : null;
}

export interface SourceRow {
  value: string; visitors: number; signups: number; goals: number;
  /** Accounts that paid for the first time in the period. Can be a fraction, when several visits share the credit. */
  customers: number; revenue: number; cost: number | null;
}
export interface SourceReport { by: SourceBy; model: Model; goal: string | null; rows: SourceRow[]; totals: Omit<SourceRow, "value">; untagged: number; truncated: boolean }

export async function sourceReport(site: Site, range: Range, options: { by?: SourceBy; model?: Model; goal?: string | null } = {}): Promise<SourceReport> {
  const { by = "channel", model = "first", goal = null } = options, params = new Params();
  const where = sessionWhere(params, site.id, range.from, range.to, {});
  const [loaded, visits, cost] = await Promise.all([
    load(site, range, by, goal, { signups: true }),
    sql<{ value: string; visitors: number; total: number; direct: number }>(
      `with base as (select s.visitor_id, s.channel, s.${SOURCE_BY[by].column} as value from frondsight.sessions s where ${where})
       select coalesce(value, '${NONE}') as value, count(distinct visitor_id) as visitors, (select count(distinct visitor_id) from base) as total, (select count(distinct visitor_id) from base where channel = 'Direct') as direct from base group by 1`, params.values),
    spendIn(site, range, by),
  ]);
  const rows = new Map<string, SourceRow>();
  const row = (value: string) => rows.get(value) ?? rows.set(value, { value, visitors: 0, signups: 0, goals: 0, customers: 0, revenue: 0, cost: cost ? 0 : null }).get(value)!;
  for (const visit of visits) row(visit.value).visitors = visit.visitors;
  for (const [value, amount] of cost ?? []) row(value).cost = amount;
  const { people, payments, signups, goals, truncated } = loaded, totals = { visitors: visits[0]?.total ?? 0, signups: signups.length, goals: goals.size, customers: 0, revenue: 0, cost: cost ? [...cost.values()].reduce((sum, amount) => sum + amount, 0) : null };
  for (const who of signups) { const person = people.get(who)!; share(pathOf(person, person.born!), model, (value, part) => { row(value).signups += part; }); }
  for (const [who, at] of goals) { const person = people.get(who); if (person) share(pathOf(person, at), model, (value, part) => { row(value).goals += part; }); }
  const paidIn = new Set<string>();
  for (const payment of payments) {
    const person = payment.who ? people.get(payment.who) : undefined, path = person && person.firstPaid !== null ? pathOf(person, person.firstPaid) : [];
    share(path, model, (value, part) => { row(value).revenue += payment.revenue * part; });
    totals.revenue += payment.revenue;
    if (person && person.firstPaid !== null && person.firstPaid >= range.from.getTime() && !paidIn.has(person.who)) { paidIn.add(person.who); totals.customers++; share(path, model, (value, part) => { row(value).customers += part; }); }
  }
  const last = (value: string) => (value === UNKNOWN ? 2 : value === NONE ? 1 : 0);
  return {
    by, model, goal, totals, truncated, untagged: visits[0]?.direct ?? 0,
    rows: [...rows.values()].sort((a, b) => last(a.value) - last(b.value) || b.revenue - a.revenue || b.customers - a.customers || b.signups - a.signups || b.visitors - a.visitors || (a.value < b.value ? -1 : 1)),
  };
}

export interface MoneyReport {
  by: SourceBy; model: Model;
  totals: { revenue: number; fresh: number; repeat: number; refunds: number; unknown: number; payers: number; customers: number };
  /** Revenue per value under every model, so it shows how much the answer depends on the choice. */
  rows: { value: string; revenue: number; customers: number; cost: number | null; models: Record<Model, number> }[];
  series: { at: string; parts: Record<string, number> }[];
  paths: { steps: string[]; customers: number; revenue: number; days: number | null }[];
  timing: { days: number | null; visits: number | null; byVisits: { label: string; customers: number }[]; byDays: { label: string; customers: number }[] };
  truncated: boolean;
}

const VISITS: [string, number][] = [["1 visit", 1], ["2 visits", 2], ["3 visits", 3], ["4 to 6 visits", 6], ["7 or more", Infinity]];
const DAYS: [string, number][] = [["The same day", 1], ["Within a week", 7], ["Within a month", 30], ["Within three months", 90], ["Longer", Infinity]];
const spread = (bands: [string, number][], values: number[], open: boolean) => bands.map(([label, most], i) => ({ label, customers: values.filter(value => (open ? value < most : value <= most) && (i === 0 || (open ? value >= bands[i - 1][1] : value > bands[i - 1][1]))).length }));

export async function moneyReport(site: Site, range: Range, options: { by?: SourceBy; model?: Model } = {}): Promise<MoneyReport> {
  const { by = "channel", model = "first" } = options;
  const [{ people, payments, truncated }, cost] = await Promise.all([load(site, range, by, null, { signups: false }), spendIn(site, range, by)]);
  const names = Object.keys(MODELS) as Model[], rows = new Map<string, MoneyReport["rows"][number]>(), slots = new Map<string, Record<string, number>>(), byPath = new Map<string, { steps: string[]; customers: number; revenue: number; days: number[] }>();
  const row = (value: string) => rows.get(value) ?? rows.set(value, { value, revenue: 0, customers: 0, cost: cost ? 0 : null, models: Object.fromEntries(names.map(name => [name, 0])) as Record<Model, number> }).get(value)!;
  for (const [value, amount] of cost ?? []) row(value).cost = amount;
  const totals = { revenue: 0, fresh: 0, repeat: 0, refunds: 0, unknown: 0, payers: 0, customers: 0 }, seen = new Set<string>(), took: number[] = [], needed: number[] = [];

  for (const payment of payments) {
    const person = payment.who ? people.get(payment.who) : undefined, path = person && person.firstPaid !== null ? pathOf(person, person.firstPaid) : [];
    totals.revenue += payment.revenue; totals.fresh += payment.fresh; totals.refunds += payment.refunds;
    if (!path.length) totals.unknown += payment.revenue;
    const slot = slots.get(payment.slot) ?? slots.set(payment.slot, {}).get(payment.slot)!;
    for (const name of names) share(path, name, (value, part) => {
      row(value).models[name] += payment.revenue * part;
      if (name === model) { row(value).revenue += payment.revenue * part; slot[value] = (slot[value] ?? 0) + payment.revenue * part; }
    });
    const key = collapse(path.map(step => step.channel)).join(" > ");
    const isNew = !!person && person.firstPaid !== null && person.firstPaid >= range.from.getTime() && !seen.has(person.who);
    if (person && !seen.has(person.who)) { seen.add(person.who); if (person.firstPaid !== null) totals.payers++; }
    if (isNew) {
      totals.customers++;
      share(path, model, (value, part) => { row(value).customers += part; });
      if (path.length) { took.push((person!.firstPaid! - path[0].at) / DAY); needed.push(path.length); }
    }
    if (path.length) {
      const entry = byPath.get(key) ?? byPath.set(key, { steps: collapse(path.map(step => step.channel)), customers: 0, revenue: 0, days: [] }).get(key)!;
      entry.revenue += payment.revenue;
      if (isNew) { entry.customers++; entry.days.push((person!.firstPaid! - path[0].at) / DAY); }
    }
  }
  totals.repeat = totals.revenue - totals.fresh - totals.refunds;
  return {
    by, model, totals, truncated,
    rows: [...rows.values()].sort((a, b) => b.revenue - a.revenue || (b.cost ?? 0) - (a.cost ?? 0) || (a.value < b.value ? -1 : 1)),
    series: [...slots].map(([at, parts]) => ({ at, parts })).sort((a, b) => (a.at < b.at ? -1 : 1)),
    paths: [...byPath.values()].sort((a, b) => b.customers - a.customers || b.revenue - a.revenue).slice(0, 12).map(({ days, ...rest }) => ({ ...rest, days: median(days) })),
    timing: { days: median(took), visits: median(needed), byVisits: spread(VISITS, needed, false), byDays: spread(DAYS, took, true) },
  };
}

export interface PathStep { at: Date; channel: string; source: string | null; campaign: string | null; referrer: string | null; page: string | null; recorded: boolean; shares: Record<Model, number> }

/** The way one account took to its first payment, or to today when it has not paid. */
export async function accountPath(site: Site, accountId: string): Promise<{ steps: PathStep[]; more: number; born: Date | null; firstPaid: Date | null }> {
  const [account] = await sql(
    `select a.created_at, a.channel, a.referrer_host, a.utm_source, a.utm_campaign, a.landing_path, a.attributed_by,
       (select min(ts) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and e.revenue > 0) as first_paid
     from frondsight.accounts a where a.site_id = $1 and a.id = $2`, [site.id, accountId]);
  if (!account) return { steps: [], more: 0, born: null, firstPaid: null };
  const visits = await sql(
    `select started_at as at, channel, utm_source as source, utm_campaign as campaign, referrer_host as referrer, entry_path as page, count(*) over () as total from frondsight.sessions
     where site_id = $1 and account_id = $2 and started_at <= coalesce($3, now()) and (channel <> 'Direct' or $4::timestamptz is null or started_at <= $4) order by started_at limit ${MAX_STEPS}`, [site.id, accountId, account.first_paid, account.created_at]);
  const born = account.created_at as Date | null, own = { channel: account.channel, source: account.utm_source, campaign: account.utm_campaign, referrer: account.referrer_host, page: account.landing_path };
  let steps = visits.map(({ total, ...visit }) => ({ ...visit, recorded: false })) as Omit<PathStep, "shares">[];
  if (account.channel && account.attributed_by !== "visit" && born) {
    const near = steps.reduce((best, step, i) => { const gap = Math.abs(step.at.getTime() - born.getTime()); return gap <= DAY && (best < 0 || gap <= Math.abs(steps[best].at.getTime() - born.getTime())) ? i : best; }, -1);
    if (near >= 0) steps[near] = { ...steps[near], ...own, page: own.page ?? steps[near].page, recorded: true };
    else steps = [...steps, { ...own, at: born, recorded: true }].sort((a, b) => a.at.getTime() - b.at.getTime());
  } else if (!steps.length && account.channel) steps = [{ ...own, at: born ?? new Date(0), recorded: true }];
  const shares = Object.fromEntries((Object.keys(MODELS) as Model[]).map(model => [model, credit(steps.map(step => ({ at: step.at.getTime(), direct: step.channel === "Direct" })), model)]));
  return { steps: steps.map((step, i) => ({ ...step, shares: Object.fromEntries(Object.entries(shares).map(([model, list]) => [model, list[i]])) as Record<Model, number> })), more: Math.max(0, (visits[0]?.total ?? 0) - visits.length), born, firstPaid: account.first_paid };
}
