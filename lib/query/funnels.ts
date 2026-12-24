import { isUuid, Params } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { titles } from "../event-names.ts";
import { fromProvider } from "../payments/names.ts";
import { ask, askOne, workOut } from "./ask.ts";
import { UNKNOWN } from "./attribution-math.ts";
import { moneySql } from "./attribution.ts";
import { among, conditionSql, isMoneyWord, parseCondition, stepLabel, type Step } from "./conditions.ts";
import { median, walk, type FunnelProgress, type FunnelRow, type Gaps } from "./funnel-math.ts";
import { aboutMoney } from "./meaning.ts";
import type { Silent } from "./accounts.ts";
import { besideAccount, columnOf, DIMENSIONS, eventSql, notExcluded, silentEvent, type Dimension, type Filters } from "./filters.ts";
import { isRunning, type Range } from "./range.ts";
export { stepLabel } from "./conditions.ts";

export type Entity = "account" | "user" | "visitor" | "mixed";
export interface FunnelShape { entity: Entity; ordering: "sequential" | "any"; window_hours: number; steps: Step[] }
export interface FunnelDraft extends FunnelShape { name: string }
export interface Funnel extends FunnelDraft { id: string; site_id: string; position: number; created_at: Date; /** Since when nobody wants to see its numbers beside the others. */ off_at: Date | null }

/** Below this many, one account more or less moves the rate by several points, so the interface says so. */
export const SMALL_BASE = 30;
export const MAX_STEPS = 12;
const MAX_ROWS = 1_000_000;

export const listFunnels = (siteId: string) => ask<Funnel>(siteId, "select * from frondsight.funnels where site_id = $1 order by position, created_at", [siteId]);
export const getFunnel = (siteId: string, id: string) => isUuid(id) ? askOne<Funnel>(siteId, "select * from frondsight.funnels where site_id = $1 and id = $2", [siteId, id]) : Promise.resolve(undefined);
/** The one that stands for how a site is doing: the first that is not switched off. */
export const mainFunnel = async (siteId: string): Promise<Funnel | undefined> => (await listFunnels(siteId)).find(funnel => !funnel.off_at);

export function parseShape(input: any, least = 2): FunnelShape {
  if (!["account", "user", "visitor", "mixed"].includes(input?.entity)) throw new Error("Choose what the funnel counts.");
  const window_hours = Math.round(Number(input.window_hours)), { steps } = input;
  if (!(window_hours >= 1 && window_hours <= 8760)) throw new Error("The time to finish must be between one hour and one year.");
  if (!Array.isArray(steps) || steps.length < least) throw new Error(least > 1 ? "A funnel needs at least two steps." : "Choose the first step.");
  if (steps.length > MAX_STEPS) throw new Error(`A funnel can have up to ${MAX_STEPS} steps.`);
  const ordering = input.ordering === "any" ? "any" : "sequential";
  return {
    entity: input.entity, ordering, window_hours,
    steps: steps.map((step: Step, i) => {
      const label = typeof step?.label === "string" ? step.label.trim().slice(0, 60) : "", absent: unknown = step?.absent ?? false;
      try {
        if (typeof absent !== "boolean") throw new Error("absent must be true or false.");
        if (absent && !i) throw new Error("A funnel begins with something that happened.");
        if (absent && ordering === "any") throw new Error("\"Did not do\" needs steps that follow each other. Choose steps in this order.");
        return { ...parseCondition(step), ...(label ? { label } : {}), ...(absent ? { absent } : {}) };
      } catch (error) { throw new Error(`Step ${i + 1}: ${(error as Error).message}`); }
    }),
  };
}

export function parseFunnel(input: any): FunnelDraft {
  const name = String(input?.name ?? "").trim().slice(0, 80);
  if (!name) throw new Error("Give the funnel a name.");
  return { name, ...parseShape(input) };
}

