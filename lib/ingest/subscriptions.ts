import type { Queryable } from "../core/db.ts";
import { grown, sizeOf, tallyRoom } from "../usage/meter.ts";
import { countSubscriptions, exchangeOf, type Exchange } from "../money/counted.ts";
import { dropEvents, insertEvent } from "./event.ts";
import { nameInTable } from "../payments/theirs.ts";
import { monthsIn } from "../stripe/amounts.ts";
import type { LIFECYCLE } from "./lifecycle.ts";
import type { Props } from "./privacy.ts";

export type Status = "trial" | "active" | "late" | "paused" | "ended";
export interface Subscription {
  id: string; source: "server" | "sync" | "stripe"; accountId: string | null; customerId?: string | null; plan: string | null; status: Status; currency: string;
  /** What it is worth a month while it runs. */
  monthly: number;
  startedAt: Date; trialEndsAt?: Date | null; /** When the customer said no. It can run on until `endsAt`. */ canceledAt?: Date | null; endsAt?: Date | null; endedAt?: Date | null; pausedAt?: Date | null;
  /** Nobody will say that the trial is over, so its end has to be believed. */
  byDates?: boolean;
  props?: Props; lasting?: string[];
  /** Called off and taken back again: both moments of each time, the oldest first. The second one is empty when it had ended in between. Whoever tells of a subscription forgets this, so it is only known here. */
  kept?: (Date | null)[] | null;
}
/** From `at` on it was worth this much a month. Without an amount, a bill has only told that something changed. */
export interface Fact { at: Date; monthly: number | null; plan: string | null; how: "start" | "bill" | "seen" | "planned" }

const DAY = 86_400_000, MONTH = 30.4375 * DAY;
const byTime = (a: Fact, b: Fact) => a.at.getTime() - b.at.getTime();
const same = (a: number, b: number) => Math.abs(a - b) < .005;
/** Two ways to work out one amount can differ by a rounding or by a little tax. */
const close = (a: number, b: number) => Math.abs(a - b) <= .01 * Math.max(a, b);
const later = (a: Date | null | undefined, b: Date) => (a && a > b ? a : b);
/** The first moment it is paid for. */
const paidFrom = (sub: Subscription) => later(sub.trialEndsAt, sub.startedAt);
const runs = (sub: Subscription, at: Date) => (sub.status === "active" || sub.status === "late") && paidFrom(sub) <= at;
const endOf = (sub: Subscription, at: Date) => (sub.status === "ended" ? sub.endedAt ?? at : null);
const tried = (sub: Subscription) => !!sub.trialEndsAt && sub.trialEndsAt > sub.startedAt;
/** What happens within a day after the end of the trial belongs to that end. A bill is made and paid then, or a job over there ends what was called off. */
const dayAfter = (sub: Subscription) => new Date(paidFrom(sub).getTime() + DAY);
/** What it cost after its trial. A free month can come in the middle as well, and what was paid before that one stays. */
const costSince = (sub: Subscription) => (item: Fact) => !!item.monthly && item.at.getTime() >= paidFrom(sub).getTime() - DAY;
const costsNothing = (known: Fact[]) => !known.findLast(item => item.how !== "planned")?.monthly;
/** Whether it cost something from its first day on. Then a "trial" that ends later is free time for somebody who paid before, as Stripe gives it, and wins nobody. */
const paidAtOnce = (first: Date | null | undefined, sub: Subscription) =>
  !!first && !!sub.trialEndsAt && Math.abs(first.getTime() - sub.startedAt.getTime()) < DAY && first.getTime() < sub.trialEndsAt.getTime() - DAY;

/**
 * Whether its trial is over and nobody paid for it yet. A provider calls such a one active from the last moment of the trial on,
 * says an hour later that the card was empty, and gives up after two weeks. Or it tells the end some minutes after that of the
 * trial. Both would look like a trial that won a customer. `paid` is when money first came in after the trial, null when none is
 * here, and nothing where nobody can know.
 */
