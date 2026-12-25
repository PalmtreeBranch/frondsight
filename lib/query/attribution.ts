import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { ask } from "./ask.ts";
import { collapse, credit, median, MODELS, TELLS, UNKNOWN, type Model } from "./attribution-math.ts";
import { asksVisit, columnOf, fieldOf, isDimension, isPeople, NONE, notExcluded, passes, peopleTests, rowPasses, sessionWhere, testsOf, visitTests, wantsVisit, type Dimension, type Filters, type FilterTest, type Kind } from "./filters.ts";
import { kindSql, LISTED, moneyOf, newSql, REVENUE_PARTS, type Listed, type PaidFor } from "./money.ts";
import { asNumber, eventPersonSql, personSql, visitorsOf, visitorsPer } from "./people.ts";
import { byTheClock, isoDate, localMidnight, slotAt, slotsOf, slotSql, startsOf, type Range } from "./range.ts";
import { WHOLE, wholeSql, writeLink } from "./whole-link.ts";
import { Wrong } from "../reports/wrong.ts";

/**
 * Where signups and money came from.
 *
 * Every account has a path: the visits that were linked to it, oldest first, and between them its leads that say themselves
 * where they came from, such as a phone call. A payment is shared out over the path up to the day the account became a
 * customer, and later payments follow the same shares, because the same visits won that customer. An account becomes a
 * customer with its first payment, or with a subscription that costs something when that began earlier. Direct visits after
 * signup are people using the product and are left out. What your own signup recorded counts as more certain than a visit, so
 * it takes the place of the visit it belongs to.
 */
/** The saved campaign link whose tags a visit carries. When several fit, the most exact one, and then the one to the page the visit began on. */
const link = (alias: string, page: string) => `(select link.id::text from frondsight.links link where link.site_id = ${alias}.site_id and link.utm_source = ${alias}.utm_source
  and ${["utm_medium", "utm_campaign", "utm_content", "utm_term"].map(tag => `(link.${tag} is null or link.${tag} = ${alias}.${tag})`).join(" and ")}
  order by num_nonnulls(link.utm_medium, link.utm_campaign, link.utm_content, link.utm_term) desc, coalesce(nullif(rtrim(substring(link.url from '^[a-z]+://[^/?#]+([^?#]*)'), '/'), ''), '/') = ${alias}.${page} desc nulls last, link.created_at limit 1)`;

/** What the visits on a path can be asked: anything they are filtered by, the saved link they came over, and that link as it was. */
export type StepBy = Dimension | "link" | "whole_link";
const visitSql = (params: Params, by: StepBy, alias: string) => (by === "link" ? link(alias, "entry_path") : by === "whole_link" ? wholeSql(params, alias) : columnOf(params, by, alias));
/** A whole link is asked part by part, because a signup may know some of them and its visit the others. */
const partsOf = (by: StepBy): readonly Exclude<StepBy, "whole_link">[] => (by === "whole_link" ? WHOLE : [by]);
/** What a step says to each way it was asked to be split by. */
export function answers(by: readonly StepBy[], values: Step["values"]): (string | null)[] {
  let at = 0;
  return by.map(one => { const own = values.slice(at, (at += partsOf(one).length)); return one === "whole_link" ? writeLink(own) : own[0]; });
}

/** The ways to split a report about sources, in the order they are offered. */
export const SOURCE_BY = {
  channel: { label: "Channel" }, service: { label: "Service" }, referrer: { label: "Referring site" }, utm_source: { label: "Campaign source" }, utm_medium: { label: "Campaign medium" }, utm_campaign: { label: "Campaign" }, utm_content: { label: "Ad or link" }, utm_term: { label: "Search term" },
  entry: { label: "First page" }, host: { label: "Host" }, country: { label: "Country" }, region: { label: "Region" }, city: { label: "City" }, device: { label: "Device" }, browser: { label: "Browser" }, os: { label: "System" }, whole_link: { label: "Whole link" }, link: { label: "Saved link" },
} as const satisfies Partial<Record<StepBy, { label: string }>>;
export type SourceBy = keyof typeof SOURCE_BY;
export const isSourceBy = (value: unknown): value is SourceBy => typeof value === "string" && Object.hasOwn(SOURCE_BY, value);
/** Money can also be split by a property of the account, such as its plan. The visits have no say in that. */
export type MoneyBy = SourceBy | `prop:${string}`;
export const isMoneyBy = (value: unknown): value is MoneyBy => isSourceBy(value) || (typeof value === "string" && /^prop:./.test(value) && value.length <= 80);

export { NONE, UNKNOWN };

const MINUTE = 60_000, DAY = 86_400_000, MAX_PEOPLE = 50_000, MAX_STEPS = 100;

/** One thing on somebody's way: a visit, a lead that says where it came from, or what their signup recorded. */
export interface Step {
  at: number; channel: string; direct: boolean;
  /** What it says to every question, in the order they were asked. Null when it cannot know, as a signup knows no country. */
  values: (string | null)[];
  /** Whether it passes every filter, one by one. Null where it cannot know. `blank` says where it could, and says nothing. */
  passed: (boolean | null)[]; blank: boolean[];
  /** Whether it passes them all. A step outside keeps its share, so narrowing a report never moves credit. */
  inside: boolean;
  /** The id of the visit, when this was one and the ids were asked for. */
  visit: string | null;
}
export interface Person { who: string; born: number | null; fixed: string | null; steps: Step[]; recorded: Step | null; stored: Step | null; /** The first visit of that day from the same browser and network, which nobody signed in to. */ day: Step | null }
export interface Payment { who: string | null; /** The number of the point it falls in. */ slot: number; /** When that point begins, or the part of it that one of the `cuts` made. */ from: number; revenue: number; gross: number; fresh: number; renewed: number; changed: number; other: number; refunds: number; /** How many payments these are. A refund is none. */ count: number; /** Whether they paid at all, also when that does not count, see `moneyOf`. */ paid: boolean; /** When this one became a customer. */ won: number | null; /** What does not count because renewals do not. */ aside: number }
/** What nobody is linked to and does not count without renewals. Such a payment is often the first one of somebody, so whoever reads the sums is told. A filter about the visit leaves it out in any case. */
export const asideOf = (payments: Payment[], narrowed: boolean) => (narrowed ? 0 : payments.reduce((sum, { who, aside }) => (who ? sum : sum + aside), 0));
/** Somebody who became a customer in the period. `monthly` is what their subscriptions are worth a month when it ends. */
export interface Customer { who: string; at: number; monthly: number }
/** Somebody who raised a hand. `who` is their account, else their user, else the visitor. `own` is where the lead itself says it came from. */
export interface Lead { id: string; at: number; who: string | null; own: Step | null }
/** One way to split a report, or several visits' values at once. */
type Asked = MoneyBy | readonly StepBy[];
const stepsBy = (by: Asked) => (typeof by !== "string" ? by : by.startsWith("prop:") ? [] : [by as SourceBy]).flatMap(partsOf);
interface Question { by: Asked; filters?: Filters; goal?: string | null; signups?: boolean; leads?: boolean; /** Whether the steps have to say which visit they were. */ visits?: boolean; /** The way everybody took is wanted, although nothing is split by it. */ ways?: boolean; /** Puts the payments into the 42 blocks of a week in place of the points of the chart, see `weekSql`. */ week?: boolean; /** Whether renewals count, see `moneyOf`. */ renewals?: boolean; /** Moments that part a point in two, for whoever has to tell the payments before them from those after. */ cuts?: number[] }
/** The number of a block of four hours, from Monday at midnight on, by the clocks of the place that the parameter `zone` names. */
const weekSql = (time: string, zone: string) => `((extract(isodow from ${time} at time zone ${zone}) - 1) * 6 + div(extract(hour from ${time} at time zone ${zone})::numeric, 4))::int`;
interface Loaded { people: Map<string, Person>; payments: Payment[]; customers: Customer[]; /** Accounts that signed up, and when. */ signups: Map<string, number>; goals: Map<string, number>; leads: Lead[]; truncated: boolean; /** Where the points of a chart of this period begin. */ slots: ReturnType<typeof slotsOf> }

/** Milliseconds, as JavaScript counts them. */
export const epoch = (value: string) => `(extract(epoch from ${value}) * 1000)::float8`;
const PAYER = "coalesce('a:' || e.account_id, 'u:' || e.user_id)";
/**
 * `money` is every payment up to the end of the range, with whoever made it, when they paid for the first time (`first_at`), and
 * when they became a customer (`won_at`). `won` has one row for each customer. A subscription that ended after a few days does not
 * make a customer, when the site is set to skip those. `only` is the parameter that holds whom to look at.
 *
 * `kind` is what a payment was for, and `payment` its number, which its refunds carry too: one from the customer's own server goes by
 * the key that it was sent with. `first` says whether it counts without renewals. That takes a second look at each customer, so it is
 * there only for whoever asks with `split`.
 *
 * All of it is read in one go, sorted by who it is. Joined to a list of customers, each payment was held against each of them:
 * Postgres expects a handful of payments here, however many there are.
 */
