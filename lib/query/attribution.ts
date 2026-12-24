import { Params } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { ask } from "./ask.ts";
import { collapse, credit, median, MODELS, UNKNOWN, type Model } from "./attribution-math.ts";
import { columnOf, filterSql, NONE, notExcluded, passes, sessionWhere, testsOf, type Dimension, type FilterKey, type Filters } from "./filters.ts";
import { isoDate, type Range } from "./range.ts";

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

/** What the visits on a path can be asked: anything they are filtered by, and the saved link they came over. */
export type StepBy = Dimension | "link";
const visitSql = (by: StepBy, alias: string) => (by === "link" ? link(alias, "entry_path") : columnOf(by, alias));
/** Accounts and leads say less than a visit. What is not in here, such as the country, they cannot say at all. */
const OWN: Partial<Record<FilterKey, string>> = { channel: "channel", referrer: "referrer_host", utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign", utm_content: "utm_content", utm_term: "utm_term", entry: "landing_path" };

/** The ways to split a report about sources, in the order they are offered. */
export const SOURCE_BY = {
  channel: { label: "Channel" }, referrer: { label: "Referring site" }, utm_source: { label: "Campaign source" }, utm_medium: { label: "Campaign medium" }, utm_campaign: { label: "Campaign" }, utm_content: { label: "Ad or link" }, utm_term: { label: "Search term" },
  entry: { label: "First page" }, country: { label: "Country" }, device: { label: "Device" }, link: { label: "Campaign link" },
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
export interface Payment { who: string | null; slot: string; revenue: number; gross: number; fresh: number; refunds: number; /** When this one became a customer. */ won: number | null }
/** Somebody who became a customer in the period. `monthly` is what their subscriptions are worth a month when it ends. */
export interface Customer { who: string; at: number; monthly: number }
/** Somebody who raised a hand. `who` is their account, else their user, else the visitor. `own` is where the lead itself says it came from. */
export interface Lead { id: string; at: number; who: string | null; own: Step | null }
/** One way to split a report, or several visits' values at once. */
type Asked = MoneyBy | readonly StepBy[];
const stepsBy = (by: Asked): readonly StepBy[] => (typeof by !== "string" ? by : by.startsWith("prop:") ? [] : [by as SourceBy]);
interface Question { by: Asked; filters?: Filters; goal?: string | null; signups?: boolean; leads?: boolean; /** Whether the steps have to say which visit they were. */ visits?: boolean }
interface Loaded { people: Map<string, Person>; payments: Payment[]; customers: Customer[]; /** Accounts that signed up, and when. */ signups: Map<string, number>; goals: Map<string, number>; leads: Lead[]; truncated: boolean }

/** Milliseconds, as JavaScript counts them. */
export const epoch = (value: string) => `(extract(epoch from ${value}) * 1000)::float8`;
const PAYER = "coalesce('a:' || e.account_id, 'u:' || e.user_id)";
/**
 * Payments up to the end of the range, by whoever made them, when each of them paid for the first time, and when each of them
 * became a customer. A subscription that ended after a few days does not make a customer, when the site is set to skip those.
 * `only` is the parameter that holds whom to look at.
 */
const moneySql = (site: Site, only?: string) => `money as (
    select ${PAYER} as who, e.ts, e.revenue::float8 as revenue from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
    where e.site_id = $1 and e.revenue is not null and e.currency = $4 and e.ts < $3 and not coalesce(a.excluded, false)${only ? ` and ${PAYER} = any(${only})` : ""}),
  firsts as (select who, min(ts) as at from money where revenue > 0 and who is not null group by who),
  won as (select who, min(at) as at from (select who, at from firsts union all
    select 'a:' || s.account_id, c.at from frondsight.subscriptions s join frondsight.subscription_changes c on c.site_id = s.site_id and c.subscription_id = s.id left join frondsight.accounts a on a.site_id = s.site_id and a.id = s.account_id
    where s.site_id = $1 and s.account_id is not null${only ? ` and 'a:' || s.account_id = any(${only})` : ""} and s.currency = $4 and c.monthly > 0 and c.how <> 'planned' and c.at < $3 and not coalesce(a.excluded, false) and not coalesce(s.status = 'ended' and s.ended_at < c.at + interval '${Math.trunc(site.short_days)} days', false)) x group by who)`;
/** When everybody who became a customer before `to` did so. */
export async function wonBefore(site: Site, to: Date): Promise<Map<string, number>> {
  return new Map((await ask<{ who: string; at: number }>(site.id, `with ${moneySql(site)} select who, ${epoch("at")} as at from won where at >= $2`, [site.id, new Date(0), to, site.currency])).map(row => [row.who, row.at]));
}
/** What the subscriptions of a customer are worth a month at the end of the range. */
const MONTHLY = `left join lateral (
         select sum((select c.monthly from frondsight.subscription_changes c where c.site_id = s.site_id and c.subscription_id = s.id and c.at < $3 and c.how <> 'planned' and c.monthly is not null order by c.at desc limit 1)) as monthly
         from frondsight.subscriptions s where s.site_id = $1 and s.account_id = substr(w.who, 3) and s.currency = $4) r on w.who like 'a:%'`;

/** When somebody became a customer, everything they paid, and what their subscriptions are worth a month. */
export interface Bought { won: number; monthly: number; payments: { at: number; revenue: number }[] }
/** What became of these people until `to`. Whoever is no customer by then is not in it. */
export async function boughtBy(site: Site, who: string[], to: Date): Promise<Map<string, Bought>> {
  if (!who.length) return new Map();
  const values = [site.id, new Date(0), to, site.currency, who], money = moneySql(site, "$5");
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
function ownSql(params: Params, alias: string, by: Asked, filters: Filters) {
  const tests = testsOf(filters).map(item => { const name = OWN[item.key]; return { name, sql: `coalesce(${passes(params, name ? `${alias}.${name}` : null, item)}, false)` }; });
  const values = stepsBy(by).map(item => (item === "link" ? `coalesce(${link(alias, "landing_path")}, '${NONE}')` : OWN[item] ? `coalesce(${alias}.${OWN[item]}, '${NONE}')` : "null"));
  return `${list("text", values)} as values, ${list("boolean", tests.map(({ name, sql }) => (name ? sql : "null")))} as passed, ${list("boolean", tests.map(({ name }) => (name ? `${alias}.${name} is null` : "false")))} as blank, ${tests.map(({ sql }) => sql).join(" and ") || "true"} as inside`;
}
/** The same from a row of sessions, which knows everything. */
const visitSaid = (params: Params, by: Asked, filters: Filters) =>
  `${list("text", stepsBy(by).map(item => `coalesce(${visitSql(item, "s")}, '${NONE}')`))} as values, ${list("boolean", filterSql(params, filters, "s").map(test => `coalesce(${test}, false)`))} as passed`;
type StepRow = Pick<Step, "at" | "channel" | "values" | "passed"> & Partial<Pick<Step, "blank" | "inside" | "visit">>;
const stepOf = ({ at, channel, values, passed, blank = [], inside = passed.every(Boolean), visit = null }: StepRow): Step => ({ at, channel, values, direct: channel === "Direct", passed, blank, inside, visit });

/** The leads of a period, the latest first. `test` narrows them, and `extra` reads more columns. */
export async function leadsIn<More = unknown>(site: Site, range: Pick<Range, "from" | "to">, by: Asked, filters: Filters = {}, test?: (params: Params) => string, extra?: (params: Params) => string): Promise<(Lead & More)[]> {
  const params = new Params(), where = `l.site_id = ${params.add(site.id)} and l.at >= ${params.add(range.from)} and l.at < ${params.add(range.to)} and ${notExcluded("l")}${test ? ` and ${test(params)}` : ""}`, own = ownSql(params, "l", by, filters);
  const rows = await ask(site.id,
    `select l.id, ${epoch("l.at")} as at, coalesce('a:' || l.account_id, 'u:' || l.user_id, 'v:' || l.visitor_id) as who, l.channel, ${own}${extra ? `, ${extra(params)}` : ""} from frondsight.leads l where ${where} order by l.at desc, l.id limit ${MAX_PEOPLE + 1}`, params.values);
  return rows.map(({ channel, values, passed, blank, inside, ...lead }) => ({ ...lead, own: channel ? stepOf({ at: lead.at, channel, values, passed, blank, inside }) : null })) as (Lead & More)[];
}
/** What led to a lead. When nothing is known before it, what its account says about itself is the best there is. */
export function wayTo(lead: Lead, people: Map<string, Person>): Step[] {
  const person = lead.who ? people.get(lead.who) : undefined, path = person ? pathOf(person, lead.at) : [];
  return path.length ? path : lead.own ? [lead.own] : person?.recorded ? [person.recorded] : [];
}

/** Everything that happened in a period, and the way everybody took who had a part in it. When nothing is asked about the way, nobody is followed. */
export async function load(site: Site, range: Range, { by, filters = {}, goal, signups, leads: withLeads, visits = false }: Question): Promise<Loaded> {
  const money = moneySql(site), values = [site.id, range.from, range.to, site.currency];
  const [payments, customers, created, goals, leads] = await Promise.all([
    ask<Payment>(site.id,
      `with ${money}
       select m.who, to_char(date_trunc('${range.bucket}', m.ts at time zone $5), 'YYYY-MM-DD"T"HH24:MI') as slot, sum(m.revenue) as revenue, coalesce(sum(m.revenue) filter (where m.revenue > 0), 0) as gross,
         coalesce(sum(m.revenue) filter (where m.ts = f.at and m.revenue > 0), 0) as fresh, coalesce(sum(m.revenue) filter (where m.revenue < 0), 0) as refunds, ${epoch("min(w.at)")} as won
       from money m left join firsts f using (who) left join won w using (who) where m.ts >= $2 group by 1, 2`, [...values, site.timezone]),
    ask<Customer>(site.id,
      `with ${money}
       select w.who, ${epoch("w.at")} as at, coalesce(r.monthly, 0)::float8 as monthly from won w ${MONTHLY}
       where w.at >= $2 order by w.at desc`, values),
    signups ? ask<{ id: string; at: number }>(site.id,
      `select id, ${epoch("created_at")} as at from frondsight.accounts where site_id = $1 and not excluded and created_at >= $2 and created_at < $3 order by created_at desc limit ${MAX_PEOPLE + 1}`, [site.id, range.from, range.to]) : [],
    goal ? ask<{ who: string; at: number }>(site.id,
      `select who, ${epoch("min(ts)")} as at from (select coalesce('a:' || e.account_id, 'u:' || e.user_id, 'v:' || e.visitor_id) as who, e.ts from frondsight.events e
         where e.site_id = $1 and e.name = $4 and e.ts >= $2 and e.ts < $3 and ${notExcluded("e")}) x where who is not null group by who order by 2 desc limit ${MAX_PEOPLE + 1}`, [site.id, range.from, range.to, goal]) : [],
    withLeads ? leadsIn(site, range, by, filters) : [],
  ]);

  const until = new Map<string, number>(), reach = (who: string, at: number) => until.set(who, Math.max(until.get(who) ?? 0, at));
  for (const row of customers) reach(row.who, row.at);
  for (const row of payments) if (row.who && row.won !== null) reach(row.who, row.won);
  for (const row of created) reach(`a:${row.id}`, row.at);
  for (const row of goals) reach(row.who, row.at);
  for (const lead of leads) if (lead.who) reach(lead.who, lead.at);
  const alone = !by.length && !visits && !Object.keys(filters).length, { people, truncated } = alone ? { people: new Map<string, Person>(), truncated: created.length > MAX_PEOPLE || goals.length > MAX_PEOPLE } : await follow(site, until, by, filters, visits);
  return { people, payments, customers, signups: new Map(created.map(row => [`a:${row.id}`, row.at] as const).filter(([who]) => alone || people.has(who))), goals: new Map(goals.map(row => [row.who, row.at])), leads: leads.slice(0, MAX_PEOPLE), truncated: truncated || leads.length > MAX_PEOPLE };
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
    const params = new Params(), where = `a.site_id = ${params.add(site.id)} and a.id = any(${params.add(accounts.map(([who]) => who.slice(2)))})`, own = ownSql(params, "a", by, filters);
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
    const visits = question(), said = visitSaid(visits.params, by, filters), leads = question(), own = ownSql(leads.params, "l", by, filters);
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

/** Shares one thing out over the values of its path. */
export function share(person: Person | undefined, path: Step[], model: Model, narrowed: boolean, add: (value: string, share: number) => void) {
  if (person?.fixed) return add(person.fixed, 1);
  if (!path.length) { if (!narrowed) add(UNKNOWN, 1); return; }
  credit(path, model).forEach((weight, i) => { if (weight && path[i].inside) add(path[i].values[0] ?? UNKNOWN, weight); });
}

/** What was spent in the range, per value. A row that covers more days than the range counts for its part of them. */
export async function spendIn(site: Site, range: Range, by: MoneyBy, filters: Filters = {}): Promise<Map<string, number> | null> {
  const known = ["channel", "utm_source", "utm_campaign"];
  if (!known.includes(by) || testsOf(filters).some(({ key }) => !known.includes(key))) return null;
  const params = new Params(), siteId = params.add(site.id), first = params.add(isoDate(range.from, site.timezone)), last = params.add(isoDate(new Date(range.to.getTime() - 1000), site.timezone));
  const tests = testsOf(filters).map(item => ` and ${passes(params, item.key, item)}`).join("");
  const rows = await ask<{ value: string | null; amount: number }>(site.id,
    `select ${by} as value, sum(amount * (least(last_day, ${last}::date) - greatest(first_day, ${first}::date) + 1) / (last_day - first_day + 1))::float8 as amount
     from frondsight.spend where site_id = ${siteId} and first_day <= ${last}::date and last_day >= ${first}::date${tests} group by 1`, params.values);
  return rows.length ? new Map(rows.map(row => [row.value ?? NONE, row.amount])) : null;
}

/** What went to ads in the period, and the revenue credited to the channels it went to. */
export interface Ads { spent: number; earned: number }
export const paidPart = (path: Step[], model: Model, paid: Map<string, number> | null) => (paid ? credit(path, model).reduce((sum, weight, i) => sum + (path[i].inside && paid.has(path[i].channel) ? weight : 0), 0) : 0);
const adsOf = (paid: Map<string, number> | null, earned: number): Ads | null => { const spent = [...paid?.values() ?? []].reduce((sum, amount) => sum + amount, 0); return spent > 0 ? { spent, earned } : null; };

export interface SourceFigures {
  visitors: number; leads: number; signups: number; goals: number; revenue: number;
  /** Accounts that became customers in the period. Can be a fraction, when several visits share the credit. */
  customers: number;
  /** What the subscriptions of those customers are worth a month when the period ends. */
  recurring: number; cost: number | null;
}
export interface SourceReport { by: SourceBy; model: Model; goal: string | null; rows: (SourceFigures & { value: string })[]; totals: Omit<SourceFigures, "cost">; ads: Ads | null; direct: number; truncated: boolean }

export async function sourceReport(site: Site, range: Range, options: { by?: SourceBy; model?: Model; goal?: string | null; filters?: Filters } = {}): Promise<SourceReport> {
  const { by = "channel", model = "first", goal = null, filters = {} } = options, params = new Params(), narrowed = Object.keys(filters).length > 0;
  const where = sessionWhere(params, site.id, range.from, range.to, filters);
  const [loaded, visits, cost, paid] = await Promise.all([
    load(site, range, { by, filters, goal, signups: true, leads: true }),
    ask<{ value: string; visitors: number; total: number; direct: number }>(site.id,
      `with each as (select s.visitor_id, coalesce(${visitSql(by, "s")}, '${NONE}') as value, bool_or(s.channel = 'Direct') as direct from frondsight.sessions s where ${where} group by 1, 2)
       select value, count(*) as visitors, (select count(distinct visitor_id) from each) as total, (select count(distinct visitor_id) from each where direct) as direct from each group by 1`, params.values),
    spendIn(site, range, by, filters), spendIn(site, range, "channel", filters),
  ]);
  const { people, payments, customers, signups, goals, leads, truncated } = loaded, rows = new Map<string, SourceFigures & { value: string }>();
  const totals = { visitors: visits[0]?.total ?? 0, leads: 0, signups: 0, goals: 0, customers: 0, recurring: 0, revenue: 0 };
  const row = (value: string) => rows.get(value) ?? rows.set(value, { value, visitors: 0, leads: 0, signups: 0, goals: 0, customers: 0, recurring: 0, revenue: 0, cost: cost ? 0 : null }).get(value)!;
  for (const visit of visits) row(visit.value).visitors = visit.visitors;
  for (const [value, amount] of cost ?? []) row(value).cost = amount;
  const add = (key: "leads" | "signups" | "goals" | "customers" | "recurring" | "revenue", amount: number) => (value: string, part: number) => { row(value)[key] += amount * part; totals[key] += amount * part; };
  for (const [who] of signups) { const person = people.get(who)!; share(person, pathOf(person, person.born!), model, narrowed, add("signups", 1)); }
  for (const lead of leads) share(lead.who ? people.get(lead.who) : undefined, wayTo(lead, people), model, narrowed, add("leads", 1));
  for (const [who, at] of goals) { const person = people.get(who); if (person) share(person, pathOf(person, at), model, narrowed, add("goals", 1)); }
  for (const { who, at, monthly } of customers) { const person = people.get(who), path = person ? pathOf(person, at) : []; share(person, path, model, narrowed, add("customers", 1)); if (monthly) share(person, path, model, narrowed, add("recurring", monthly)); }
  let earned = 0;
  for (const payment of payments) {
    const person = payment.who ? people.get(payment.who) : undefined, path = person && payment.won !== null ? pathOf(person, payment.won) : [];
    share(person, path, model, narrowed, add("revenue", payment.revenue));
    earned += payment.revenue * paidPart(path, model, paid);
  }
  const last = (value: string) => (value === UNKNOWN ? 2 : value === NONE ? 1 : 0);
  return {
    by, model, goal, totals, ads: adsOf(paid, earned), truncated, direct: visits[0]?.direct ?? 0,
    rows: [...rows.values()].sort((a, b) => last(a.value) - last(b.value) || b.revenue - a.revenue || b.customers - a.customers || b.signups - a.signups || b.leads - a.leads || b.visitors - a.visitors || (a.value < b.value ? -1 : 1)),
  };
}

export interface MoneyTotals { revenue: number; fresh: number; repeat: number; refunds: number; /** From payments that name no account. */ unlinked: number; payers: number; customers: number }

/** `fresh` is what new customers paid the first time, `repeat` every payment after that. */
export async function moneyTotals(site: Site, range: Range): Promise<MoneyTotals> {
  return (await ask<MoneyTotals>(site.id,
    `with ${moneySql(site)}
     select coalesce(sum(m.revenue), 0) as revenue, coalesce(sum(m.revenue) filter (where m.revenue > 0 and m.ts = f.at), 0) as fresh, coalesce(sum(m.revenue) filter (where m.revenue > 0 and m.ts is distinct from f.at), 0) as repeat,
       coalesce(sum(m.revenue) filter (where m.revenue < 0), 0) as refunds, coalesce(sum(m.revenue) filter (where m.who is null), 0) as unlinked, count(distinct m.who) filter (where m.revenue > 0) as payers, (select count(*) from won where at >= $2) as customers
     from money m left join firsts f using (who) where m.ts >= $2`, [site.id, range.from, range.to, site.currency]))[0];
}

export interface MoneyReport {
  by: MoneyBy; model: Model; totals: MoneyTotals; previous: MoneyTotals; ads: Ads | null;
  /** Money without a single known visit behind it, from accounts and from payments that name none. */
  unknown: number;
  /** Revenue per value under every model, so it shows how much the answer depends on the choice. */
  rows: { value: string; revenue: number; customers: number; cost: number | null; models: Record<Model, number> }[];
  series: { at: string; revenue: number; fresh: number; repeat: number }[];
  paths: { steps: string[]; customers: number; revenue: number; days: number | null }[];
  timing: { days: number | null; visits: number | null; known: number; byVisits: { label: string; customers: number }[]; byDays: { label: string; customers: number }[] };
  otherCurrencies: { currency: string; revenue: number }[];
  recent: { id: number; ts: Date; account_id: string | null; name: string; revenue: number; source: string; channel: string | null; /** Whether any visit of the account is known. */ visited: boolean; props: Record<string, unknown> | null; /** The numbers that the payment provider has for them. */ customer: string | null; payment: string | null }[];
  truncated: boolean;
}

const VISITS: [string, number][] = [["1 visit", 1], ["2 visits", 2], ["3 visits", 3], ["4 to 6 visits", 6], ["7 or more", Infinity]];
const DAYS: [string, number][] = [["The same day", 1], ["Within a week", 7], ["Within a month", 30], ["Within three months", 90], ["Longer", Infinity]];
const spread = (bands: [string, number][], values: number[], open: boolean) => bands.map(([label, most], i) => ({ label, customers: values.filter(value => (open ? value < most : value <= most) && (i === 0 || (open ? value >= bands[i - 1][1] : value > bands[i - 1][1]))).length }));

export async function moneyReport(site: Site, range: Range, options: { by?: MoneyBy; model?: Model } = {}): Promise<MoneyReport> {
  const { by = "channel", model = "first" } = options, values = [site.id, range.from, range.to, site.currency];
  const joined = "frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id where e.site_id = $1 and e.revenue is not null and e.ts >= $2 and e.ts < $3 and not coalesce(a.excluded, false)";
  const [{ people, payments, customers, truncated }, cost, paid, totals, previous, slots, otherCurrencies, recent] = await Promise.all([
    load(site, range, { by }), spendIn(site, range, by), spendIn(site, range, "channel"), moneyTotals(site, range), moneyTotals(site, { ...range, from: range.previousFrom, to: range.previousTo }),
    ask<{ at: string }>(site.id, `select to_char(slot, 'YYYY-MM-DD"T"HH24:MI') as at from generate_series(date_trunc('${range.bucket}', $1::timestamptz at time zone $3), date_trunc('${range.bucket}', ($2::timestamptz - interval '1 second') at time zone $3), interval '1 ${range.bucket}') as slot order by slot`, [range.from, range.to, site.timezone]),
    ask<{ currency: string; revenue: number }>(site.id, `select e.currency, sum(e.revenue)::float8 as revenue from ${joined} and e.currency <> $4 group by 1 order by 1`, values),
    ask(site.id, `select e.id, e.ts, e.account_id, e.name, e.revenue::float8 as revenue, e.source, a.channel, exists (select 1 from frondsight.sessions s where s.site_id = e.site_id and s.account_id = e.account_id) as visited, a.props, e.props ->> 'customer' as customer, e.props ->> 'payment' as payment from ${joined} and e.currency = $4 order by e.ts desc, e.id desc limit 25`, values),
  ]);
  const names = Object.keys(MODELS) as Model[], rows = new Map<string, MoneyReport["rows"][number]>(), byPath = new Map<string, { steps: string[]; customers: number; revenue: number; days: number[] }>();
  const series = new Map(slots.map(({ at }) => [at, { at, revenue: 0, fresh: 0, repeat: 0 }]));
  const row = (value: string) => rows.get(value) ?? rows.set(value, { value, revenue: 0, customers: 0, cost: cost ? 0 : null, models: Object.fromEntries(names.map(name => [name, 0])) as Record<Model, number> }).get(value)!;
  for (const [value, amount] of cost ?? []) row(value).cost = amount;
  const took: number[] = [], needed: number[] = [];
  const route = (path: Step[]) => { const steps = collapse(path.map(step => step.channel)), key = steps.join("\n"); return byPath.get(key) ?? byPath.set(key, { steps, customers: 0, revenue: 0, days: [] }).get(key)!; };
  for (const { who, at } of customers) {
    const person = people.get(who), path = person ? pathOf(person, at) : [], days = path[0]?.at ? Math.max(0, (at - path[0].at) / DAY) : null;
    share(person, path, model, false, (value, part) => { row(value).customers += part; });
    if (path.length) { needed.push(path.length); const entry = route(path); entry.customers++; if (days !== null) { took.push(days); entry.days.push(days); } }
  }
  let unknown = 0, earned = 0;
  for (const payment of payments) {
    const person = payment.who ? people.get(payment.who) : undefined, path = person && payment.won !== null ? pathOf(person, payment.won) : [];
    const slot = series.get(payment.slot);
    if (slot) { slot.revenue += payment.revenue; slot.fresh += payment.fresh; slot.repeat += payment.gross - payment.fresh; }
    if (!path.length) unknown += payment.revenue;
    earned += payment.revenue * paidPart(path, model, paid);
    for (const name of names) share(person, path, name, false, (value, part) => { row(value).models[name] += payment.revenue * part; if (name === model) row(value).revenue += payment.revenue * part; });
    if (path.length) route(path).revenue += payment.revenue;
  }
  return {
    by, model, totals, previous, truncated, unknown, otherCurrencies, recent: recent as MoneyReport["recent"], ads: adsOf(paid, earned),
    rows: [...rows.values()].sort((a, b) => b.revenue - a.revenue || (b.cost ?? 0) - (a.cost ?? 0) || (a.value < b.value ? -1 : 1)),
    series: [...series.values()],
    paths: [...byPath.values()].sort((a, b) => b.customers - a.customers || b.revenue - a.revenue).slice(0, 12).map(({ days, ...rest }) => ({ ...rest, days: median(days) })),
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