function unpaid(known: Fact[], sub: Subscription, at: Date, paid: Date | null | undefined): boolean {
  const since = known.filter(costSince(sub));
  if (!tried(sub) || sub.status === "trial" || paid || since.some(item => item.how === "bill")) return false;
  const until = endOf(sub, at) ?? (sub.status === "paused" ? sub.pausedAt : null) ?? at, soon = until < dayAfter(sub);
  // The payment can be on its way. A day later its provider is believed.
  if (sub.status === "active") return soon && paid === null && costsNothing(known);
  // It was followed until here, and has cost nothing since.
  if (known.length && !since.length) return true;
  // In the first period it can only be the first payment that is missing. What a table of your own calls late the first time it is read can be a later one.
  return paid === null ? until.getTime() < paidFrom(sub).getTime() + monthsIn(sub.props?.interval) * MONTH : soon && (sub.status === "ended" || known.length > 0);
}

/** What is known of its worth over time, once this is what it looks like at the moment `at`. For `paid` see `unpaid`. */
export function timeline(known: Fact[], sub: Subscription, at: Date, paid?: Date | null): Fact[] {
  const ended = endOf(sub, at), until = ended ?? at, fact = (when: Date, monthly: number, how: Fact["how"]): Fact => ({ at: when, monthly, plan: sub.plan, how }), free = unpaid(known, sub, at, paid);
  // It costs something from the end of the trial on. When the first payment came days after that, it does so from then on.
  const slow = !!paid && tried(sub) && paid >= dayAfter(sub), from = slow ? paid : paidFrom(sub), since = costSince(sub);
  let past = known.filter(item => item.at <= until && !(since(item) && (free || (paid && item.how === "planned")))).map((item): Fact => (item.how === "planned" ? { ...item, how: "seen" } : item)).sort(byTime);
  const first = past.findLast(item => item.monthly);
  // As long as only its dates are known, the start follows them when somebody corrects one. The plan and the amount it began with stay.
  if (past.every(item => item.how === "start") && !(paid !== undefined && paidAtOnce(first?.at, sub))) {
    // Nobody knows whether one that was already paused when it was first seen was ever paid for.
    const plan = first?.plan ?? sub.plan, began = free ? null : first?.monthly ?? (slow || sub.status === "trial" || sub.status === "paused" ? null : sub.monthly);
    past = [...(paidFrom(sub) > sub.startedAt ? [{ ...fact(sub.startedAt, 0, "start"), plan }] : []), ...(began !== null && sub.status !== "trial" ? [{ ...fact(paidFrom(sub), began, "start"), plan }] : [])].filter(item => item.at < until || (!ended && item.at <= until));
  }
  const last = past.at(-1), before = last?.monthly ?? 0;
  if (ended) {
    // It was paid for after its trial and ended, and nobody had seen it in between.
    const missed = !!paid && !before && !!last && from > last.at && from < ended;
    if (missed) past.push(fact(from, sub.monthly, "seen"));
    if (before > 0 || missed) past.push(fact(ended, 0, "seen"));
  } else {
    const amount = runs(sub, at) && !free ? sub.monthly : 0;
    // A trial that became paid did so when the trial ended, not when somebody looked.
    const when = amount > 0 && !before && last && from > last.at ? from : !amount ? later(sub.pausedAt, last?.at ?? sub.startedAt) : at;
    if (!same(before, amount) || (amount > 0 && last?.plan !== sub.plan)) past.push(fact(when <= at && (!last || when > last.at) ? when : at, amount, "seen"));
    // Where the payment can be seen, it is waited for. Without one, and without a word against it, it began all the same.
    const begins = paid === null ? dayAfter(sub) : from;
    if (((from > at && sub.byDates) || (free && sub.status === "active")) && !(sub.endsAt && sub.endsAt < dayAfter(sub))) past.push(fact(begins, sub.monthly, "planned"));
    if (sub.endsAt && sub.endsAt > at && (amount > 0 || (sub.byDates && sub.endsAt > begins))) past.push(fact(sub.endsAt, 0, "planned"));
  }
  return tidy(past);
}