export const moneySql = (site: Site, { only, split = false }: { only?: string; split?: boolean } = {}) => `known as (
    select who, id, ts, revenue, reason, payment, case when who is not null then min(ts) filter (where revenue > 0) over (partition by who) end as first_at, case when who is not null then min(ts) filter (where revenue > 0 or revenue is null) over (partition by who) end as won_at
    from (select ${PAYER} as who, e.id, e.ts, e.revenue::float8 as revenue, e.props ->> 'reason' as reason, coalesce(e.props ->> 'payment', case when e.source = 'server' then e.dedupe_key end) as payment from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
        where e.site_id = $1 and e.revenue is not null and e.currency = $4 and e.ts < $3 and not coalesce(a.excluded, false)${only ? ` and ${PAYER} = any(${only})` : ""}
      union all select 'a:' || s.account_id, null, c.at, null, null, null from frondsight.subscriptions s join frondsight.subscription_changes c on c.site_id = s.site_id and c.subscription_id = s.id left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id
        where s.site_id = $1 and s.account_id is not null${only ? ` and 'a:' || s.account_id = any(${only})` : ""} and s.currency = $4 and c.monthly > 0 and c.how <> 'planned' and c.at < $3 and not coalesce(a.excluded, false) and not coalesce(s.status = 'ended' and s.ended_at < c.at + interval '${Math.trunc(site.short_days)} days', false)) x),
  money as (${split ? `select *, ${newSql} as first from (select *, max(ts) filter (where revenue > 0) over earlier as last_at, max(ts) filter (where kind = 'new') over earlier as new_at,
      case when payment is not null then bool_or(kind = 'new') filter (where revenue > 0) over (partition by payment) end as of_new
    from (select *, ${kindSql} as kind from known where revenue is not null) k window earlier as (partition by who order by ts)) p` : `select *, ${kindSql} as kind from known where revenue is not null`}),
  won as (select who, min(won_at) as at from known where won_at is not null group by who)`;
/** When everybody who became a customer before `to` did so. */
export async function wonBefore(site: Site, to: Date): Promise<Map<string, number>> {
  return new Map((await ask<{ who: string; at: number }>(site.id, `with ${moneySql(site)} select who, ${epoch("at")} as at from won where at >= $2`, [site.id, new Date(0), to, site.currency])).map(row => [row.who, row.at]));
}
/** Revenue and its parts, each of which can be shared out. */
const AMOUNTS = ["revenue", ...REVENUE_PARTS.map(({ key }) => key)] as const, noMoney = () => ({ revenue: 0, fresh: 0, renewed: 0, changed: 0, other: 0, refunds: 0 });
type Amount = (typeof AMOUNTS)[number];
/** Revenue in its parts, for rows that have a `kind`. */
const partsSql = REVENUE_PARTS.map(({ key, kind }) => `coalesce(sum(m.revenue) filter (where m.kind = '${kind}'), 0) as ${key}`).join(", ");
/** What the subscriptions of a customer are worth a month at the end of the range. */
const MONTHLY = `left join lateral (
         select sum((select c.monthly from frondsight.subscription_changes c where c.site_id = s.site_id and c.subscription_id = s.id and c.at < $3 and c.how <> 'planned' and c.monthly is not null order by c.at desc limit 1)) as monthly
         from frondsight.subscriptions s where s.site_id = $1 and s.account_id = substr(w.who, 3) and s.currency = $4) r on w.who like 'a:%'`;
/**
 * Whether a row of `won` was won at that moment. When the first payment is one that the customer's own server called a renewal,
 * they had paid before anything was told, so no period here has won them. A provider's word for it is no answer: Stripe calls
 * the first payment after a trial a renewal too, see `lib/stripe/reasons.ts`.
 */
const NEW = `(select bool_and(r.source = 'server' and r.props ->> 'reason' is not distinct from 'renewal') from frondsight.events r where r.site_id = $1 and r.ts = w.at and r.revenue > 0 and coalesce('a:' || r.account_id, 'u:' || r.user_id) = w.who) is not true`;

/** When somebody became a customer, everything they paid, and what their subscriptions are worth a month. */
export interface Bought { won: number; monthly: number; payments: { at: number; revenue: number }[] }
/** What became of these people until `to`. Whoever is no customer by then is not in it. */
export async function boughtBy(site: Site, who: string[], to: Date): Promise<Map<string, Bought>> {
  if (!who.length) return new Map();
  const values = [site.id, new Date(0), to, site.currency, who], money = moneySql(site, { only: "$5" });
  const [customers, payments] = await Promise.all([
    ask<{ who: string; won: number; monthly: number }>(site.id, `with ${money} select w.who, ${epoch("w.at")} as won, coalesce(r.monthly, 0)::float8 as monthly from won w ${MONTHLY} where w.at >= $2`, values),
    ask<{ who: string; at: number; revenue: number }>(site.id, `with ${money} select who, ${epoch("ts")} as at, revenue from money where ts >= $2 order by ts`, values),
  ]);
  const found = new Map<string, Bought>(customers.map(({ who: id, ...row }) => [id, { ...row, payments: [] }]));
  for (const { who: id, ...payment } of payments) found.get(id)?.payments.push(payment);
  return found;
}

/** What a step says, as columns. `value` is the expression for a question, `column` the one for a filter, and null what it cannot know. */
const list = (type: string, items: string[]) => `array[${items.join(", ")}]::${type}[]`;
/** What accounts and leads say themselves about where they came from. Of what they cannot know, only a filter that leaves something out lets them pass. */
function ownSql(params: Params, alias: string, kind: Kind, by: Asked, filters: Filters) {
  const tests = testsOf(filters).filter(({ key }) => !isPeople(key)).map(item => {
    const { key, test } = item, field = isDimension(key) ? fieldOf(params, key, alias, kind) : null, tells = TELLS.includes(key), said = isDimension(key) ? rowPasses(params, alias, { ...item, key }, kind) : passes(params, null, item);
    // Nobody knows is something else than "had none", so it passes only what leaves something out.
    const sql = `coalesce(${field === null || tells ? said : test === "not" || test === "hasnt" ? `${field} is null or ${said}` : `${field} is not null and ${said}`}, false)`;
    return { sql, passed: field === null ? "null" : tells ? sql : `case when ${field} is not null then ${sql} end`, blank: field !== null && tells ? `${field} is null` : "false" };
  });
  const values = stepsBy(by).map(item => { const field = item === "link" ? link(alias, "landing_path") : fieldOf(params, item, alias, kind); return field === null ? "null" : item === "link" || TELLS.includes(item) ? `coalesce(${field}, '${NONE}')` : field; });
  return `${list("text", values)} as values, ${list("boolean", tests.map(({ passed }) => passed))} as passed, ${list("boolean", tests.map(({ blank }) => blank))} as blank, ${tests.map(({ sql }) => sql).join(" and ") || "true"} as inside`;
}
/** The same from a row of sessions, which knows everything. */
const visitSaid = (params: Params, siteId: string, by: Asked, filters: Filters) =>
  `${list("text", stepsBy(by).map(item => `coalesce(${visitSql(params, item, "s")}, '${NONE}')`))} as values, ${list("boolean", visitTests(params, siteId, filters, "s").map(test => `coalesce(${test}, false)`))} as passed`;
type StepRow = Pick<Step, "at" | "channel" | "values" | "passed"> & Partial<Pick<Step, "blank" | "inside" | "visit">>;
const stepOf = ({ at, channel, values, passed, blank = [], inside = passed.every(Boolean), visit = null }: StepRow): Step => ({ at, channel, values, direct: channel === "Direct", passed, blank, inside, visit });