/** What one of those who go through a funnel is called. */
export const entityNoun = (site: Pick<Site, "account_noun">, { entity }: Pick<FunnelShape, "entity">) => (entity === "account" ? site.account_noun : entity === "user" ? "user" : "visitor");

const ENTITY_SQL: Record<Entity, string> = {
  account: "e.account_id", user: "e.user_id", visitor: "e.visitor_id",
  mixed: "coalesce('a:' || e.account_id, 'v:' || e.visitor_id)",
};

/**
 * The moment at which somebody did something. Whoever pays by a link in a mail is on the site for the first time right after
 * that, and Sources gives that visit the credit (payments/owner.ts). So here too they paid in it, and not before it.
 */
export const doneAt = (e: string) => `coalesce(case when ${fromProvider(e)} then (select (select min(x.ts) from frondsight.events x where x.site_id = ${e}.site_id and x.session_id = v.id)
  from (select s.id, s.started_at as at from frondsight.sessions s where s.site_id = ${e}.site_id and s.account_id = ${e}.account_id order by s.started_at limit 1) v
  join frondsight.accounts a on a.site_id = ${e}.site_id and a.id = ${e}.account_id and a.attributed_by = 'visit' where v.at > ${e}.ts and v.at < ${e}.ts + interval '1 day') end, ${e}.ts)`;

export interface FunnelStepResult {
  label: string; count: number; fromPrevious: number; fromStart: number;
  /** Stopped here with the window closed, and stopped here with time left. */
  dropped: number; waiting: number; medianSeconds: number | null; /** It counts those who did not do something. */ absent?: true;
}
export interface FunnelResult { steps: FunnelStepResult[]; entered: number; completed: number; /** From the first step to the last, for those who finished. */ medianSeconds: number | null; small: boolean; truncated: boolean; segments: { value: string; counts: number[] }[]; progress: FunnelProgress[]; /** Of how many who started nobody knows what the filters ask. They are left out. */ silent: Silent | null; /** The moment it was seen at. */ now: Date }

/** What a funnel can be split by: where somebody came from, the device, or a property of the account. */
export type Split = Dimension | `prop:${string}`;
export const SPLITS = (Object.keys(DIMENSIONS) as Dimension[]).filter(key => key !== "exit");
export const isSplit = (value: unknown): value is Split => typeof value === "string" && ((SPLITS as string[]).includes(value) || /^prop:.{1,64}$/.test(value));

/**
 * Reads what counts as a step in time order, and follows everybody through it. Nothing after `now` is looked at. The filters ask
 * for the visit of the first step, the one that counts for somebody, so everybody stands in one part of a funnel and in no other.
 */
export const runFunnel = (site: Site, funnel: FunnelShape, range: Pick<Range, "from" | "to">, by?: Split, now = new Date(), filters: Filters = {}): Promise<FunnelResult> => tell(site, funnel, range, by, now, () => workOut(site.id, () => follow(site, funnel, range, now, filters)));

/**
 * The same for a page and its files, where one click follows the other: who reached which step is worked out once and good for
 * five minutes. What took no second is good for a quarter of a minute, so whoever tries out their own steps sees them arrive. A
 * program asks anew each time, because it may have sent something in between.
 */