/** One fact per moment, the last one said, and none that repeats the one before it. */
function tidy(facts: Fact[]): Fact[] {
  const kept: Fact[] = [];
  for (const fact of facts.map((item, index) => ({ item, index })).sort((a, b) => byTime(a.item, b.item) || a.index - b.index).map(entry => entry.item)) {
    if (kept.at(-1)?.at.getTime() === fact.at.getTime()) kept.pop();
    const before = kept.at(-1);
    if (!before || before.monthly === null || fact.monthly === null || !same(before.monthly, fact.monthly) || (fact.monthly > 0 && before.plan !== fact.plan)) kept.push(fact);
  }
  return kept;
}

/**
 * Puts what old bills told together with what is known today. A bill for a whole period has the amount, and one for the rest of
 * a period has the day on which it changed. `changedAt` is when Stripe last spoke of a change, if it did in the last 30 days.
 */
export function settled(facts: Fact[], sub: Subscription, now: Date, changedAt?: Date, paid: Date | null = null): Fact[] {
  if (!facts.some(item => item.how === "bill" && item.monthly !== null)) return tidy(facts.filter(item => item.monthly !== null));
  // All bills are here. Without one after the trial, and without a payment, nobody paid.
  const ended = endOf(sub, now), free = unpaid(facts.filter(item => item.how !== "start"), sub, now, paid), running = runs(sub, now) && !free, planned = facts.filter(item => item.how === "planned" && item.at > now && !(item.monthly && running));
  let next: Fact | null = running ? { at: now, monthly: sub.monthly, plan: sub.plan, how: "bill" } : null;
  const past: Fact[] = [], since = costSince(sub);
  // From the newest to the oldest, so a day without an amount takes the one of the next bill.
  for (const item of facts.filter(item => item.how !== "start" && item.at <= now && (!ended || item.at < ended) && !(since(item) && (free || item.how === "planned"))).sort(byTime).reverse()) {
    // One that names no plan was for the same as the next one, as long as it brought as much.
    const full: Fact | null = item.monthly === null ? next && { ...item, monthly: next.monthly, plan: next.plan } : item.monthly && !item.plan && next && close(item.monthly, next.monthly!) ? { ...item, plan: next.plan } : item;
    if (!full) continue;
    past.unshift(full);
    // An end or a pause says nothing about what was paid before it.
    next = full.monthly || full.how === "bill" ? full : null;
  }
  const kept: Fact[] = [];
  for (const item of past) { const before = kept.at(-1); if (!before || !close(before.monthly!, item.monthly!) || (item.monthly! > 0 && before.plan !== item.plan)) kept.push(item); }
  const last = kept.at(-1);
  if (running && last && (!same(last.monthly!, sub.monthly) || last.plan !== sub.plan)) {
    // Nobody can tell any more when an older change was made. It is put at the last bill, and not at today.
    if (changedAt && changedAt > last.at && changedAt <= now && !close(last.monthly!, sub.monthly)) kept.push({ at: changedAt, monthly: sub.monthly, plan: sub.plan, how: "seen" });
    // The last bill was the one over nothing that a trial begins with.
    else if (!last.monthly && last.at < paidFrom(sub)) kept.push({ at: paidFrom(sub), monthly: sub.monthly, plan: sub.plan, how: "seen" });
    else kept[kept.length - 1] = { ...last, monthly: sub.monthly, plan: sub.plan };
  }
  if (ended && kept.at(-1)?.monthly) kept.push({ at: ended, monthly: 0, plan: sub.plan, how: "seen" });
  if (!ended && !running && kept.at(-1)?.monthly) kept.push({ at: sub.pausedAt && sub.pausedAt > kept.at(-1)!.at ? sub.pausedAt : now, monthly: 0, plan: sub.plan, how: "seen" });
  return tidy([...kept, ...planned]);
}