/** The leads of a period, the latest first. `test` narrows them, and `extra` reads more columns. */
export async function leadsIn<More = unknown>(site: Site, range: Pick<Range, "from" | "to">, by: Asked, filters: Filters = {}, test?: (params: Params) => string, extra?: (params: Params) => string): Promise<(Lead & More)[]> {
  const params = new Params(), where = [`l.site_id = ${params.add(site.id)}`, `l.at >= ${params.add(range.from)}`, `l.at < ${params.add(range.to)}`, notExcluded("l"), ...(test ? [test(params)] : []), ...peopleTests(params, site.id, filters, personSql("l"))].join(" and "), own = ownSql(params, "l", "lead", by, filters);
  const rows = await ask(site.id,
    `select l.id, ${epoch("l.at")} as at, ${personSql("l")} as who, l.channel, ${own}${extra ? `, ${extra(params)}` : ""} from frondsight.leads l where ${where} order by l.at desc, l.id limit ${MAX_PEOPLE + 1}`, params.values);
  return rows.map(({ channel, values, passed, blank, inside, ...lead }) => ({ ...lead, own: channel ? stepOf({ at: lead.at, channel, values, passed, blank, inside }) : null })) as (Lead & More)[];
}
/** What led to a lead. When nothing is known before it, what its account says about itself is the best there is. */
export function wayTo(lead: Lead, people: Map<string, Person>): Step[] {
  const person = lead.who ? people.get(lead.who) : undefined, path = person ? pathOf(person, lead.at) : [];
  return path.length ? path : lead.own ? [lead.own] : person?.recorded ? [person.recorded] : [];
}

/** Everything that happened in a period to the people whom the filters let through, and the way everybody took who had a part in it. When nothing is asked about the way, nobody is followed. */
export async function load(site: Site, range: Range, { by, filters = {}, goal, signups, leads: withLeads, visits = false, ways = false, week = false, renewals = true, cuts = [] }: Question): Promise<Loaded> {
  /** One of the questions below, with its values, and what the filters ask about the person of it. */
  const about = (values: unknown[], person: string) => { const params = new Params(); for (const value of values) params.add(value); const tests = peopleTests(params, site.id, filters, person); return { and: tests.map(test => ` and ${test}`).join(""), values: params.values }; };
  const money = moneySql(site, { split: !renewals }), values = [site.id, range.from, range.to, site.currency], slots = slotsOf(range, site.timezone), parts = [...new Set([...slots.map(({ start }) => start), ...cuts.filter(at => at > range.from.getTime() && at < range.to.getTime())])].sort((a, b) => a - b), paid = about([...values, week ? site.timezone : parts.map(start => new Date(start))], "m.who"), won = about(values, "w.who"), born = about([site.id, range.from, range.to], "'a:' || a.id"), done = about([site.id, range.from, range.to, goal], eventPersonSql("e"));
  const [payments, customers, created, goals, leads] = await Promise.all([
    ask<Payment>(site.id,
      `with ${money}
       select m.who, ${week ? weekSql("m.ts", "$5") : slotSql("m.ts", "$5")} as slot, sum(m.revenue) as revenue, coalesce(sum(m.revenue) filter (where m.revenue > 0), 0) as gross,
         ${partsSql}, count(*) filter (where m.revenue > 0) as count, bool_or(m.paid) as paid, ${epoch("min(m.won_at)")} as won, sum(m.whole - m.revenue) as aside
       from (select m.who, m.ts, m.kind, m.won_at, m.revenue as whole, m.revenue > 0 as paid, ${moneyOf(renewals, "m")} as revenue from money m) m where m.ts >= $2${paid.and} group by 1, 2`, paid.values),
    ask<Customer>(site.id,
      `with ${money}
       select w.who, ${epoch("w.at")} as at, coalesce(r.monthly, 0)::float8 as monthly from won w ${MONTHLY}
       where w.at >= $2 and ${NEW}${won.and} order by w.at desc`, won.values),
    signups ? ask<{ id: string; at: number }>(site.id,
      `select a.id, ${epoch("a.created_at")} as at from frondsight.accounts a where a.site_id = $1 and not a.excluded and a.created_at >= $2 and a.created_at < $3${born.and} order by a.created_at desc limit ${MAX_PEOPLE + 1}`, born.values) : [],
    goal ? ask<{ who: string; at: number }>(site.id,
      `select who, ${epoch("min(ts)")} as at from (select ${personSql("e")} as who, e.ts from frondsight.events e
         where e.site_id = $1 and e.name = $4 and e.ts >= $2 and e.ts < $3 and ${notExcluded("e")}${done.and}) x where who is not null group by who order by 2 desc limit ${MAX_PEOPLE + 1}`, done.values) : [],
    withLeads ? leadsIn(site, range, by, filters) : [],
  ]);

  const until = new Map<string, number>(), reach = (who: string, at: number) => until.set(who, Math.max(until.get(who) ?? 0, at));
  for (const row of customers) reach(row.who, row.at);
  for (const row of payments) if (row.who && row.won !== null) reach(row.who, row.won);
  for (const row of created) reach(`a:${row.id}`, row.at);
  for (const row of goals) reach(row.who, row.at);
  for (const lead of leads) if (lead.who) reach(lead.who, lead.at);
  const alone = !by.length && !visits && !ways && !asksVisit(filters), { people, truncated } = alone ? { people: new Map<string, Person>(), truncated: created.length > MAX_PEOPLE || goals.length > MAX_PEOPLE } : await follow(site, until, by, filters, visits);
  // Two parts of one point are two rows of the same payer, and whoever draws them adds them up.
  if (!week) for (const payment of payments) { const start = parts[payment.slot]; payment.slot = slotAt(slots, start); payment.from = Math.max(start, range.from.getTime()); }
  return { people, payments, customers, signups: new Map(created.map(row => [`a:${row.id}`, row.at] as const).filter(([who]) => alone || people.has(who))), goals: new Map(goals.map(row => [row.who, row.at])), leads: leads.slice(0, MAX_PEOPLE), truncated: truncated || leads.length > MAX_PEOPLE, slots };
}

/**
 * Follows everybody back from a moment of theirs: every visit before it, every lead that says where it came from, and what
 * their signup recorded. Accounts begin with "a:", users without one with "u:", and visitors with "v:".
 */
