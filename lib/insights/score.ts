import { Params, sql } from "../core/db.ts";
import { plural, type Site } from "../core/sites.ts";
import { ask, askOne, patiently, step as inStep } from "../query/ask.ts";
import { boughtBy, wonBefore } from "../query/attribution.ts";
import { conditionSql, type Step } from "../query/conditions.ts";
import { isActivity } from "../query/filters.ts";
import { stepLabel } from "../query/funnels.ts";
import { isoDate } from "../query/range.ts";
import { chanceOf, learn, lookAt, LOOKS, Looks, MOST_STEPS, NEEDS, sayOf, signsBefore, stepAt, STEPS_FROM, sumOf, WATCHED, type Counted, type Diary, type Learned, type Sign, type Weights } from "./learn.ts";

/**
 * How likely an account that never paid is to pay, from 1 to 5, learned from the site's own accounts. This file reads them and
 * says it in words; how it learns stands in `learn.ts`. It reads one row for each account, with a line for each day it did
 * something, and never the events themselves.
 *
 * Only what an account did counts, and the channel it came by. Not its country, its device or its properties, because nobody
 * should be rated by where they live. Left-out accounts teach nothing and get nothing.
 */
export type ScoreSite = Pick<Site, "id" | "timezone" | "currency" | "short_days" | "account_noun" | "workspace_id">;
/** By itself it is on where accounts are companies or teams. Where people are the accounts, it rates single people, so an admin has to switch it on. */
export const scoreOn = (site: { score?: boolean | null; own_accounts?: boolean }): boolean => site.score ?? site.own_accounts === true;

/** The words for the steps 1 to 5. */
export const STEP_NAMES = ["Unlikely", "Less likely", "Possible", "Likely", "Very likely"] as const;
export const stepName = (score: number) => STEP_NAMES[score - 1];

/** Pages that show prices, in the languages that `lib/query/suggest.ts` knows them in too. */
export const PRICES = "^/([a-z]{2}/)?(pricing|prices|price|plans|priser|paket|preise|tarifs|precios)/?$";
const DAY = 86_400_000, BEGAN = "coalesce(a.created_at, a.first_seen_at)";
/** So many accounts are plenty to learn from, and they are read in a few seconds. */
const MOST = 50_000, AT_ONCE = 2_000;

/** When an account paid first, or first had a subscription that costs something: the moment it became a customer, as on Revenue. In any currency. */
const paidSql = (site: Pick<Site, "short_days">, siteId: string, account: string) => `least(
  (select min(e.ts) from frondsight.events e where e.site_id = ${siteId} and e.account_id = ${account} and e.revenue > 0),
  (select min(c.at) from frondsight.subscriptions b join frondsight.subscription_changes c on c.site_id = b.site_id and c.subscription_id = b.id
    where b.site_id = ${siteId} and b.account_id = ${account} and c.monthly > 0 and c.how <> 'planned' and c.at <= now() and not coalesce(b.status = 'ended' and b.ended_at < c.at + interval '${Math.trunc(site.short_days)} days', false)))`;
/**
 * The step of an account as SQL, for a list or an order. The night takes it from whoever paid, and this does so from the
 * moment of the payment on. `a` is the alias of the accounts.
 */
export const scoreSql = (site: Pick<Site, "short_days">, alias = "a") => `(case when ${alias}.score is not null and not ${alias}.excluded and ${paidSql(site, `${alias}.site_id`, `${alias}.id`)} is null then ${alias}.score end)`;