/** So many times are remembered. Somebody can change their mind every day. */
const TIMES = 20;
/** A cancellation that is no longer there was taken back. It stays on its day. `at` is when it became like this. */
function takenBack(old: { status: Status; canceled_at: Date | null; kept: (Date | null)[] | null } | undefined, sub: Subscription, at: Date): (Date | null)[] | null {
  const kept = old?.kept ?? null;
  if (!old?.canceled_at || sub.canceledAt || sub.status === "ended" || (kept?.length ?? 0) >= 2 * TIMES) return kept;
  return [...kept ?? [], old.canceled_at, old.status === "ended" ? null : later(at, old.canceled_at)];
}
/** Each time has a key of its own, and the first one that of before there could be several. */
const nth = (index: number) => (index ? String(index) : "");
const turnsOf = (id: string, kept: number) => Array.from({ length: kept / 2 + 1 }, (_, index) => [`${id}@no${nth(index)}`, `${id}@kept${nth(index)}`]).flat();

export interface Told { key: string; name: (typeof LIFECYCLE)[number]; at: Date; props: Props }
const rounded = (amount: number) => Math.round(amount * 100) / 100;

/** What happened to it, as events. Funnels, alerts and the page of a customer read those. */
export function toldBy(sub: Subscription, facts: Fact[], now: Date): Told[] {
  const told: Told[] = [], tell = (key: string, name: Told["name"], at: Date, props: Props) => { if (at <= now) told.push({ key: `${sub.id}@${key}`, name, at, props: { ...(sub.customerId ? { customer: sub.customerId } : {}), ...props } }); };
  const plan = (name: string | null): Props => (name ? { plan: name } : {}), length: Props = sub.props?.interval ? { interval: sub.props.interval } : {};
  const given = !!facts[0]?.monthly && paidAtOnce(facts[0].at, sub), trial = !given && tried(sub), kept = sub.kept ?? [], then = (at: Date) => plan(facts.findLast(fact => fact.at <= at && fact.plan)?.plan ?? sub.plan);
  if (trial || (sub.status === "trial" && !given)) tell("trial", "trial_started", sub.startedAt, { ...plan(sub.plan), ...length });
  for (let index = 0; index < kept.length / 2; index++) {
    const no = kept[2 * index], back = kept[2 * index + 1];
    if (no) tell(`no${nth(index)}`, "subscription_canceled", no, then(no));
    if (back) tell(`kept${nth(index)}`, "subscription_kept", back, then(back));
  }
  if (sub.canceledAt && !(sub.endedAt && sub.canceledAt > sub.endedAt)) tell(`no${nth(kept.length / 2)}`, "subscription_canceled", sub.canceledAt, plan(sub.plan));
  let before = 0, best = 0;
  for (const { at, monthly, plan: name } of facts) {
    if (monthly === null) continue;
    const kind = same(before, monthly) ? null : !monthly ? "subscription_ended" : !before ? (best ? "subscription_resumed" : "subscription_started") : monthly > before ? "subscription_upgraded" : "subscription_downgraded";
    if (kind) tell(String(at.getTime()), kind, at, { ...plan(name), ...(monthly ? length : {}), ...(monthly ? { monthly: rounded(monthly) } : {}), ...(before ? { before: rounded(before) } : {}), ...(trial && kind === "subscription_started" ? { trial: true } : {}) });
    before = monthly; best = Math.max(best, monthly);
  }
  return told;
}

const COLUMNS = "id, source, account_id, customer_id, plan, status, currency, monthly, started_at, trial_ends_at, canceled_at, ends_at, ended_at, props, lasting";
/** With what it was worth before it was turned into the currency of the site. Everything that is compared or worked out about a subscription goes by that. */
const READ = `${COLUMNS.replace("currency, monthly", "coalesce(was_currency, currency) as currency, coalesce(was_monthly, monthly) as monthly")}, kept`;
const fromRow = (row: any): Subscription => ({ id: row.id, source: row.source, accountId: row.account_id, customerId: row.customer_id, plan: row.plan, status: row.status, currency: row.currency, monthly: row.monthly, startedAt: row.started_at,
  trialEndsAt: row.trial_ends_at, canceledAt: row.canceled_at, endsAt: row.ends_at, endedAt: row.ended_at, props: row.props, lasting: row.lasting, kept: row.kept, byDates: row.source !== "stripe" });