export async function follow(site: Site, until: Map<string, number>, by: Asked, filters: Filters = {}, withIds = false): Promise<{ people: Map<string, Person>; truncated: boolean }> {
  const truncated = until.size > MAX_PEOPLE, wanted = [...until].slice(0, MAX_PEOPLE), people = new Map<string, Person>();
  for (const [who] of wanted) people.set(who, { who, born: null, fixed: null, steps: [], recorded: null, stored: null, day: null });
  const prop = typeof by === "string" && by.startsWith("prop:") ? by.slice(5) : null, ids = (kind: string) => wanted.filter(([who]) => who.startsWith(kind));
  const accounts = ids("a:");
  if (accounts.length) {
    const params = new Params(), where = `a.site_id = ${params.add(site.id)} and a.id = any(${params.add(accounts.map(([who]) => who.slice(2)))})`, own = ownSql(params, "a", "account", by, filters);
    const rows = await ask(site.id,
      `select a.id, ${epoch("a.created_at")} as born, coalesce(${epoch(`coalesce(a.created_at, a.first_seen_at, ${FIRST_VISIT}, a.last_seen_at)`)}, 0) as at, a.channel, ${own}, ${prop === null ? "null::text" : `a.props ->> ${params.add(prop)}`} as fixed, a.attributed_by
       from frondsight.accounts a where ${where}`, params.values);
    for (const row of rows) {
      const person = people.get(`a:${row.id}`)!;
      person.born = row.born; person.fixed = prop === null ? null : row.fixed ?? NONE;
      if (row.channel) person[row.attributed_by === "day" ? "day" : fromPath(row.attributed_by) || row.born === null ? "stored" : "recorded"] = stepOf(row as StepRow);
    }
    // The visit of the day belongs to nobody, so it is found by the id it shares with the first one of the account.
    if (withIds && rows.some(row => row.attributed_by === "day")) for (const { id, visit } of await ask<{ id: string; visit: string }>(site.id,
      `select a.id, d.id::text as visit from frondsight.accounts a
         cross join lateral (select s.visitor_id from frondsight.sessions s where s.site_id = $1 and s.account_id = a.id order by s.started_at limit 1) f
         cross join lateral (select s.id, s.entry_path, coalesce(s.auto_channel, s.channel) as channel from frondsight.sessions s where s.site_id = $1 and s.visitor_id = f.visitor_id order by s.started_at limit 1) d
       where a.site_id = $1 and a.id = any($2) and a.attributed_by = 'day' and a.landing_path = d.entry_path and a.auto_channel = d.channel`, [site.id, accounts.map(([who]) => who.slice(2))])) people.get(`a:${id}`)!.day!.visit = visit;
  }
  await Promise.all(([["a:", "account_id"], ["u:", "user_id"], ["v:", "visitor_id"]] as const).map(async ([kind, idColumn]) => {
    const list = ids(kind);
    if (!list.length) return;
    // A database counts finer than a thousandth of a second, so the end is rounded up to still hold the moment itself.
    const given = [list.map(([id]) => id.slice(2)), list.map(([, at]) => new Date(Math.ceil(at))), list.map(([id]) => { const at = people.get(id)!.born; return at === null ? null : new Date(at); })];
    const question = () => { const params = new Params(), siteId = params.add(site.id); return { params, siteId, wanted: `unnest(${params.add(given[0])}::text[], ${params.add(given[1])}::timestamptz[], ${params.add(given[2])}::timestamptz[]) as p (id, until, born)` }; };
    type Row = StepRow & { who: string };
    const visits = question(), said = visitSaid(visits.params, site.id, by, filters), leads = question(), own = ownSql(leads.params, "l", "lead", by, filters);
    const found = await Promise.all([
      ask<Row>(site.id,
        `select x.who, ${epoch("s.started_at")} as at, s.channel, ${said}${withIds ? ", s.id::text as visit" : ""} from (
           select '${kind}' || p.id as who, s.id, row_number() over (partition by p.id order by s.started_at, s.id) as i, row_number() over (partition by p.id order by s.started_at desc, s.id desc) as j
           from ${visits.wanted} join frondsight.sessions s on s.site_id = ${visits.siteId} and s.${idColumn} = p.id and s.started_at <= p.until and (s.channel <> 'Direct' or p.born is null or s.started_at <= p.born)) x
         join frondsight.sessions s on s.site_id = ${visits.siteId} and s.id = x.id where x.i = 1 or x.j < ${MAX_STEPS} order by s.started_at, s.id`, visits.params.values),
      // A lead of a visitor nobody knows by name has a visit, and that visit says where it came from.
      kind === "v:" ? [] : ask<Row>(site.id,
        `select '${kind}' || p.id as who, ${epoch("l.at")} as at, l.channel, ${own} from ${leads.wanted}
         join frondsight.leads l on l.site_id = ${leads.siteId} and l.${idColumn} = p.id and l.channel is not null and l.at <= p.until and (l.channel <> 'Direct' or p.born is null or l.at <= p.born)`, leads.params.values),
    ]);
    for (const row of found[0]) people.get(row.who)!.steps.push(stepOf(row));
    const more = new Set<Person>();
    for (const row of found[1]) { const person = people.get(row.who)!; if (person.steps.length < 2 * MAX_STEPS) person.steps.push(stepOf(row)); more.add(person); }
    for (const person of more) person.steps.sort((a, b) => a.at - b.at);
    if (kind !== "a:") return;
    // An account has its source from its first visit, which can say more. It counts where nothing came in time: whoever pays by a link in a mail comes to the site a moment later.
    const late: string[] = [], also = (person: Person, visit: Step) => { person.stored = withVisit(person.stored!, visit); };
    for (const [who] of list) { const person = people.get(who)!, [first] = person.steps; if (!person.stored) continue; if (!first) late.push(who.slice(2)); else if (first.channel === person.stored.channel) also(person, first); }
    for (const row of late.length ? await ask<Row>(site.id,
      `select '${kind}' || p.id as who, ${epoch("s.started_at")} as at, s.channel, ${said}${withIds ? ", s.id::text as visit" : ""} from ${visits.wanted}
         join frondsight.accounts a on a.site_id = ${visits.siteId} and a.id = p.id and a.attributed_by = 'visit'
         cross join lateral (select * from frondsight.sessions f where f.site_id = a.site_id and f.account_id = a.id order by f.started_at, f.id limit 1) s
       where p.id = any(${visits.params.add(late)}::text[]) and a.landing_path = s.entry_path and a.auto_channel = coalesce(s.auto_channel, s.channel)`, visits.params.values) : []) also(people.get(row.who)!, stepOf(row));
  }));
  return { people, truncated };
}
/** SQL, for an account a that nobody has named: when it came to the site. Whoever pays at once by a link in a mail comes a moment after the payment, so no visit stands before it. */
const FIRST_VISIT = "(select min(v.started_at) from frondsight.sessions v where v.site_id = a.site_id and v.account_id = a.id)";
/** The account got its source from a step of its path, so that step says the same. Anything else is what your own signup or database recorded. */
const fromPath = (by: string | null) => by === "visit" || by === "lead";

/** What a signup or an account says, and what only the visit that belongs to it can say. What the first leaves empty, the visit may say when both came from the same kind of place. */
function withVisit(told: Step, visit: Step): Step {
  const same = visit.channel === told.channel, passed = told.passed.map((passes, n) => (passes === null || (same && told.blank[n]) ? visit.passed[n] : passes));
  return { ...told, visit: visit.visit, passed, inside: passed.every(Boolean), values: told.values.map((value, n) => (value === null || (same && value === NONE) ? visit.values[n] : value)) };
}

/** The visits that count for something that happened at `end`. */
export function pathOf(person: Person, end: number): Step[] {
  const steps = person.steps.filter(step => step.at <= end);
  // Nobody signed in to the visit that has the credit for the day, so it takes the place of none, and stands before the first.
  if (person.day) steps.unshift({ ...person.day, at: steps.length ? steps[0].at - MINUTE : Math.min(person.day.at, end) });
  if (person.recorded && person.born !== null && person.born <= end + DAY) {
    // The signup form noted where this account came from. That replaces the visit it was made in, or stands in for it.
    const { recorded, born } = person;
    let near = -1;
    steps.forEach((step, i) => { if (Math.abs(step.at - born) <= DAY && (near < 0 || Math.abs(step.at - born) <= Math.abs(steps[near].at - born))) near = i; });
    if (near >= 0) steps[near] = { ...withVisit(recorded, steps[near]), at: steps[near].at };
    else { steps.push({ ...recorded, at: Math.min(born, end) }); steps.sort((a, b) => a.at - b.at); }
  }
  return steps.length ? steps : person.stored ? [person.stored] : [];
}

/** How much of the credit goes to visits that pass the filters. `narrowed` leaves out what has no known visit at all, see `wantsVisit`. */
export const partOf = (path: Step[], model: Model, narrowed: boolean) => (!path.length ? (narrowed ? 0 : 1) : path.every(step => step.inside) ? 1 : credit(path, model).reduce((sum, weight, i) => sum + (path[i].inside ? weight : 0), 0));
/** What a step says to the one way to split that was asked for. */
export const said = ({ values }: Step) => (values.length > 1 ? writeLink(values) : values[0]) ?? UNKNOWN;
/** Shares one thing out over the values of its path, which was asked for one way to split. */
export function share(person: Person | undefined, path: Step[], model: Model, narrowed: boolean, add: (value: string, share: number, step?: Step) => void) {
  if (person?.fixed || !path.length) { const part = partOf(path, model, narrowed); if (part) add(person?.fixed ?? UNKNOWN, part); return; }
  credit(path, model).forEach((weight, i) => { if (weight && path[i].inside) add(said(path[i]), weight, path[i]); });
}

/** How much is known of the way somebody took: a visit that came from somewhere, only visits that came directly, no visit but what their signup or a lead said, or nothing. */
export const SEEN = ["visit", "direct", "told", "never"] as const;
export type Seen = (typeof SEEN)[number];
export const seenOf = (person: Person | undefined, path: Step[]): Seen => (!path.length ? "never" : path.some(step => step.visit !== null) || path[0] === person?.stored ? (path.every(step => step.direct) ? "direct" : "visit") : "told");
const nobody = (): Record<Seen, number> => ({ visit: 0, direct: 0, told: 0, never: 0 });

/** What an ad account says about a cost. */
const KNOWN: string[] = ["channel", "service", "utm_source", "utm_campaign"] satisfies Dimension[];
/** The filter that costs cannot follow, or null. An ad account knows its campaigns, and nothing about who came over them. */
export const costsCannot = (filters: Filters): FilterTest["key"] | null => testsOf(filters).find(({ key }) => !KNOWN.includes(key))?.key ?? null;
const costTests = (params: Params, filters: Filters) => testsOf(filters).map(item => ` and ${rowPasses(params, "c", { ...item, key: item.key as Dimension }, "cost")}`).join("");
/** What was spent in the range, per value. A row that covers more days than the range counts for its part of them, and of a part of a day nobody knows it. */
export async function spendIn(site: Site, range: Range, by: MoneyBy, filters: Filters = {}): Promise<Map<string, number> | null> {
  if (byTheClock(range) || !KNOWN.includes(by) || costsCannot(filters)) return null;
  const params = new Params(), siteId = params.add(site.id), first = params.add(isoDate(range.from, site.timezone)), last = params.add(isoDate(new Date(range.to.getTime() - 1000), site.timezone));
  const tests = costTests(params, filters), rows = await ask<{ value: string | null; amount: number }>(site.id,
    `select ${fieldOf(params, by as Dimension, "c", "cost")} as value, sum(c.amount * (least(c.last_day, ${last}::date) - greatest(c.first_day, ${first}::date) + 1) / (c.last_day - c.first_day + 1))::float8 as amount
     from frondsight.spend c where c.site_id = ${siteId} and c.first_day <= ${last}::date and c.last_day >= ${first}::date${tests} group by 1`, params.values);
  return rows.length ? new Map(rows.map(row => [row.value ?? NONE, row.amount])) : null;
}