type Read = Diary & { score: number | null; why: string[] | null; excluded: boolean; began: Date | null };
/** The diaries of these accounts up to the beginning of `day`, by the clock of the site. For whoever paid it ends with the payment, or is empty when nobody learns from it. */
export function diaries(site: ScoreSite, ids: string[], steps: Step[], day: string, learning: boolean): Promise<Read[]> {
  const params = new Params(), id = params.add(site.id), who = params.add(ids), zone = params.add(site.timezone), today = `${params.add(day)}::date`, lived = (at: string) => `(${at} at time zone ${zone})::date - s.born`;
  const did = [`e.name = '$pageview' and e.path ~* ${params.add(PRICES)}`, ...steps.map(step => conditionSql(step, params))].map((test, bit) => `case when ${test} then ${1 << bit} else 0 end`).join(" | ");
  return ask<Read>(site.id, `
    with chosen as materialized (select a.id, a.channel, a.score, a.score_why, a.excluded, ${BEGAN} as began, (${BEGAN} at time zone ${zone})::date as born from frondsight.accounts a where a.site_id = ${id} and a.id = any(${who}))
    select s.id, s.channel, s.score, s.score_why as why, s.excluded, s.began, ${today} - s.born as age, ${lived("p.at")} as paid,
      coalesce(d.days, '{}') as days, coalesce(d.events, '{}') as events, coalesce(d.did, '{}') as did, coalesce(u.people, '{}') as people
    from chosen s
      left join lateral (select ${paidSql(site, id, "s.id")} as at) p on true
      left join lateral (select array_agg(x.day order by x.day) as days, array_agg(x.events order by x.day) as events, array_agg(x.did order by x.day) as did from (
        select ${lived("e.ts")} as day, (count(*) filter (where e.source in ('browser', 'server', 'sync') and ${isActivity("e")}))::int as events, bit_or(${did}) as did
        from frondsight.events e where e.site_id = ${id} and e.account_id = s.id and e.ts < least(p.at, ${today}::timestamp at time zone ${zone}) group by 1) x where x.events > 0 or x.did > 0) d on not s.excluded${learning ? "" : " and p.at is null"}
      left join lateral (select array_agg(x.day) as people from (select ${lived("n.first_seen_at")} as day from frondsight.users n where n.site_id = ${id} and n.account_id = s.id and n.first_seen_at is not null order by n.first_seen_at limit 10) x) u on not s.excluded${learning ? "" : " and p.at is null"}`, params.values);
}

/** Since when it is known what accounts do. What happened before the first event was there to be counted looks like nothing, and is not. */
async function watchedSince(siteId: string): Promise<Date | null> {
  const first = (sources: string) => askOne<{ ts: Date }>(siteId, `select ts from frondsight.events where site_id = $1 and source in (${sources}) order by ts limit 1`, [siteId]);
  return ((await first("'browser', 'server'")) ?? (await first("'sync'")))?.ts ?? null;
}
/** The steps of the main funnel: the first one that is not switched off. */
export async function mainSteps(siteId: string): Promise<Step[]> {
  const steps = (await askOne<{ steps: Step[] }>(siteId, "select steps from frondsight.funnels where site_id = $1 and off_at is null order by position, created_at limit 1", [siteId]))?.steps ?? [];
  // A step that was saved by an older version and cannot be asked for any more is no reason to give no score at all.
  return steps.filter(step => { try { conditionSql(step, new Params()); return true; } catch { return false; } }).slice(0, MOST_STEPS);
}

/**
 * Learns from accounts that began 30 to 400 days ago, 50,000 of them at most. Null when there was not enough time to read
 * them: then what was learned before still holds, because "too few" would be wrong. `knew` is whether there was a score before.
 */
export async function learnFrom(site: ScoreSite, { now = new Date(), forMs = 15_000, signal, knew = false }: { now?: Date; forMs?: number; signal?: AbortSignal; knew?: boolean } = {}): Promise<Learned | null> {
  const until = performance.now() + forMs, day = isoDate(now, site.timezone), over = () => signal?.aborted || performance.now() > until;
  return patiently(async () => {
    const [since, steps] = await Promise.all([watchedSince(site.id), mainSteps(site.id)]);
    // By a number made from the id, so that whoever is read first is not the oldest, the newest or the one with the most to tell.
    const ids = since ? await ask<{ id: string; quarter: number }>(site.id, `
      select id, (ntile(4) over (order by began, id) - 1)::int as quarter from (select a.id, ${BEGAN} as began from frondsight.accounts a
        where a.site_id = $1 and not a.excluded and ${BEGAN} >= greatest($2::timestamptz, $3::timestamptz) and ${BEGAN} < $4 order by hashtextextended(a.id, 0) limit ${MOST}) x order by hashtextextended(id, 0)`,
      [site.id, since, new Date(now.getTime() - 400 * DAY), new Date(now.getTime() - WATCHED * DAY)]) : [], looks = new Looks(ids.length);
    let at = 0;
    for (; at < ids.length && !over(); at += AT_ONCE) {
      const some = ids.slice(at, at + AT_ONCE), quarters = new Map(some.map(({ id, quarter }) => [id, quarter]));
      for (const diary of await diaries(site, some.map(({ id }) => id), steps, day, true)) if (!diary.excluded) looks.add(diary, quarters.get(diary.id)!);
    }
    const learned = learn(looks, steps, { day, since: (since ?? now).toISOString() }, knew);
    return at < ids.length && learned.kind !== "known" ? null : learned;
  }, forMs + 10_000);
}