export async function subscriptionById(db: Queryable, siteId: string, id: string): Promise<Subscription | undefined> {
  const row = (await db.query(`select ${READ} from frondsight.subscriptions where site_id = $1 and id = $2 for update`, [siteId, id])).rows[0];
  return row && fromRow(row);
}
export const factsOf = async (db: Queryable, siteId: string, id: string): Promise<Fact[]> =>
  (await db.query("select at, coalesce(was_monthly, monthly) as monthly, plan, how from frondsight.subscription_changes where site_id = $1 and subscription_id = $2 order by at", [siteId, id])).rows;

/** What it is for was never said before, and now it is. It was for that all along, as long as it brought the same. The events follow with the next `saveSubscription`. */
export async function namePast(db: Queryable, siteId: string, id: string, plan: string, monthly: number) {
  const { rows } = await db.query(`update frondsight.subscription_changes c set plan = $3 where c.site_id = $1 and c.subscription_id = $2 and c.plan is null and (c.monthly = 0 or abs(coalesce(c.was_monthly, c.monthly) - $4) < .005)
    returning ${grown("subscription_changes", "c", "before.subscription_id = c.subscription_id and before.at = c.at")}`, [siteId, id, plan, monthly]);
  tallyRoom(db, rows.reduce((sum, row) => sum + row.grown, 0));
}

/** When money for it first came in after its trial, or null when none is here. Nothing where nobody can know: your own database and your server never say which payment was for what. */
export async function firstPaid(db: Queryable, siteId: string, sub: Subscription): Promise<Date | null | undefined> {
  if (!tried(sub) || !sub.customerId || sub.source === "sync" || sub.source === "server") return undefined;
  if (sub.status === "trial") return null;
  // A provider that counts a trial in whole days can ask for the money some hours before we say that it is over. What is paid when a trial of one day begins is not that.
  const ends = sub.trialEndsAt!.getTime(), since = new Date(Math.max(ends - DAY, (ends + sub.startedAt.getTime()) / 2));
  return (await db.query(`select min(e.ts) as at from frondsight.events e where e.site_id = $1 and e.props ->> 'customer' = $2 and e.source not in ('browser', 'server', 'sync') and e.source = $3 and coalesce(e.was, e.revenue) > 0
    and e.ts >= $4 and $5 = any(string_to_array(e.props ->> 'subscription', ' '))`, [siteId, sub.customerId, sub.source, since, sub.id])).rows[0].at;
}