/** When the first visit came that is still kept. The index by time has it at once, so nobody keeps it. Visits that are being deleted count no longer. */
export const firstVisit = async ({ id, gone_until: gone }: Site) => (await ask<{ at: Date | null }>(id, "select min(started_at) as at from frondsight.sessions where site_id = $1 and started_at >= coalesce($2::timestamptz, '-infinity')", [id, gone]))[0].at;
/**
 * From when on what a channel brings can be held against what it costs. A program that sends the last 30 days says nothing of the year
 * before, and a year of sales against a month of costs would look like a wonder. So a channel counts from the first day with a cost of
 * it, and none before the first visit: who came over an ad until then nobody knows. `paid` is what was spent per channel.
 */
export interface Priced { paid: Map<string, number> | null; from: Map<string, number>; first: number }
export async function pricedFrom(site: Site, filters: Filters = {}): Promise<Map<string, number>> {
  if (costsCannot(filters)) return new Map();
  const params = new Params(), siteId = params.add(site.id), zone = params.add(site.timezone);
  return new Map((await ask<{ channel: string; at: number }>(site.id, `select ${fieldOf(params, "channel", "c", "cost")} as channel, ${epoch(`min(c.first_day)::timestamp at time zone ${zone}`)} as at from frondsight.spend c where c.site_id = ${siteId}${costTests(params, filters)} group by 1`, params.values)).map(({ channel, at }) => [channel, at]));
}
export const priced = ({ from, first }: Priced, step: Step | undefined, at: number) => at >= first && at >= (from.get(step?.channel ?? "") ?? 0);
/** How much of something the channels brought that ads were paid for. With `early` the part of it from before their costs are known. */
export const paidPart = (path: Step[], model: Model, costs: Priced, at: number, early = false) => (costs.paid && at >= costs.first ? credit(path, model).reduce((sum, weight, i) => sum + (path[i].inside && costs.paid!.has(path[i].channel) && priced(costs, path[i], at) !== early ? weight : 0), 0) : 0);
/** What was spent per value and per channel, from the day of the first visit on. `since` is that visit when there were costs before it, for the page to say so. */
export interface Costs extends Priced { cost: Map<string, number> | null; since: Date | null }
export async function costsOf(site: Site, range: Range, by: MoneyBy, filters: Filters = {}): Promise<Costs> {
  if (byTheClock(range)) return { cost: null, paid: null, from: new Map(), first: 0, since: null };
  const first = await firstVisit(site), late = first && first > range.from ? first : null, seen = late ? { ...range, from: late } : range, none = !!late && late >= range.to;
  const [year, month, day] = late ? isoDate(late, site.timezone).split("-").map(Number) : [], begins = late && localMidnight(year, month, day, site.timezone);
  const [cost, paid, before, from] = await Promise.all([none ? null : spendIn(site, seen, by, filters), none ? null : spendIn(site, seen, "channel", filters), begins && begins > range.from ? spendIn(site, { ...range, to: none ? range.to : begins }, "channel", filters) : null, pricedFrom(site, filters)]);
  return { cost, paid, from, first: first?.getTime() ?? 0, since: before && late };
}
/** Where payments have to be told apart for that. */
export const cutsOf = ({ paid, from, first }: Priced) => (paid ? [...from.values(), first] : []);

/** What was spent on each day of the range, per channel. `noon` is a moment on that day, to find its place in a chart. */
export async function spendByDay(site: Site, range: Range, filters: Filters = {}): Promise<{ channel: string; noon: number; amount: number }[]> {
  if (byTheClock(range) || costsCannot(filters)) return [];
  const params = new Params(), siteId = params.add(site.id), first = params.add(isoDate(range.from, site.timezone)), last = params.add(isoDate(new Date(range.to.getTime() - 1000), site.timezone)), zone = params.add(site.timezone);
  return ask(site.id, `select coalesce(${fieldOf(params, "channel", "c", "cost")}, '${NONE}') as channel, (extract(epoch from (d + interval '12 hours') at time zone ${zone}) * 1000)::float8 as noon, sum(c.amount / (c.last_day - c.first_day + 1))::float8 as amount
     from frondsight.spend c cross join lateral generate_series(greatest(c.first_day, ${first}::date)::timestamp, least(c.last_day, ${last}::date)::timestamp, interval '1 day') d
     where c.site_id = ${siteId} and c.first_day <= ${last}::date and c.last_day >= ${first}::date${costTests(params, filters)} group by 1, 2`, params.values);
}

/** What went to ads in the period, and the revenue credited to the channels it went to. `before` is what these earned when their costs were not known yet, which stands in no return. */
export interface Ads { spent: number; earned: number; before?: number }
const adsOf = (paid: Map<string, number> | null, earned: number, before: number): Ads | null => { const spent = [...paid?.values() ?? []].reduce((sum, amount) => sum + amount, 0); return spent > 0 ? { spent, earned, ...early(before) } : null; };
/** Only where there is any. */
export const early = (before: number) => (before >= .005 ? { before } : {});

export interface SourceFigures {
  visitors: number; leads: number; signups: number; goals: number; revenue: number; /** How many payments the revenue came in. */ payments: number;
  /** Accounts that became customers in the period. Can be a fraction, when several visits share the credit. */
  customers: number;
  /** What the subscriptions of those customers are worth a month when the period ends. */
  recurring: number; cost: number | null;
}
/** `against` is what to hold against the cost: without what came before costs were known, see `Priced`. Only there with a cost. */
export interface SourceRow extends SourceFigures { value: string; against?: { customers: number; revenue: number } }
/** The numbers of a row that can be drawn over time. The shares are not among them: from day to day they jump between nothing and all. */
export type Followed = "visitors" | "leads" | "goals" | "signups" | "customers" | "payments" | "revenue" | "recurring";
/** So many rows can be drawn at once. */
export const LINES = 5;
/** What a few rows brought at each point of the chart, in the order in which they were asked for. */
export interface Lines { of: Followed; values: string[]; points: { at: string; values: number[] }[] }
export interface SourceReport { by: SourceBy; model: Model; goal: string | null; lines: Lines | null; rows: SourceRow[]; totals: Omit<SourceFigures, "cost">; /** As in `MoneyTotals`. */ aside: number; ads: Ads | null; /** Costs from before this moment are left out, see `costsOf`. */ costsSince: Date | null; direct: number; truncated: boolean; /** How many of the new accounts and customers had a visit that is known. Null when nobody asked, or when the filters are about visits: then it is known of everybody who is left. */ known: Record<"signups" | "customers", Record<Seen, number>> | null; /** Who paid, in all and for each row. Only for whoever asks for `payers`: it names accounts. */ payers?: { all: Set<string>; by: Map<string, Set<string>> } }

/** The visitors of a few rows at each point. Whoever comes back on another day counts on each of them. */
async function visitorsAt(site: Site, range: Range, by: SourceBy, filters: Filters, values: string[]): Promise<{ slot: number; value: string; visitors: number }[]> {
  const params = new Params(), where = sessionWhere(params, site.id, range.from, range.to, filters), value = `coalesce(${visitSql(params, by, "s")}, '${NONE}')`, slot = slotSql("s.started_at", params.add(startsOf(slotsOf(range, site.timezone))));
  const rows = await ask<{ value: string; visitors: number }>(site.id,
    `with each as (select ${asNumber("s.visitor_id")} as visitor, ${asNumber("s.user_id")} as person, (${slot}) || ' ' || ${value} as value, null::int as times from frondsight.sessions s where ${where} and ${value} = any(${params.add(values)}))
     select value, visitors from (${visitorsPer("each")}) own`, params.values);
  return rows.map(({ value: both, visitors }) => { const end = both.indexOf(" "); return { slot: Number(both.slice(0, end)), value: both.slice(end + 1), visitors }; });
}