export const seeFunnel = (site: Site, funnel: FunnelShape, range: Range, by?: Split, filters: Filters = {}): Promise<FunnelResult> => tell(site, funnel, range, by, null, () => followed(site, funnel, range, filters, "now", now => follow(site, funnel, range, now, filters)));
export const seeBefore = (site: Site, funnel: FunnelShape, range: Range, filters: Filters = {}): Promise<FunnelResult> => {
  const earlier = { from: range.previousFrom, to: range.previousTo };
  return tell(site, funnel, earlier, undefined, null, () => followed(site, funnel, range, filters, "before", now => follow(site, funnel, earlier, asBefore(range, now), filters)));
};
/** For a list of funnels, which shows how many there are and nobody by themselves. What was before is on the page of each. So little can be kept however many visitors a site has. */
export async function seeSteps(site: Site, funnel: FunnelShape, range: Range, filters: Filters = {}): Promise<Omit<FunnelResult, "progress">> {
  const [short, called] = await Promise.all([lasting(site, keyOf(funnel, range, filters, "steps"), async () => { const { progress: _, ...rest } = await seeFunnel(site, funnel, range, undefined, filters); return rest; }), titles(site.id)]);
  return { ...short, steps: short.steps.map((step, i) => ({ ...step, label: stepLabel(funnel.steps[i], called) })) };
}
const asBefore = (range: Range, now: Date) => new Date(now.getTime() - (range.from.getTime() - range.previousFrom.getTime()));
/** What the kept answers about a funnel depend on. A period that goes on ends at another moment each time that somebody looks. */
const keyOf = ({ entity, ordering, window_hours, steps }: FunnelShape, range: Range, filters: Filters, what: string) => JSON.stringify(["funnel", what, entity, ordering, window_hours, steps.map(({ label: _, ...step }) => step), range.from, range.previousFrom, isRunning(range) ? "" : range.to, filters]);
const recent = <T>(site: Site, funnel: FunnelShape, range: Range, filters: Filters, what: string, work: (now: Date) => Promise<T>): Promise<T> => lasting(site, keyOf(funnel, range, filters, what), () => workOut(site.id, () => work(new Date())));
function lasting<T>(site: Site, what: string, work: () => Promise<T>): Promise<T> {
  const began = performance.now(); let took = 0;
  return kept(site.id, what, () => (took < 1_000 ? 15 : 300), async () => { const answer = await work(); took = performance.now() - began; return answer; });
}
/** Somebody as they are kept: with whole millionths of a second, and what follows counted from the start, so that they take up a third of the room. */
type Packed = [entity: string, entered: number, reached: number, out: 0 | 1, ...since: number[]];
const pack = ({ entity, entered, reached, out, times }: FunnelProgress): Packed => { const start = Math.round(entered * 1_000); return [entity, start, reached, out ? 1 : 0, ...times.map(time => Math.round(time * 1_000) - start)]; };
const unpack = ([entity, start, reached, out, ...since]: Packed): FunnelProgress => ({ entity, reached, times: since.map(time => (start + time) / 1_000), entered: start / 1_000, ...(out ? { out: true as const } : {}) });
async function followed(site: Site, funnel: FunnelShape, range: Range, filters: Filters, what: string, work: (now: Date) => Promise<Followed>): Promise<Followed> {
  const { progress, ...rest } = await recent(site, funnel, range, filters, what, async now => { const all = await work(now); return { ...all, progress: all.progress.map(pack) }; });
  return { ...rest, progress: progress.map(unpack) };
}

/** Everybody who started, with how far they came. It takes long, and holds nothing that depends on how it is shown. */
interface Followed { progress: FunnelProgress[]; truncated: boolean; silent: Silent | null; now: string }