/** The three signs that count most, for and against. `-` before an id says that the account has not got it. */
const why = (signs: Sign[], bits: number, channel: string | null) => signs.map(sign => ({ says: sayOf(sign, bits, channel), id: sign.kind === "channel" || (bits >>> sign.bit!) & 1 ? sign.id : `-${sign.id}` }))
  .filter(({ says }) => says !== 0).sort((a, b) => Math.abs(b.says) - Math.abs(a.says)).slice(0, 3).map(({ id }) => id);

export interface Scored { /** Where to go on, or null when all are done. */ after: string | null; read: number; changed: number; /** Accounts that came up to step 5, with their signs. */ risen: { id: string; signs: string[] }[] }
/**
 * Gives the next accounts their step, by what they did up to the last midnight, and writes only those that change. An account
 * that paid, that was left out, that began today or before anything was known of it has none, and neither has one of an age
 * about which nothing was learned yet. Call it until `after` is null.
 */
export async function scoreSome(site: ScoreSite, weights: Weights, { after = "", limit = AT_ONCE, now = new Date() }: { after?: string; limit?: number; now?: Date } = {}): Promise<Scored> {
  const ids = (await patiently(() => ask<{ id: string }>(site.id, "select a.id from frondsight.accounts a where a.site_id = $1 and a.id > $2 and (not a.excluded or a.score is not null) order by a.id limit $3", [site.id, after, limit]))).map(({ id }) => id);
  if (!ids.length) return { after: null, read: 0, changed: 0, risen: [] };
  const steps: Step[] = [], signs = weights.signs.map(sign => (sign.step ? { ...sign, bit: steps.push(sign.step) - 1 } : sign)), since = new Date(weights.since);
  const rows = (await patiently(() => diaries(site, ids, steps, isoDate(now, site.timezone), false))).map(row => {
    const look = lookAt(row.age), known = !row.excluded && row.paid === null && row.began !== null && row.began >= since && look >= 0, bits = known ? signsBefore(row, row.age) : 0, chance = known ? chanceOf(weights, look, sumOf(signs, bits, row.channel)) : null;
    return { id: row.id, was: row, score: chance === null ? null : stepAt(chance), why: chance === null ? null : why(signs, bits, row.channel) };
  });
  const changed = rows.filter(({ was, score, why }) => was.score !== score || JSON.stringify(was.why) !== JSON.stringify(why)).sort((a, b) => (a.id < b.id ? -1 : 1));
  // In the order of their ids, as visits do that note when an account was seen, so that neither waits for the other in a circle.
  if (changed.length) await inStep(site.id, async db => {
    await db.query("select 1 from frondsight.accounts where site_id = $1 and id = any($2) order by id for update", [site.id, changed.map(({ id }) => id)]);
    await db.query(`update frondsight.accounts a set score = x.score, score_why = x.why::jsonb from unnest($2::text[], $3::smallint[], $4::text[]) as x(id, score, why) where a.site_id = $1 and a.id = x.id and (x.score is null or not a.excluded)`,
      [site.id, changed.map(({ id }) => id), changed.map(({ score }) => score), changed.map(({ why }) => (why ? JSON.stringify(why) : null))]);
  });
  return { after: ids.length < limit ? null : ids[ids.length - 1], read: rows.length, changed: changed.length, risen: changed.filter(({ was, score }) => score === 5 && was.score !== 5).map(({ id, why }) => ({ id, signs: why! })) };
}
/** For when it is switched off, or no longer better than chance: nobody keeps a figure that is not true any more. */
export const forgetScores = async (siteId: string) => { await sql("update frondsight.accounts set score = null, score_why = null where site_id = $1 and (score is not null or score_why is not null)", [siteId]); };