/** Whether anything at all is known of a period, so that a later one can be held against it. */
export const anythingIn = ({ totals, ads }: Pick<SourceReport, "totals" | "ads">): boolean => !!ads || Object.values(totals).some(Boolean);
const last = (value: string) => (value === UNKNOWN ? 2 : value === NONE ? 1 : 0);
/** The rows for somebody who may not see money. In the order of all of them the source that earned most stands first, and one that is only there because somebody paid or something was spent says so by itself. */
export const withoutPaid = (rows: SourceReport["rows"]): SourceReport["rows"] => rows.filter(row => row.visitors || row.leads || row.signups || row.goals)
  .sort((a, b) => last(a.value) - last(b.value) || b.signups - a.signups || b.leads - a.leads || b.visitors - a.visitors || (a.value < b.value ? -1 : 1));

/** `lines` asks for a few of the rows over time as well: the same people with the same credit, so what is drawn adds up to the row. */
export async function sourceReport(site: Site, range: Range, options: { by?: SourceBy; model?: Model; goal?: string | null; filters?: Filters; known?: boolean; lines?: { of: Followed; values: string[] } | null; payers?: boolean; renewals?: boolean } = {}): Promise<SourceReport> {
  const { by = "channel", model = "first", goal = null, filters = {}, renewals = true } = options, wanted = options.lines?.values.length ? options.lines : null, params = new Params(), narrowed = wantsVisit(filters), known = options.known && !narrowed ? { signups: nobody(), customers: nobody() } : null;
  const where = sessionWhere(params, site.id, range.from, range.to, filters);
  const costs = await costsOf(site, range, by, filters), { cost, since } = costs, [loaded, visits, came] = await Promise.all([
    load(site, range, { by, filters, goal, signups: true, leads: true, visits: known !== null, renewals, cuts: cutsOf(costs) }),
    ask<{ value: string; visitors: number; total: number; direct: number }>(site.id,
      `with each as (select ${asNumber("s.visitor_id")} as visitor, ${asNumber("s.user_id")} as person, coalesce(${visitSql(params, by, "s")}, '${NONE}') as value, s.channel = 'Direct' as direct, null::int as times from frondsight.sessions s where ${where})
       select value, visitors, (select ${visitorsOf("each")} from each) as total, (select ${visitorsOf("each")} from each where direct) as direct from (${visitorsPer("each")}) own`, params.values),
    wanted?.of === "visitors" ? visitorsAt(site, range, by, filters, wanted.values) : [],
  ]);
  const { people, payments, customers, signups, goals, leads, truncated, slots } = loaded, rows = new Map<string, SourceRow>();
  const totals = { visitors: visits[0]?.total ?? 0, leads: 0, signups: 0, goals: 0, customers: 0, recurring: 0, revenue: 0, payments: 0 };
  const row = (value: string) => rows.get(value) ?? rows.set(value, { value, visitors: 0, leads: 0, signups: 0, goals: 0, customers: 0, recurring: 0, revenue: 0, payments: 0, cost: cost ? 0 : null, ...(cost ? { against: { customers: 0, revenue: 0 } } : {}) }).get(value)!;
  for (const { value, visitors } of visits) row(value).visitors = visitors;
  for (const [value, amount] of cost ?? []) row(value).cost = amount;
  const lines = wanted && { ...wanted, points: slots.map(({ at }) => ({ at, values: wanted.values.map(() => 0) })) }, when = (at: number) => slotAt(slots, at);
  const draw = (value: string, slot: number, amount: number) => { const k = lines!.values.indexOf(value), point = k < 0 ? undefined : lines!.points[slot]; if (point) point.values[k] += amount; };
  for (const { slot, value, visitors } of came) draw(value, slot, visitors);
  const add = (key: "leads" | "signups" | "goals" | "customers" | "recurring" | "revenue" | "payments", amount: number, slot: number, at = 0) => (value: string, part: number, step?: Step) => { row(value)[key] += amount * part; totals[key] += amount * part; if (cost && (key === "customers" || key === "revenue") && priced(costs, step, at)) row(value).against![key] += amount * part; if (key === wanted?.of) draw(value, slot, amount * part); };
  for (const [who] of signups) { const person = people.get(who)!, path = pathOf(person, person.born!); share(person, path, model, narrowed, add("signups", 1, when(person.born!))); if (known) known.signups[seenOf(person, path)]++; }
  for (const lead of leads) share(lead.who ? people.get(lead.who) : undefined, wayTo(lead, people), model, narrowed, add("leads", 1, when(lead.at)));
  for (const [who, at] of goals) { const person = people.get(who); if (person) share(person, pathOf(person, at), model, narrowed, add("goals", 1, when(at))); }
  for (const { who, at, monthly } of customers) { const person = people.get(who), path = person ? pathOf(person, at) : []; share(person, path, model, narrowed, add("customers", 1, when(at), at)); if (monthly) share(person, path, model, narrowed, add("recurring", monthly, when(at))); if (known) known.customers[seenOf(person, path)]++; }
  const payers = options.payers ? { all: new Set<string>(), by: new Map<string, Set<string>>() } : undefined;
  for (const payment of payments) {
    const person = payment.who ? people.get(payment.who) : undefined, path = person && payment.won !== null ? pathOf(person, payment.won) : [];
    share(person, path, model, narrowed, add("revenue", payment.revenue, payment.slot, payment.from)); if (payment.count) share(person, path, model, narrowed, add("payments", payment.count, payment.slot));
    if (payers && (payment.gross || payment.refunds)) share(person, path, model, narrowed, value => { const who = payment.who ?? ""; payers.all.add(who); (payers.by.get(value) ?? payers.by.set(value, new Set()).get(value)!).add(who); });
  }
  return {
    by, model, goal, totals, aside: asideOf(payments, narrowed), lines, ads: weighed(people, payments, model, costs), costsSince: since, truncated, direct: visits[0]?.direct ?? 0, known, ...(payers ? { payers } : {}),
    rows: [...rows.values()].sort((a, b) => last(a.value) - last(b.value) || b.revenue - a.revenue || b.customers - a.customers || b.signups - a.signups || b.leads - a.leads || b.visitors - a.visitors || (a.value < b.value ? -1 : 1)),
  };
}

export interface MoneyTotals { revenue: number; fresh: number; renewed: number; changed: number; other: number; /** Everything but the new ones: `renewed`, `changed` and `other`. */ repeat: number; refunds: number; payments: number; /** From payments that name no account. */ unlinked: number; /** What is left out of them because renewals are. */ aside: number; payers: number; customers: number }

/** The visits that won whoever paid. Every payment of theirs goes to the same ones, whenever it comes in. */
const wonBy = (people: Map<string, Person>, { who, won }: Payment): Step[] => { const person = who ? people.get(who) : undefined; return person && won !== null ? pathOf(person, won) : []; };
/** What ads cost and what came back of it. */
const weighed = (people: Map<string, Person>, payments: Payment[], model: Model, costs: Priced) => {
  const all = (early: boolean) => payments.reduce((sum, payment) => sum + payment.revenue * paidPart(wonBy(people, payment), model, costs, payment.from, early), 0);
  return adsOf(costs.paid, all(false), all(true));
};
/**
 * `fresh` is what was new, `renewed`, `changed` and `other` what came after that, see `money.ts`. Filters about the visit take the
 * part of it that goes to visits which pass, so `payers` and `customers` can be fractions then. Who paid is counted with and
 * without renewals alike.
 */
export async function moneyTotals(site: Site, range: Range, filters: Filters = {}, model: Model = "first", renewals = true): Promise<MoneyTotals> {
  if (asksVisit(filters)) return creditedTotals(await load(site, range, { by: [], filters, renewals }), model, wantsVisit(filters));
  const params = new Params(); for (const value of [site.id, range.from, range.to, site.currency]) params.add(value);
  const paid = peopleTests(params, site.id, filters, "m.who"), won = peopleTests(params, site.id, filters, "w.who"), and = (tests: string[]) => tests.map(test => ` and ${test}`).join("");
  return (await ask<MoneyTotals>(site.id,
    `with ${moneySql(site, { split: !renewals })}
     select coalesce(sum(m.revenue), 0) as revenue, ${partsSql}, coalesce(sum(m.revenue) filter (where m.revenue > 0 and m.kind <> 'new'), 0) as repeat, count(*) filter (where m.revenue > 0) as payments,
       coalesce(sum(m.revenue) filter (where m.who is null), 0) as unlinked, ${renewals ? "0" : "coalesce(sum(m.whole - m.revenue) filter (where m.who is null), 0)"} as aside, count(distinct m.who) filter (where m.whole > 0) as payers, (select count(*) from won w where w.at >= $2 and ${NEW}${and(won)}) as customers
     from (select m.who, m.ts, m.kind, m.revenue as whole, ${moneyOf(renewals, "m")} as revenue from money m) m where m.ts >= $2${and(paid)}`, params.values))[0];
}
function creditedTotals({ people, payments, customers }: Loaded, model: Model, narrowed: boolean): MoneyTotals {
  const totals: MoneyTotals = { ...noMoney(), repeat: 0, payments: 0, unlinked: 0, aside: asideOf(payments, narrowed), payers: 0, customers: 0 }, payers = new Map<string, number>();
  for (const payment of payments) {
    const part = partOf(wonBy(people, payment), model, narrowed), { who, gross, fresh, paid } = payment;
    for (const key of AMOUNTS) totals[key] += payment[key] * part;
    totals.repeat += (gross - fresh) * part; totals.payments += payment.count * part;
    if (!who) totals.unlinked += payment.revenue * part; else if (paid) payers.set(who, part);
  }
  for (const part of payers.values()) totals.payers += part;
  for (const { who, at } of customers) { const person = people.get(who); totals.customers += partOf(person ? pathOf(person, at) : [], model, narrowed); }
  return totals;
}