async function follow(site: Site, funnel: FunnelShape, range: Pick<Range, "from" | "to">, now: Date, filters: Filters): Promise<Followed> {
  const windowMs = funnel.window_hours * 3_600_000, params = new Params(), siteParam = params.add(site.id);
  const tests = funnel.steps.map(step => conditionSql(step, params)), mask = tests.map((test, i) => `(case when ${test} then ${1 << i} else 0 end)`).join(" + ");
  const from = params.add(range.from), to = params.add(range.to), early = funnel.ordering === "any" ? params.add(new Date(range.from.getTime() - windowMs)) : from;
  const late = params.add(new Date(Math.min(range.to.getTime() + windowMs, now.getTime() + 60_000)));
  // When somebody does the same step many times in a row, only the first and the last time can change the outcome, so the
  // rest is not read. An event that fits several steps is always read, and so is everything when the order is free.
  // Of two first steps in the same moment, the later id is the later one, whatever is asked about them. Which of them pass is
  // worked out behind `where`: in the list of columns, Postgres would look for everybody who ever paid once for each of them.
  const passes = eventSql(params, { site: siteParam, from, to }, filters, "m"), narrow = passes.tests.length > 0, who = narrow ? ", id, site_id, name, source, session_id, account_id, user_id, visitor_id" : "", order = narrow ? ", id" : "", lacks = silentEvent(filters, "m"), first = "inside and mask & 1 = 1";
  const rows = await ask<FunnelRow & { passes?: boolean; lacks?: boolean[] | null }>(site.id, `
    with found as (
      select ${ENTITY_SQL[funnel.entity]} as entity, (extract(epoch from ${doneAt("e")}) * 1000)::float8 as at, (${mask})::int as mask, (e.ts >= ${from} and e.ts < ${to}) as inside${who.replaceAll(", ", ", e.")}
      from frondsight.events e where e.site_id = ${siteParam} and e.ts >= ${early} and e.ts < ${late} and (${tests.join(" or ")}) and ${notExcluded("e")}
    ), marked as (
      select entity, at, mask, inside${who}, lag((mask, inside)) over w as before, lead((mask, inside)) over w as after, (mask, inside) as this from found where entity is not null
      window w as (partition by entity collate "C" order by at, (mask & -mask)${order})
    )${narrow ? `, passed as (select m.id as fits from marked m${passes.beside} where ${[first, ...passes.tests].join(" and ")})` : ""}
    select entity, at, mask${narrow ? ", fits is not null as passes" : ""}${lacks.length ? `, case when ${first} then array[${lacks.map(([, test]) => test).join(", ")}] end as lacks` : ""} from marked m${narrow ? " left join passed on fits = m.id" : ""}${lacks.length ? besideAccount("m") : ""}
    where ${funnel.ordering === "any" ? "true" : "(mask & (mask - 1)) <> 0 or before is distinct from this or after is distinct from this"}
    order by entity collate "C", at, (mask & -mask)${narrow ? ", m.id" : ""} limit ${MAX_ROWS + 1}`, params.values);

  const truncated = rows.length > MAX_ROWS, total = funnel.steps.length;
  const silent = lacks.map(() => 0); let started = 0, unknown = 0;
  const progress = walk(rows, total, windowMs, { from: range.from.getTime(), to: range.to.getTime() }, funnel.ordering, narrow ? row => {
    const { passes: fits, lacks: missing } = rows[row]; started++;
    if (missing?.includes(true)) { unknown++; missing.forEach((yes, i) => { if (yes) silent[i]++; }); }
    return !!fits;
  } : undefined, gapsOf(funnel, now));
  return { progress, truncated, now: now.toISOString(), silent: unknown ? { keys: lacks.flatMap(([key], i) => (silent[i] ? [key] : [])), many: unknown, of: started } : null };
}

/** For `walk`: what a funnel says should not happen, if it says so at all. */
export const gapsOf = ({ steps }: Pick<FunnelShape, "steps">, now: Date): Gaps | undefined => (steps.some(step => step.absent) ? { absent: steps.map(step => !!step.absent), now: now.getTime() } : undefined);
/** The last thing that somebody did for a step to be reached. For a step that must not happen it is the one before it. */
export const lastDone = (steps: Step[], step: number): number => { while (step > 0 && steps[step]?.absent) step--; return step; };