const sides: Record<Exclude<Sign["kind"], "step" | "channel">, (n: number) => [has: string, lacks: string]> = {
  days: n => [`Came on ${n} days or more`, `Came on fewer than ${n} days`], people: n => [`Has ${n} people or more`, `Has fewer than ${n} people`], events: n => [`Did ${n} things or more in the first 7 days`, `Did fewer than ${n} things in the first 7 days`],
  lately: n => (n === 1 ? ["Was here in the last 7 days", "Was not here in the last 7 days"] : [`Was here on ${n} of the last 7 days or more`, `Was here on fewer than ${n} of the last 7 days`]),
  prices: n => (n === 1 ? ["Looked at the prices", "Has not looked at the prices"] : [`Looked at the prices on ${n} days or more`, `Looked at the prices on fewer than ${n} days`]),
};
/** The signs from `score_why` in words, and whether each speaks for paying. They say what goes together with paying, never that it is the reason. */
export function signsOf(weights: Pick<Weights, "signs">, ids: string[] | null): { text: string; up: boolean }[] {
  return (ids ?? []).flatMap(id => {
    const lacks = id.startsWith("-"), sign = weights.signs.find(one => one.id === (lacks ? id.slice(1) : id));
    // The signs can have been learned anew since this account was looked at.
    if (!sign) return [];
    const [has, not] = sign.kind === "step" ? [stepLabel(sign.step!), `Not yet: ${stepLabel(sign.step!)}`] : sign.kind === "channel" ? [`Came by ${sign.channel}`, ""] : sides[sign.kind](sign.least!);
    return [{ text: lacks ? `${not}, as ${100 - sign.paid} of 100 who paid and ${100 - sign.others} of 100 others.` : `${has}, as ${sign.paid} of 100 who paid did and ${sign.others} of 100 others.`, up: (lacks ? sign.lacks : sign.has) > 0 }];
  });
}
const many = (n: number) => n.toLocaleString("en-US");
/** What stands there instead of a figure. */
export function noScoreText(learned: Counted & { kind: "few" | "same" }, noun: string): string {
  if (learned.kind === "same") return `What ${plural(noun)} do here does not tell who will pay, so none gets a figure.`;
  return `This begins with ${NEEDS.customers} customers and ${NEEDS.others} ${plural(noun)} that did not pay. There are ${many(learned.customers)} and ${many(learned.others)}.${learned.atOnce ? ` ${many(learned.atOnce)} more paid on the day they began, when there was nothing to go by yet.` : ""}`;
}
export const OFF_TEXT = "Switched off in Settings.";
/** How good it is: what became of the highest and of the lowest step that it gave to accounts it had not seen. */
export function triedText({ tried }: Pick<Weights, "tried">, noun: string): string {
  const all = tried.map((step, i) => ({ ...step, name: STEP_NAMES[i].toLowerCase() })).filter(({ said }) => said > 0), enough = all.filter(({ said }) => said >= 5), told = enough.length > 1 ? enough : all, best = told[told.length - 1], least = told[0];
  const say = ({ said, name, paid }: typeof best) => `of ${many(said)} it called ${name} ${paid ? many(paid) : "none"}`;
  return `Tried on ${plural(noun)} it had not seen: ${say(best)} paid within 30 days${least === best ? "" : `, ${say(least)}`}.`;
}

/** What a customer brings in the first year, refunds taken off. Null below ten who became one at least a year ago. */
export async function firstYear(site: Site, now = new Date()): Promise<number | null> {
  const until = now.getTime() - 365 * DAY, won = [...(await wonBefore(site, now))].filter(([, at]) => at < until && at >= until - 730 * DAY).sort((a, b) => b[1] - a[1]).slice(0, 2_000);
  if (won.length < 10) return null;
  let sum = 0;
  for (const { won: at, payments } of (await boughtBy(site, won.map(([who]) => who), now)).values()) for (const payment of payments) if (payment.at < at + 365 * DAY) sum += payment.revenue;
  return sum / won.length;
}
/** Two digits, because more would be a promise: 1,234 is about 1,200. */
export const about = (amount: number): number => { if (!(amount > 0)) return 0; const size = 10 ** (Math.floor(Math.log10(amount)) - 1); return Number((Math.round(amount / size) * size).toPrecision(2)); };
/** What an account at this step could bring in its first year: the share that paid at this step, times what a customer brings. Null while nobody knows. */
export function couldBring(weights: Pick<Weights, "tried">, score: number, year: number | null): number | null {
  if (year === null || !(year > 0)) return null;
  // Ten accounts from the middle of the step stand beside those that were tried, so that two of three do not make two thirds.
  const { said, paid } = weights.tried[score - 1], middle = ((STEPS_FROM[score - 2] ?? 0) + (STEPS_FROM[score - 1] ?? 1)) / 2;
  return about(((paid + 10 * middle) / (said + 10)) * year);
}