export interface MoneyReport {
  by: MoneyBy; model: Model; totals: MoneyTotals; previous: MoneyTotals; ads: Ads | null; /** As in `SourceReport`. */ costsSince: Date | null;
  /** Money without a single known visit behind it, from accounts and from payments that name none. */
  unknown: number;
  /** Money of the same kind that filters about the visit leave out, because nobody knows whether it fits. It is in none of the other numbers. */
  untold: number;
  /** Revenue per value under every model, so it shows how much the answer depends on the choice. */
  rows: ({ value: string; customers: number; cost: number | null; /** As in `SourceRow`. */ against?: { customers: number; revenue: number }; models: Record<Model, number> } & Pick<MoneyTotals, Amount>)[];
  series: ({ at: string } & Pick<MoneyTotals, Amount | "repeat" | "payments">)[];
  paths: { steps: string[]; customers: number; revenue: number; days: number | null }[];
  timing: { days: number | null; visits: number | null; known: number; byVisits: { label: string; customers: number }[]; byDays: { label: string; customers: number }[] };
  /** What was paid in currencies that nobody can count into that of the site. Filters about the visit are not asked of it. */
  otherCurrencies: { currency: string; revenue: number }[];
  recent: ListedPayment[];
  truncated: boolean;
}

const VISITS: [string, number][] = [["1 visit", 1], ["2 visits", 2], ["3 visits", 3], ["4 to 6 visits", 6], ["7 or more", Infinity]];
const DAYS: [string, number][] = [["The same day", 1], ["Within a week", 7], ["Within a month", 30], ["Within three months", 90], ["Longer", Infinity]];
const spread = (bands: [string, number][], values: number[], open: boolean) => bands.map(([label, most], i) => ({ label, customers: values.filter(value => (open ? value < most : value <= most) && (i === 0 || (open ? value >= bands[i - 1][1] : value > bands[i - 1][1]))).length }));

export interface ListedPayment {
  id: number; ts: Date; account_id: string | null; name: string; kind: PaidFor; plan: string | null; revenue: number; /** What was paid, when it was converted. */ was: number | null; was_currency: string | null;
  /** Who told of it. */ source: string; channel: string | null; utm_source: string | null; referrer_host: string | null; utm_campaign: string | null; landing_path: string | null; /** Whether any visit of the account is known. */ visited: boolean;
  props: Record<string, unknown> | null; /** The numbers that the payment provider has for them. */ customer: string | null; payment: string | null;
}
/**
 * The kind of each payment of the period, as in `moneySql`, but looked up for one after the other from the latest on. So the first
 * page of a list needs a few of them, and not all that a site was ever paid.
 */
const paidBy = (whose: string) => `(select min(p.ts) from frondsight.events p where p.site_id = $1 and ${whose} and p.revenue > 0 and p.currency = $4)`;
const EACH = `money as (select *, ${kindSql} as kind from (
    select ${PAYER} as who, e.id, e.ts, e.revenue, e.props ->> 'reason' as reason, case when e.account_id is not null then ${paidBy("p.account_id = e.account_id")} else ${paidBy("p.user_id = e.user_id and p.account_id is null")} end as first_at
    from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
    where e.site_id = $1 and e.revenue is not null and e.currency = $4 and e.ts >= $2 and e.ts < $3 and not coalesce(a.excluded, false)) p)`;
/** SQL: the visit that the sums give a payment to, for an account that has no source of its own, because nobody said when it began or it is older than its visits here. The same visits count as in `follow`. */
const WON_BY = `left join lateral (select s.channel, s.utm_source, s.referrer_host, s.utm_campaign, s.entry_path as landing_path from frondsight.sessions s
      where a.channel is null and s.site_id = a.site_id and s.account_id = a.id and s.started_at <= m.first_at and (s.channel <> 'Direct' or a.created_at is null or s.started_at <= a.created_at) order by s.started_at, s.id limit 1) v on true`;
/** The latest payments, one by one. `inside` holds those that pass a filter about the visit: only who paid is known here, so they are those of whoever has a part in them. */
async function listed(site: Site, range: Pick<Range, "from" | "to">, { filters, renewals, only, limit, after, inside }: { filters: Filters; renewals: boolean; only?: Listed; limit: number; after?: { at: string; id: number }; inside: Payment[] | null }): Promise<ListedPayment[]> {
  const params = new Params(); for (const value of [site.id, range.from, range.to, site.currency]) params.add(value);
  const tests = [...peopleTests(params, site.id, filters, "m.who"), ...(renewals ? [] : ["m.first"]), ...(only ? [`m.kind = ${params.add(LISTED[only].kind)}`] : []), ...(after ? [`(m.ts, m.id) < (${params.add(after.at)}::timestamptz, ${params.add(after.id)}::bigint)`] : []),
    ...(inside ? [`(m.who = any(${params.add([...new Set(inside.flatMap(({ who }) => who ?? []))])}::text[])${inside.some(({ who }) => !who) ? " or m.who is null" : ""})`] : [])];
  return ask<ListedPayment>(site.id, `with ${renewals ? EACH : moneySql(site, { split: true })}
    select e.id, e.ts, e.account_id, e.name, m.kind, e.props ->> 'plan' as plan, e.revenue::float8 as revenue, e.was::float8 as was, e.was_currency, e.source, ${["channel", "utm_source", "referrer_host", "utm_campaign", "landing_path"].map(name => `case when a.channel is null then v.${name} else a.${name} end as ${name}`).join(", ")},
      exists (select 1 from frondsight.sessions s where s.site_id = e.site_id and s.account_id = e.account_id) as visited, a.props, e.props ->> 'customer' as customer, e.props ->> 'payment' as payment
    from money m join frondsight.events e on e.site_id = $1 and e.id = m.id left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id ${WON_BY}
    where m.ts >= $2${tests.map(test => ` and ${test}`).join("")} order by m.ts desc, m.id desc limit ${Math.trunc(limit)}`, params.values);
}
/** The same for whoever wants nothing but the list. `after` is the last one that they have. */
export async function latestPayments(site: Site, range: Range, { filters = {}, renewals = true, after, ...rest }: { filters?: Filters; renewals?: boolean; only?: Listed; limit: number; after?: number }): Promise<ListedPayment[]> {
  const from = after === undefined ? undefined : (await ask<{ id: number; at: string }>(site.id, "select id, ts::text as at from frondsight.events where site_id = $1 and id = $2 and revenue is not null", [site.id, after]))[0];
  // A payment can leave while somebody reads page by page. Without it nobody knows where to go on, and an empty answer would look like the end.
  if (after !== undefined && !from) throw new Wrong("wrong_value", "after must be the value of next in the answer before. If it is, that payment is gone, so begin again without it.", { field: "after" });
  const loaded = asksVisit(filters) ? await load(site, range, { by: [], filters }) : null;
  return listed(site, range, { filters, renewals, ...rest, after: from, inside: loaded && loaded.payments.filter(payment => partOf(wonBy(loaded.people, payment), "first", wantsVisit(filters)) > 0) });
}