async function tell(site: Site, funnel: FunnelShape, range: Pick<Range, "from" | "to">, by: Split | undefined, moment: Date | null, find: () => Promise<Followed>): Promise<FunnelResult> {
  const { progress, truncated, silent, now: seen } = await find(), now = moment ?? new Date(seen), total = funnel.steps.length, windowMs = funnel.window_hours * 3_600_000;
  const count = funnel.steps.map((_, i) => progress.filter(entry => entry.reached > i).length), seconds = (entry: FunnelProgress, a: number, b: number) => Math.abs(entry.times[b] - entry.times[a]) / 1000;
  const called = await titles(site.id), steps = funnel.steps.map((step, i): FunnelStepResult => {
    const stopped = i === total - 1 ? [] : progress.filter(entry => entry.reached === i + 1), waiting = stopped.filter(entry => isWaiting(entry, windowMs, now)).length;
    return {
      ...(step.absent ? { absent: true as const } : {}), label: stepLabel(step, called), count: count[i], fromPrevious: i ? (count[i - 1] ? count[i] / count[i - 1] : 0) : 1, fromStart: count[0] ? count[i] / count[0] : 0,
      waiting, dropped: stopped.length - waiting, medianSeconds: i && !step.absent ? median(progress.filter(entry => entry.reached > i).map(entry => seconds(entry, lastDone(funnel.steps, i - 1), i))) : null,
    };
  });
  return {
    steps, entered: count[0], completed: count[total - 1], now, medianSeconds: total > 1 && !funnel.steps[total - 1].absent ? median(progress.filter(entry => entry.reached === total).map(entry => seconds(entry, 0, total - 1))) : null,
    small: count[0] < SMALL_BASE, truncated, segments: by && progress.length ? split(progress, total, await splitValues(site, funnel.entity, by, range)) : [], progress, silent,
  };
}

export const isWaiting = (entry: FunnelProgress, windowMs: number, now: Date) => !entry.out && entry.entered + windowMs > now.getTime();

/** The same number of days before, seen as it stood this long into it. A recent start has had less time to finish, and so had these. */
export const runBefore = (site: Site, funnel: FunnelShape, range: Range, now = new Date(), filters: Filters = {}) =>
  runFunnel(site, funnel, { from: range.previousFrom, to: range.previousTo }, undefined, asBefore(range, now), filters);

function split(progress: FunnelProgress[], steps: number, values: Map<string, string>): FunnelResult["segments"] {
  const groups = new Map<string, number[]>();
  for (const entry of progress) {
    const key = values.get(entry.entity) ?? "(none)", counts = groups.get(key) ?? new Array<number>(steps).fill(0);
    for (let i = 0; i < entry.reached; i++) counts[i]++;
    groups.set(key, counts);
  }
  return [...groups].map(([value, counts]) => ({ value, counts })).sort((a, b) => b.counts[0] - a.counts[0]).slice(0, 25);
}