/** Stores what a subscription is now, and what that says about its past and its future. `at` is when it became like this. Amounts are in the currency that it is paid in. */
export async function saveSubscription(db: Queryable, siteId: string, sub: Subscription, at: Date, now = new Date()) {
  const ours = (source: string) => source === "sync" || source === "server", stored = (await db.query("select id, source, account_id, status, canceled_at, kept from frondsight.subscriptions where site_id = $1 and id = any($2) order by id for update", [siteId, [...new Set([sub.id, nameInTable(sub.id)])]])).rows;
  // Your database told of it before its provider was connected. The provider knows it better, except perhaps whose it is.
  const less = ours(sub.source) ? [] : stored.filter(row => ours(row.source)), old = stored.find(row => row.id === sub.id && !less.includes(row));
  if (less.length) { await dropSubscriptions(db, siteId, less.map(row => row.id)); sub = { ...sub, accountId: sub.accountId ?? less.find(row => row.account_id)?.account_id ?? null }; }
  const by = await exchangeOf(db, siteId, sub.currency, sub.startedAt), worth = by.of(sub.monthly, "month");
  const kept = takenBack(old, sub, at);
  // How it came about is told by its checkout, once.
  const { rows: [written] } = await db.query(
    `insert into frondsight.subscriptions as s (site_id, ${COLUMNS}, was_monthly, was_currency, kept) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
     on conflict (site_id, id) do update set account_id = coalesce(excluded.account_id, s.account_id), customer_id = excluded.customer_id, plan = excluded.plan, status = excluded.status, currency = excluded.currency, monthly = excluded.monthly, was_monthly = excluded.was_monthly, was_currency = excluded.was_currency,
       started_at = excluded.started_at, trial_ends_at = excluded.trial_ends_at, canceled_at = excluded.canceled_at, ends_at = excluded.ends_at, ended_at = excluded.ended_at, props = case when s.props ? 'via' then jsonb_build_object('via', s.props -> 'via') else '{}' end || excluded.props, lasting = excluded.lasting, kept = excluded.kept
     returning account_id, ${grown("subscriptions", "s", "before.id = s.id")}`,
    [siteId, sub.id, sub.source, sub.accountId, sub.customerId ?? null, sub.plan, sub.status, worth.currency, worth.amount, sub.startedAt, sub.trialEndsAt ?? null, sub.canceledAt ?? null, sub.endsAt ?? null, sub.endedAt ?? null, sub.props ?? {}, sub.lasting ?? [], worth.was, worth.wasCurrency, kept]);
  tallyRoom(db, written.grown);
  const known = await factsOf(db, siteId, sub.id);
  // One that was late until now was paid for just now, also where nobody sees the payment.
  const first = await firstPaid(db, siteId, sub), paid = first ?? (sub.status === "active" && (old?.status === "late" || old?.status === "paused") && costsNothing(known) ? at : first);
  await saveFacts(db, siteId, { ...sub, accountId: written.account_id, kept }, known, timeline(known, sub, at, paid), now, by);
  // What did not change in its past was not written again, and may still stand there by another rate.
  if (by.how === "counted") await countSubscriptions(db, siteId, [sub.id], now);
}

/** Money came in for these. One whose trial was over without it costs something only now. */
export async function nowPaid(db: Queryable, siteId: string, ids: string[], now = new Date()) {
  for (const id of ids) {
    const sub = await subscriptionById(db, siteId, id), known = sub && tried(sub) ? await factsOf(db, siteId, id) : [], paid = known.length && costsNothing(known) ? await firstPaid(db, siteId, sub!) : null;
    if (!sub || !paid) continue;
    const by = await exchangeOf(db, siteId, sub.currency, sub.startedAt);
    await saveFacts(db, siteId, sub, known, timeline(known, sub, now, paid), now, by);
    if (by.how === "counted") await countSubscriptions(db, siteId, [id], now);
  }
}

/** Writes what changed in the timeline, and brings the events that tell about it in line. */
export async function saveFacts(db: Queryable, siteId: string, sub: Subscription, known: Fact[], wanted: Fact[], now = new Date(), by?: Exchange) {
  by ??= await exchangeOf(db, siteId, sub.currency, sub.startedAt);
  const worth = ({ monthly }: Fact) => (monthly === null ? null : by!.of(monthly, "month"));
  const has = new Map(known.map(fact => [fact.at.getTime(), fact])), wants = new Set(wanted.map(fact => fact.at.getTime()));
  const gone = known.filter(fact => !wants.has(fact.at.getTime())), changed = wanted.filter(fact => { const old = has.get(fact.at.getTime()); return !old || old.monthly !== fact.monthly || old.plan !== fact.plan || old.how !== fact.how; });
  if (gone.length) await dropFacts(db, "site_id = $1 and subscription_id = $2 and at = any($3)", [siteId, sub.id, gone.map(fact => fact.at)]);
  for (const fact of changed) tallyRoom(db, (await db.query(`insert into frondsight.subscription_changes as c (site_id, subscription_id, at, monthly, plan, how, was_monthly, was_currency) values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (site_id, subscription_id, at) do update set monthly = excluded.monthly, plan = excluded.plan, how = excluded.how, was_monthly = excluded.was_monthly, was_currency = excluded.was_currency returning ${grown("subscription_changes", "c", "before.subscription_id = c.subscription_id and before.at = c.at")}`,
    [siteId, sub.id, fact.at, worth(fact)?.amount ?? null, fact.plan, fact.how, worth(fact)?.was ?? null, worth(fact)?.wasCurrency ?? null])).rows[0].grown);
  const told = toldBy(sub, wanted.map(fact => ({ ...fact, monthly: worth(fact)?.amount ?? null })), now), keys = [...new Set([`${sub.id}@trial`, ...turnsOf(sub.id, sub.kept?.length ?? 0), ...[...known, ...wanted].map(fact => `${sub.id}@${fact.at.getTime()}`)])];
  const written = new Map((await db.query("select dedupe_key, name, ts, props, account_id from frondsight.events where site_id = $1 and dedupe_key = any($2)", [siteId, keys])).rows.map(row => [row.dedupe_key as string, row]));
  const right = (event: Told) => { const row = written.get(event.key); return row && row.name === event.name && row.ts.getTime() === event.at.getTime() && row.account_id === sub.accountId && JSON.stringify(Object.entries(row.props).sort()) === JSON.stringify(Object.entries(event.props).sort()); };
  const fresh = told.filter(event => !right(event)), kept = new Set(told.filter(right).map(event => event.key)), old = [...written.keys()].filter(key => !kept.has(key));
  if (old.length) await dropEvents(db, "site_id = $1 and dedupe_key = any($2)", [siteId, old]);
  for (const event of fresh) await insertEvent(db, { siteId, ts: event.at, name: event.name, source: sub.source, accountId: sub.accountId, props: event.props, dedupe: event.key });
}