export async function moneyReport(site: Site, range: Range, options: { by?: MoneyBy; model?: Model; filters?: Filters; renewals?: boolean; /** Which of the latest payments are listed, and how many. */ only?: Listed; latest?: number } = {}): Promise<MoneyReport> {
  const { by = "channel", model = "first", filters = {}, renewals = true } = options, visits = asksVisit(filters), narrowed = wantsVisit(filters);
  const paidIn = (params: Params, more: string) => `frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
    where ${[`e.site_id = ${params.add(site.id)}`, "e.revenue is not null", `e.ts >= ${params.add(range.from)}`, `e.ts < ${params.add(range.to)}`, "not coalesce(a.excluded, false)", more, ...peopleTests(params, site.id, filters, PAYER)].join(" and ")}`;
  const others = new Params();
  const costs = await costsOf(site, range, by, filters), { cost, since } = costs, [loaded, totals, previous, otherCurrencies] = await Promise.all([
    load(site, range, { by, filters, renewals, cuts: cutsOf(costs) }), visits ? null : moneyTotals(site, range, filters, model, renewals), moneyTotals(site, { ...range, from: range.previousFrom, to: range.previousTo }, filters, model, renewals),
    ask<{ currency: string; revenue: number }>(site.id, `select e.currency, sum(e.revenue)::float8 as revenue from ${paidIn(others, `e.currency <> ${others.add(site.currency)}`)} group by 1 order by 1`, others.values),
  ]), { people, payments, customers, truncated } = loaded;
  const recent = await listed(site, range, { filters, renewals, only: options.only, limit: options.latest ?? 25, inside: visits ? payments.filter(payment => partOf(wonBy(people, payment), model, narrowed) > 0) : null });
  const names = Object.keys(MODELS) as Model[], rows = new Map<string, MoneyReport["rows"][number]>(), byPath = new Map<string, { steps: string[]; customers: number; revenue: number; days: number[] }>();
  const series = loaded.slots.map(({ at }) => ({ at, ...noMoney(), repeat: 0, payments: 0 }));
  const row = (value: string) => rows.get(value) ?? rows.set(value, { value, ...noMoney(), customers: 0, cost: cost ? 0 : null, ...(cost ? { against: { customers: 0, revenue: 0 } } : {}), models: Object.fromEntries(names.map(name => [name, 0])) as Record<Model, number> }).get(value)!;
  for (const [value, amount] of cost ?? []) row(value).cost = amount;
  const took: number[] = [], needed: number[] = [];
  const route = (path: Step[]) => { const steps = collapse(path.map(step => step.channel)), key = steps.join("\n"); return byPath.get(key) ?? byPath.set(key, { steps, customers: 0, revenue: 0, days: [] }).get(key)!; };
  for (const { who, at } of customers) {
    const person = people.get(who), path = person ? pathOf(person, at) : [], days = path[0]?.at ? Math.max(0, (at - path[0].at) / DAY) : null, part = partOf(path, model, narrowed);
    share(person, path, model, narrowed, (value, part, step) => { row(value).customers += part; if (cost && priced(costs, step, at)) row(value).against!.customers += part; });
    if (path.length && part) { needed.push(path.length); const entry = route(path); entry.customers += part; if (days !== null) { took.push(days); entry.days.push(days); } }
  }
  let unknown = 0, untold = 0;
  for (const payment of payments) {
    const person = payment.who ? people.get(payment.who) : undefined, path = wonBy(people, payment), part = partOf(path, model, narrowed);
    const point = series[payment.slot]; for (const key of AMOUNTS) point[key] += payment[key] * part;
    point.repeat += (payment.gross - payment.fresh) * part; point.payments += payment.count * part;
    if (!path.length) { if (part) unknown += payment.revenue; else untold += payment.revenue; }
    for (const name of names) share(person, path, name, narrowed, (value, part, step) => { const own = row(value); own.models[name] += payment.revenue * part; if (name !== model) return; for (const key of AMOUNTS) own[key] += payment[key] * part; if (cost && priced(costs, step, payment.from)) own.against!.revenue += payment.revenue * part; });
    if (path.length && part) route(path).revenue += payment.revenue * part;
  }
  return {
    by, model, totals: totals ?? creditedTotals(loaded, model, narrowed), previous, truncated, unknown, untold, otherCurrencies, recent, ads: weighed(people, payments, model, costs), costsSince: since,
    rows: [...rows.values()].sort((a, b) => b.revenue - a.revenue || (b.cost ?? 0) - (a.cost ?? 0) || (a.value < b.value ? -1 : 1)),
    series,
    // Of two that are worth the same the shorter one goes first, so that the list is the same every time.
    paths: [...byPath.values()].sort((a, b) => b.customers - a.customers || b.revenue - a.revenue || a.steps.length - b.steps.length || (a.steps.join() < b.steps.join() ? -1 : 1)).slice(0, 12).map(({ days, ...rest }) => ({ ...rest, days: median(days) })),
    timing: { days: median(took), visits: median(needed), known: needed.length, byVisits: spread(VISITS, needed, false), byDays: spread(DAYS, took, true) },
  };
}

export interface PathStep { at: Date; channel: string; source: string | null; medium: string | null; campaign: string | null; referrer: string | null; page: string | null; recorded: boolean; /** Whether nobody signed in to this visit, and it came from the same browser and network on the same day. */ day: boolean; /** What they asked for, when this was no visit but a lead such as a phone call. */ lead: string | null; shares: Record<Model, number> }

/** The way one account took until it became a customer, or until today when it has not. */
export async function accountPath(site: Site, accountId: string): Promise<{ steps: PathStep[]; more: number; born: Date | null; firstPaid: Date | null }> {
  const [account] = await ask(site.id,
    `select a.created_at, coalesce(a.first_seen_at, ${FIRST_VISIT}, a.last_seen_at) as first_seen_at, a.channel, a.referrer_host, a.utm_source, a.utm_medium, a.utm_campaign, a.landing_path, a.attributed_by,
       least((select min(ts) from frondsight.events e where e.site_id = a.site_id and e.account_id = a.id and e.revenue > 0),
         (select min(c.at) from frondsight.subscriptions s join frondsight.subscription_changes c on c.site_id = s.site_id and c.subscription_id = s.id where s.site_id = a.site_id and s.account_id = a.id and c.monthly > 0 and c.how <> 'planned' and c.at <= now())) as first_paid
     from frondsight.accounts a where a.site_id = $1 and a.id = $2`, [site.id, accountId]);
  if (!account) return { steps: [], more: 0, born: null, firstPaid: null };
  const from = (table: string, at: string, page: string, lead: string) => `select ${at} as at, channel, utm_source as source, utm_medium as medium, utm_campaign as campaign, referrer_host as referrer, ${page} as page, ${lead} as lead from frondsight.${table} where site_id = $1 and account_id = $2 and channel is not null`;
  const visits = await ask(site.id,
    `select *, count(*) over () as total from (${from("sessions", "started_at", "entry_path", "null::text")} union all ${from("leads", "at", "landing_path", "kind")}) x
     where at <= coalesce($3, now()) and (channel <> 'Direct' or $4::timestamptz is null or at <= $4) order by at limit ${MAX_STEPS}`, [site.id, accountId, account.first_paid, account.created_at]);
  const born = account.created_at as Date | null, own = { channel: account.channel, source: account.utm_source, medium: account.utm_medium, campaign: account.utm_campaign, referrer: account.referrer_host, page: account.landing_path };
  let steps = visits.map(({ total: _, ...visit }) => ({ ...visit, recorded: false, day: false })) as Omit<PathStep, "shares">[];
  if (account.attributed_by === "day") steps = [{ ...own, at: steps.length ? new Date(steps[0].at.getTime() - MINUTE) : born ?? account.first_seen_at ?? new Date(0), recorded: false, day: true, lead: null }, ...steps];
  else if (account.channel && !fromPath(account.attributed_by) && born) {
    const near = steps.reduce((best, step, i) => { const gap = Math.abs(step.at.getTime() - born.getTime()); return gap <= DAY && (best < 0 || gap <= Math.abs(steps[best].at.getTime() - born.getTime())) ? i : best; }, -1);
    if (near >= 0) steps[near] = { ...steps[near], ...own, page: own.page ?? steps[near].page, recorded: true };
    else steps = [...steps, { ...own, at: born, recorded: true, day: false, lead: null }].sort((a, b) => a.at.getTime() - b.at.getTime());
  } else if (!steps.length && account.channel) steps = [{ ...own, at: born ?? account.first_seen_at ?? new Date(0), recorded: !fromPath(account.attributed_by), day: false, lead: null }];
  const shares = Object.fromEntries((Object.keys(MODELS) as Model[]).map(model => [model, credit(steps.map(step => ({ at: step.at.getTime(), direct: step.channel === "Direct" })), model)]));
  return { steps: steps.map((step, i) => ({ ...step, shares: Object.fromEntries(Object.entries(shares).map(([model, list]) => [model, list[i]])) as Record<Model, number> })), more: Math.max(0, (visits[0]?.total ?? 0) - visits.length), born, firstPaid: account.first_paid };
}