/** An account keeps the source of its first visit. Nothing else about a visit is kept on the account, so that is read from its first one. */
const ACCOUNT_COLUMN: Partial<Record<Dimension, string>> = { channel: "channel", referrer: "referrer_host", utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign", utm_content: "utm_content", utm_term: "utm_term", entry: "landing_path" };

async function splitValues(site: Site, entity: Entity, by: Split, range: Pick<Range, "from" | "to">): Promise<Map<string, string>> {
  const found = new Map<string, string>(), prop = by.startsWith("prop:") ? by.slice(5) : null, kept = prop ? null : ACCOUNT_COLUMN[by as Dimension];
  const read = async (prefix: string, write: (params: Params) => string) => { const params = new Params(); for (const row of await ask<{ id: string; value: string | null }>(site.id, write(params), params.values)) if (row.value !== null) found.set(prefix + row.id, row.value); };
  const visits = (column: string) => (params: Params) => { const said = columnOf(params, by as Dimension, "s"); return `select s.${column} as id, (array_agg(${said} order by s.started_at) filter (where ${said} is not null))[1] as value
    from frondsight.sessions s where s.site_id = ${params.add(site.id)} and s.${column} is not null ${column === "visitor_id" ? `and s.started_at >= ${params.add(range.from)}::timestamptz - interval '1 day' and s.started_at < ${params.add(range.to)}` : ""} group by 1`; };
  const prefix = entity === "mixed" ? "a:" : "";
  if (entity !== "visitor") {
    if (prop || kept) await read(prefix, params => {
      // Whoever has no channel has none of the rest either, and that is not the same as a visit without a campaign.
      const field = prop ? `a.props ->> ${params.add(prop)}` : `case when a.channel is null then '${UNKNOWN}' else a.${kept} end`;
      return entity === "user" ? `select u.id, ${field} as value from frondsight.users u join frondsight.accounts a on a.site_id = u.site_id and a.id = u.account_id where u.site_id = ${params.add(site.id)}` : `select a.id, ${field} as value from frondsight.accounts a where a.site_id = ${params.add(site.id)}`;
    });
    else await read(prefix, visits(entity === "user" ? "user_id" : "account_id"));
  }
  if (!prop && (entity === "visitor" || entity === "mixed")) await read(entity === "mixed" ? "v:" : "", visits("visitor_id"));
  return found;
}

/**
 * What those who reached each step paid from then on, until their time to finish was over, with refunds taken off. A payment
 * before the step was not brought by it. It is found by the account, else by the visitor who paid, and it counts once for a step
 * whoever of an account reached it. Null when nobody paid anything in this time.
 *
 * Without renewals only new payments count, see `money.ts`.
 */
export async function revenueOf(site: Site, funnel: FunnelShape, range: Pick<Range, "from" | "to">, { progress, now }: Pick<FunnelResult, "progress" | "now">, renewals = true): Promise<number[] | null> {
  if (!progress.length) return null;
  const windowMs = funnel.window_hours * 3_600_000, early = funnel.ordering === "any" ? windowMs : 0;
  const paid = await ask<{ account: string | null; visitor: string | null; user: string | null; at: number; amount: number }>(site.id, `${renewals ? "" : `with ${moneySql(site, { split: true })}`}
    select e.account_id as account, e.visitor_id as visitor, e.user_id as user, (extract(epoch from ${doneAt("e")}) * 1000)::float8 as at, e.revenue::float8 as amount from frondsight.events e
    where e.site_id = $1 and e.ts >= $2 and e.ts < $3 and e.revenue <> 0 and e.currency = $4${renewals ? "" : " and e.id in (select m.id from money m where m.first)"} and ${notExcluded("e")} order by e.ts limit ${MAX_ROWS}`,
    [site.id, new Date(range.from.getTime() - early), new Date(Math.min(range.to.getTime() + windowMs, now.getTime() + 60_000)), site.currency]);
  if (!paid.length) return null;
  const { entity } = funnel, people = new Map(progress.map(entry => [entry.entity, entry])), accounts = [...new Set(paid.flatMap(({ account }) => account ?? []))], members = new Map<string, string[]>();
  // An account pays, and in a funnel of visitors or users those behind it are the ones who went through.
  if (accounts.length && (entity === "visitor" || entity === "user")) for (const { account, id } of await ask<{ account: string; id: string }>(site.id, entity === "user" ? "select account_id as account, id from frondsight.users where site_id = $1 and account_id = any($2)" : "select distinct account_id as account, visitor_id as id from frondsight.sessions where site_id = $1 and account_id = any($2) and visitor_id is not null", [site.id, accounts])) if (people.has(id)) members.set(account, [...members.get(account) ?? [], id]);
  const total = funnel.steps.map(() => 0); let any = false;
  for (const { account, visitor, user, at, amount } of paid) {
    const names = entity === "account" ? [account] : entity === "mixed" ? [account ? `a:${account}` : `v:${visitor}`] : [entity === "user" ? user : visitor, ...(account ? members.get(account) ?? [] : [])], who = names.flatMap(name => people.get(name ?? "") ?? []);
    if (who.length) funnel.steps.forEach((_, i) => { if (who.some(entry => entry.reached > i && at >= entry.times[lastDone(funnel.steps, i)] && at <= entry.entered + windowMs)) { total[i] += amount; any = true; } });
  }
  return any ? total.map(sum => Math.round(sum * 100) / 100) : null;
}
export const seeRevenue = (site: Site, funnel: FunnelShape, range: Range, result: Pick<FunnelResult, "progress" | "now">, filters: Filters = {}, renewals = true): Promise<number[] | null> => kept(site.id, keyOf(funnel, range, filters, `money ${renewals ? "" : "first "}${result.now.getTime()}`), 300, () => revenueOf(site, funnel, range, result, renewals));

/**
 * The steps that no visitor can ever reach, counted from 0: what a server, a database or a payment company says carries an account
 * and no visitor. Only for a funnel that counts visitors. What has never come in says nothing, unless it is about money.
 */
export async function beyondVisitors(site: Site, { entity, steps }: Pick<FunnelShape, "entity" | "steps">): Promise<{ step: number; money: boolean }[]> {
  if (entity !== "visitor") return [];
  const found = await Promise.all(steps.map(async ({ event }, step) => {
    if (!event) return null;
    const money = isMoneyWord(event), name = among(event), [row] = await ask<{ many: number; seen: number }>(site.id, `select count(*) as many, count(visitor_id) as seen from (select e.visitor_id from frondsight.events e where e.site_id = $1 and ${name === null ? "e.revenue is not null" : "e.name = $2"} order by e.ts desc limit 300) x`, name === null ? [site.id] : [site.id, name]);
    return !row.seen && (row.many || aboutMoney(event) || money) ? { step, money: money || aboutMoney(event) } : null;
  }));
  return found.filter(row => row !== null);
}
export const beyondText = (money: boolean) => `${money ? "Payments belong to accounts" : "This event comes from your server and names an account"}, so no visitor is seen doing it.`;

export interface Origin { by: Dimension; rows: { value: string; people: number; /** How many of them reached the step after it. Null at the last one. */ wentOn: number | null }[] }
const BEST: Dimension[] = ["channel", "country", "entry"];
/** Where those who reached a step came from, the most common first, and how many of them went on. */
export const originsAt = (site: Site, funnel: FunnelShape, range: Range, { progress, now }: Pick<FunnelResult, "progress" | "now">, step: number, filters: Filters = {}): Promise<Origin[]> => kept(site.id, keyOf(funnel, range, filters, `origins ${step} ${now.getTime()}`), 300, async () => {
  const people = progress.filter(entry => entry.reached > step), last = step === funnel.steps.length - 1;
  return Promise.all(BEST.map(async (by): Promise<Origin> => {
    const values = people.length ? await splitValues(site, funnel.entity, by, range) : new Map<string, string>(), rows = new Map<string, { people: number; wentOn: number }>();
    for (const entry of people) { const value = values.get(entry.entity) ?? "(none)", row = rows.get(value) ?? { people: 0, wentOn: 0 }; row.people++; if (entry.reached > step + 1) row.wentOn++; rows.set(value, row); }
    return { by, rows: [...rows].map(([value, row]) => ({ value, people: row.people, wentOn: last ? null : row.wentOn })).sort((a, b) => b.people - a.people || (a.value < b.value ? -1 : 1)).slice(0, 5) };
  }));
});

/** The visit in which somebody without an account reached a step. The channel is that of their first visit, as it is for an account. */
export interface StepVisit { id: string; channel: string | null; country: string | null; entry: string | null }
export interface StuckRow { entity: string; accountId: string | null; since: string; deadline: string; waiting: boolean; /** They went on to the step after it. */ wentOn: boolean; /** They did what a step after it says should not happen. */ out: boolean; lastSeen: string | null; props: Record<string, unknown>; channel: string | null; /** Whether any visit of theirs is known. */ visited: boolean; visit: StepVisit | null }
/** `reached` is everybody who came as far as the step, `stopped` those who came no further. */
export type AtStep = "reached" | "stopped";
const isAt = (entry: FunnelProgress, step: number, who: AtStep) => (who === "reached" ? entry.reached > step : entry.reached === step + 1);

/** Who stopped after a step, the latest first, with what we know about each account. */
export const stoppedAt = (site: Site, funnel: FunnelShape, progress: FunnelProgress[], step: number, now = new Date(), limit = 200): Promise<StuckRow[]> => peopleAt(site, funnel, progress, step, "stopped", now, { limit });
/** Who is at a step, the latest first. Of somebody without an account it is only the visit in which they reached it. */
export async function peopleAt(site: Site, funnel: FunnelShape, progress: FunnelProgress[], step: number, who: AtStep, now = new Date(), { limit = 200, offset = 0 } = {}): Promise<StuckRow[]> {
  const done = lastDone(funnel.steps, step), found = progress.filter(entry => isAt(entry, step, who)).sort((a, b) => b.times[step] - a.times[step] || (a.entity < b.entity ? -1 : 1)).slice(offset, offset + limit), all = found.map(({ entity }) => entity);
  const idOf = (entity: string) => (funnel.entity === "mixed" ? entity.slice(2) : entity);
  const users = funnel.entity === "user" ? new Map((await ask(site.id, "select id, account_id from frondsight.users where site_id = $1 and id = any($2)", [site.id, all])).map(row => [row.id, row.account_id])) : undefined;
  const accountOf = (entity: string): string | null => users?.get(entity) ?? (funnel.entity === "account" || (funnel.entity === "mixed" && entity.startsWith("a:")) ? idOf(entity) : null);
  const ids = all.map(accountOf).filter(Boolean), others = found.filter(({ entity }) => !accountOf(entity)), column = funnel.entity === "user" ? "user_id" : "visitor_id";
  const [accounts, came] = await Promise.all([
    ids.length ? ask(site.id, "select id, props, channel, last_seen_at, exists (select 1 from frondsight.sessions s where s.site_id = $1 and s.account_id = a.id) as visited from frondsight.accounts a where site_id = $1 and id = any($2)", [site.id, ids]).then(rows => new Map(rows.map(row => [row.id, row]))) : new Map(),
    others.length ? ask<StepVisit & { who: string }>(site.id, `select o.who, s.id, s.country, s.entry_path as entry, (select f.channel from frondsight.sessions f where f.site_id = $1 and f.${column} = o.who order by f.started_at limit 1) as channel from unnest($2::text[], $3::timestamptz[]) as o(who, at)
      cross join lateral (select * from frondsight.sessions s where s.site_id = $1 and s.${column} = o.who order by s.started_at > o.at, abs(extract(epoch from s.started_at - o.at)) limit 1) s`, [site.id, others.map(({ entity }) => idOf(entity)), others.map(({ times }) => new Date(times[done]))]).then(rows => new Map(rows.map(({ who, ...visit }) => [who, visit]))) : new Map<string, StepVisit>(),
  ]);
  return found.map(entry => {
    const accountId = accountOf(entry.entity), account = accountId ? accounts.get(accountId) : undefined, visit = accountId ? null : came.get(idOf(entry.entity)) ?? null;
    const windowMs = funnel.window_hours * 3_600_000;
    return {
      entity: idOf(entry.entity), accountId, since: new Date(entry.times[step]).toISOString(), deadline: new Date(entry.entered + windowMs).toISOString(), waiting: entry.reached === step + 1 && step < funnel.steps.length - 1 && isWaiting(entry, windowMs, now), wentOn: entry.reached > step + 1, out: entry.reached === step + 1 && !!entry.out,
      lastSeen: account?.last_seen_at?.toISOString() ?? null, props: account?.props ?? {}, channel: (accountId ? account?.channel : visit?.channel) ?? null, visited: accountId ? account?.visited ?? false : !!visit, visit,
    };
  });
}