/** An end or a start that was known beforehand has come. Nobody will say so again, so it is told now. */
export async function settlePlanned(db: Queryable, siteId: string, now = new Date()): Promise<number> {
  const due = (await db.query("select distinct subscription_id as id from frondsight.subscription_changes where site_id = $1 and how = 'planned' and at <= $2 limit 1000", [siteId, now])).rows;
  for (const { id } of due) {
    const sub = await subscriptionById(db, siteId, id), known = await factsOf(db, siteId, id);
    if (!sub) continue;
    if (sub.byDates && sub.status === "trial" && paidFrom(sub) <= now) sub.status = "active";
    if (sub.endsAt && sub.endsAt <= now) { sub.status = "ended"; sub.endedAt = sub.endsAt; }
    await db.query("update frondsight.subscriptions set status = $3, ended_at = $4 where site_id = $1 and id = $2", [siteId, id, sub.status, sub.endedAt ?? null]);
    await saveFacts(db, siteId, sub, known, known.map((fact): Fact => (fact.how === "planned" && fact.at <= now ? { ...fact, how: "seen" } : fact)), now);
  }
  return due.length;
}

async function dropFacts(db: Queryable, where: string, values: unknown[]): Promise<{ id: string; at: number }[]> {
  const { rows } = await db.query(`delete from frondsight.subscription_changes where ${where} returning subscription_id as id, round(extract(epoch from at) * 1000)::bigint as at, ${sizeOf("subscription_changes")} as bytes`, values);
  tallyRoom(db, -rows.reduce((sum, row) => sum + row.bytes, 0));
  return rows;
}

export async function dropSubscriptions(db: Queryable, siteId: string, ids: string[]) {
  if (!ids.length) return;
  const turns = new Map((await db.query("select id, cardinality(kept) as kept from frondsight.subscriptions where site_id = $1 and id = any($2) and kept is not null", [siteId, ids])).rows.map(row => [row.id as string, row.kept as number]));
  const facts = await dropFacts(db, "site_id = $1 and subscription_id = any($2)", [siteId, ids]);
  await dropEvents(db, "site_id = $1 and dedupe_key = any($2)", [siteId, [...ids.flatMap(id => [`${id}@trial`, ...turnsOf(id, turns.get(id) ?? 0)]), ...facts.map(fact => `${fact.id}@${fact.at}`)]]);
  const { rows } = await db.query(`delete from frondsight.subscriptions where site_id = $1 and id = any($2) returning ${sizeOf("subscriptions")} as bytes`, [siteId, ids]);
  tallyRoom(db, -rows.reduce((sum, row) => sum + row.bytes, 0));
}
