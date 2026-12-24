import { countSome } from "../money/counted.ts";
import { createHmac } from "node:crypto";
import { one, type Queryable } from "../core/db.ts";
import { decrypt, safeEqual } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { touchAccount } from "../ingest/identity.ts";
import { hasOrders, isUnknown, nameCharge, numbersIn, orderLike, orderOf, rowsOf, type Through } from "../payments/charge.ts";
import { numberOf } from "../payments/common.ts";
import { keep as keepTold } from "../payments/keep.ts";
import { dropAlone, leaveOut, oneBuyer, standsIn } from "../payments/owner.ts";
import { nothing } from "../payments/types.ts";
import { dropEvents, insertEvent, tallyEvents, toCount } from "../ingest/event.ts";
import { signal } from "../ingest/signals.ts";
import { countUsage, grown, refusal, storing, tally, tallyRoom } from "../usage/meter.ts";
import { fromMinor, listOf, timeOf, toMinor } from "./amounts.ts";
import { idOf, ownerOf, viaOf } from "./owner.ts";
import { belongs, billed, billOf, drop, free, inParts, nearest, ofInvoice, ofPayment, pieceOf, reopen, take, takeOut, waitingFor, type Row } from "./parts.ts";
import { beganFree, follow, judge, REASONS, subscriptionOf } from "./reasons.ts";

export function verifyStripe(body: string, header: string | null, secret: string, now = Date.now()): boolean {
  const parts = (header || "").slice(0, 2_000).split(",").map(part => part.trim().split("="));
  const time = parts.find(([key]) => key === "t")?.[1];
  if (!time || !/^\d{1,12}$/.test(time) || Math.abs(now / 1000 - Number(time)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${time}.${body}`).digest("hex");
  return parts.some(([key, value]) => key === "v1" && !!value && safeEqual(value, expected));
}

const cents = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) ? value : 0);
export const currencyOf = (object: any) => (typeof object?.currency === "string" && /^[A-Za-z]{3}$/.test(object.currency) ? object.currency.toUpperCase() as string : null);
/** Far more than Stripe takes in one go, and still less than a column can hold. */
const MOST = 1e12;
/** An invoice from Stripe names a handful of its payments. Whoever signs their own webhooks can name thousands. */
const PARTS = 100;

export interface Money { key: string; name: "invoice_paid" | "checkout_paid" | "payment_received" | "refund"; minor: number; at: Date; /** The payment in Stripe that brought it, or that it went back to. */ payment: string | null; /** A bank took it back. */ dispute?: boolean; /** How much of the payment had gone back in all after this one, when only a message says so. */ total?: number;
  /** The invoice that it was for, when only messages say so. See parts.ts. */ invoice?: string | null; /** Nobody has said that the payment and the invoice belong together. */ guess?: boolean }

/** Which days have no room for more, on a hosted install, and what happens to the money of such a day. It was asked beforehand, because whoever has one connection to the database in hand must not wait for a second one. */
export interface Room { full(at: Date): boolean; leave(item: Money): void }
/** The day in UTC, by which everything is counted. */
export const dayOf = (at: Date) => at.toISOString().slice(0, 10);
/** Which of these days are full. */
export async function fullDays(site: Site, times: Date[]): Promise<Set<string>> {
  const full = new Set<string>();
  for (const [day, at] of new Map(times.map(at => [dayOf(at), at]))) if ((await refusal(site, "payments", at))?.reason === "full") full.add(day);
  return full;
}

/** What a paid invoice brought in. It can be paid in parts, and then each part is money of its own day. */
export function invoiceMoney(invoice: any, id: string, at: Date): Money[] {
  const total = cents(invoice.amount_paid), paidAt = timeOf(invoice.status_transitions?.paid_at) ?? at;
  if (total <= 0) return [];
  const parts = listOf(invoice.payments?.data).slice(0, PARTS).filter(part => part.status === "paid" && cents(part.amount_paid) > 0)
    .map(part => ({ payment: idOf(part.payment?.payment_intent) ?? idOf(part.payment?.charge), minor: cents(part.amount_paid), at: timeOf(part.status_transitions?.paid_at) ?? paidAt }));
  return parts.length > 1 ? inParts(id, total, parts) : [{ name: "invoice_paid", key: id, minor: total, at: paidAt, payment: parts[0]?.payment ?? idOf(invoice.payment_intent) ?? idOf(invoice.charge) }];
}

const checkoutMoney = (session: any, id: string, at: Date): Money[] =>
  // The first payment of a subscription arrives as an invoice, so its checkout only tells who paid.
  session.mode === "payment" && session.payment_status === "paid" && cents(session.amount_total) > 0 && !session.invoice ? [{ name: "checkout_paid", key: id, minor: cents(session.amount_total), at, payment: idOf(session.payment_intent) }] : [];

interface How {
  /** It was read from Stripe itself, which knows more than a webhook tells. */
  sure?: boolean;
  /** It stands in a list of the past, and those begin with the newest. What each payment was is said at the end, when all of them are here. */
  past?: boolean;
  /** Everything from before is here. */
  whole?: boolean;
  room?: Room;
}
/** The money that came in with a charge. Whatever goes back is told together with the charge that it went back to. */
function cameIn(charge: any, currency: string): Parameters<typeof orderLike>[2] | undefined {
  const at = timeOf(charge.created), minor = cents(charge.amount_captured ?? charge.amount);
  return at && minor > 0 ? { amount: fromMinor(minor, currency), currency, at } : undefined;
}
const unique = (values: unknown[]) => [...new Set(values.filter((value): value is string => typeof value === "string"))];
/** Every number that an object has for the payment that it is about. */
const numbersOn = (object: any, ...more: unknown[]) => numbersIn(...more, ...[object, object?.payment_intent, object?.latest_charge, object?.charge, object?.charges?.data?.[0]].map(idOf));
/**
 * The order of a shop that this payment is the money of. It says more about it, so it counts, and what Stripe told makes way. Of
 * one that nobody knows a number of, only the amount and the moment can say so, and those are given in `like`.
 */
async function orderFor(db: Queryable, site: Site, numbers: string[], customer: string | null, room?: Room, like?: Parameters<typeof orderLike>[2]): Promise<Through | undefined> {
  if (!numbers.length || !(await hasOrders(db, site.id))) return undefined;
  const look = async () => await orderOf(db, site.id, numbers) ?? (like && await orderLike(db, site.id, like)), first = await look();
  if (!first) return undefined;
  // The shop can be telling of it at this moment as well.
  await oneAtATime(db, site.id, first.provider);
  const order = await look();
  if (!order) return undefined;
  const alike = isUnknown(order.props.charge);
  if (alike || (order.props.charge !== numbers[0] && numbers[0].startsWith("pi_"))) await nameCharge(db, site.id, order, numbers[0], alike || !!order.props.guess);
  const rows = await rowsOf(db, site.id, numbers);
  if (rows.length) await dropEvents(db, "site_id = $1 and dedupe_key = any($2)", [site.id, rows.map(row => row.key)]);
  for (const row of rows) if (row.props.dispute) await takenBack(db, site, order, { id: row.key.slice(3), at: row.at, amount: -row.amount, currency: row.currency, state: "lost" }, room);
  // Where the two only look like the same money, nobody knows who paid. So whoever is left with nothing goes.
  if (order.props.guess) await dropAlone(db, site.id, unique(rows.map(row => row.props.customer)), unique(rows.map(row => (standsIn(row.account, (row.props.customer as string | undefined) ?? null) ? row.account : null))));
  else if (customer) await oneBuyer(db, site.id, { customer: (order.props.customer as string | undefined) ?? null, account: order.account }, { customer });
  return order;
}
/**
 * What does not count here goes, with all that is here of it, and gives back whose it was. When it is the money of an order that
 * a shop told of, the order hears which payment it was all the same, and stays.
 */
export async function leaveAlone(db: Queryable, site: Site, object: any, key: string, payments: string[], room?: Room): Promise<Row[]> {
  return (await orderFor(db, site, numbersOn(object, ...payments), idOf(object.customer), room)) ? [] : takeOut(db, site.id, key, payments);
}
/** A shop never hears that a bank took the money of an order back. Only Stripe tells it, and it is taken off from the order. */
const takenBack = (db: Queryable, site: Site, { provider, key }: Through, { id, at, amount, currency, state }: { id: string; at: Date; amount: number; currency: string; state: "won" | "lost" }, room?: Room) =>
  keepTold(db, site, provider, { ...nothing(), disputes: [{ id, at, amount, currency, payment: numberOf(provider, key), customer: null, state, test: false }] }, { sure: true, room: room && { full: room.full, leave: item => room.leave({ key: id, name: "refund", minor: -toMinor(amount, currency), at: item.at, payment: null, dispute: true }) } });

/** What a checkout says about how a subscription came about stays with the subscription. */
async function cameBy(db: Queryable, siteId: string, subscription: string, via: string) {
  const { rows } = await db.query(`update frondsight.subscriptions s set props = s.props || jsonb_build_object('via', $3::text) where s.site_id = $1 and s.id = $2 and s.props ->> 'via' is distinct from $3 returning ${grown("subscriptions", "s", "before.id = s.id")}`, [siteId, subscription, via]);
  tallyRoom(db, rows.reduce((sum, row) => sum + row.grown, 0));
}

/** Writes payments down under the ids that Stripe gave them. */
async function keep(db: Queryable, site: Site, object: any, customer: string | null, money: Money[], at: Date, { sure = false, past = false, whole = false, room }: How): Promise<"recorded" | "linked" | "ignored" | "refused"> {
  const list = money.filter(item => Math.abs(item.minor) < MOST), currency = currencyOf(object), said = REASONS.get(object.billing_reason), subscription = said ? subscriptionOf(object) : null;
  const keys = list.map(({ key }) => `st:${key}`), payments = list.flatMap(item => item.payment ?? []), what = list[0]?.name, bills = what === "invoice_paid" || what === "checkout_paid";
  // A trial and a free month begin with an invoice over nothing. That makes a customer as well, and the first payment after it is a new one.
  const begins = !list.length && said === "new" && !!customer && !!subscription;
  // Whoever left a payment out for good meant the money, under whichever name it comes by again, and what goes back of it.
  const numbers = numbersOn(object, ...payments), names = [...new Set([...keys, ...[...payments, ...numbers].map(id => `st:${id}`), ...list.flatMap(item => (item.invoice ? [`st:${item.invoice}`] : []))])];
  // Without a key Stripe can tell of money that went back and never of the payment, because that was made before anybody listened.
  const like = !currency ? undefined : what === "payment_received" && list.length === 1 ? { amount: fromMinor(list[0].minor, currency), currency, at: list[0].at } : what === "refund" && (await rowsOf(db, site.id, numbers)).every(row => row.name === "refund") ? cameIn(object, currency) : undefined;
  if (await orderFor(db, site, numbers, customer, room, like)) return "ignored";
  const owner = await ownerOf(db, site, object, { customer, at, pays: begins || (list.length > 0 && !!currency), keys: names, payment: list[0]?.payment, bill: subscription, past });
  if (!owner) {
    // The next one who tells of the same money can leave out whose it is, or which invoice it was for.
    if (currency && (bills || what === "payment_received")) await leaveOut(db, site.id, names);
    return "ignored";
  }
  // Two bills of one customer can be told of at the same moment, and which of them was the first is only known with both.
  if (customer && said && !past) await oneAtATime(db, site.id, customer);
  if (begins && owner.accountId) {
    await touchAccount(db, site.id, { id: owner.accountId, trusted: true, user: owner.user });
    // What was paid after it can have been told of before it.
    if (!past) { await beganFree(db, site.id, customer!, subscription!); await follow(db, site.id, await judge(db, site.id, [customer!], whole)); }
    return "linked";
  }
  const via = viaOf(object);
  // The money of a subscription comes with its invoice, and that knows nothing of the link.
  if (via && !list.length && idOf(object.subscription)) await cameBy(db, site.id, `st:${idOf(object.subscription)}`, via);
  if (!list.length || !currency) return owner.named ? "linked" : "ignored";
  const { accountId } = owner, bill = what === "invoice_paid" ? subscription : null;
  // Reading everything once more begins with Stripe's own word. What was found out before stays until the end, or it would say something else in between.
  const reason = said && past && bill && said !== "new" && (await db.query("select 1 from frondsight.events where site_id = $1 and dedupe_key = $2 and props ->> 'reason' = 'new'", [site.id, `st:${list[0].key}`])).rowCount ? "new" : said;
  // The same money may stand here as a payment that nobody could place yet. It turns into this one, so whoever was told of it is not told again, and it needs no more room.
  const here = async () => new Set((await db.query("select dedupe_key as key from frondsight.events where site_id = $1 and dedupe_key = any($2)", [site.id, keys])).rows.map(row => row.key as string)), turned = new Set<string>(), wrong: Row[] = [];
  let moved = false;
  if (bills) for (const { key, payment } of list) for (const row of payment ? await ofPayment(db, site.id, payment) : []) {
    if (row.name !== "payment_received") { if (row.props.guess && billOf(row) !== list[0].key) wrong.push(row); continue; }
    moved = true;
    if ((await here()).has(`st:${key}`)) { await drop(db, site.id, row); continue; }
    await db.query("update frondsight.events set dedupe_key = $3, user_id = coalesce(user_id, $4) where site_id = $1 and id = $2", [site.id, row.id, `st:${key}`, owner.userId]); turned.add(key);
  }
  const tight = moved ? [] : list.filter(item => room?.full(item.at)), known = tight.length ? await here() : new Set<string>();
  // An invoice that is there already is put right with all its parts, or its sum would shrink.
  const out = new Set(known.size && what === "invoice_paid" ? [] : tight.filter(item => !known.has(`st:${item.key}`)));
  for (const item of out) room!.leave(item);
  if (out.size === list.length) return "refused";
  // What went back says what its payment said. One that was here first gets that from `follow`, once the payment has come.
  const { customer: whose = customer, reason: why = reason, subscription: of = bill } = what === "refund" && payments.length ? (await db.query("select props from frondsight.events where site_id = $1 and source = 'stripe' and name <> 'refund' and props ->> 'payment' = $2 limit 1", [site.id, payments[0]])).rows[0]?.props ?? {} : {};
  // What messages had put together of this invoice. Stripe itself knows better in which parts it was paid, and by which payments.
  const before = sure && what === "invoice_paid" ? await ofInvoice(db, site.id, list[0].key) : [], touched = [...payments];
  let stored = false;
  for (const { key, name, minor, at: ts, payment, dispute, total, invoice, guess } of list.filter(item => !out.has(item))) {
    const props = { ...(whose ? { customer: whose } : {}), ...(payment ? { payment } : {}), ...(why ? { reason: why } : {}), ...(of ? { subscription: of } : {}), ...(dispute ? { dispute } : {}), ...(total ? { total: fromMinor(total, currency) } : {}), ...(invoice ? { invoice } : {}), ...(guess ? { guess } : {}), ...(via && name !== "refund" ? { via } : {}) };
    if (await insertEvent(db, { siteId: site.id, ts, name, source: "stripe", accountId, userId: owner.userId, revenue: fromMinor(minor, currency), currency, props, dedupe: `st:${key}` }, sure || turned.has(key))) stored = true;
  }
  for (const row of before) if (!keys.includes(row.key)) await drop(db, site.id, row);
  for (const row of wrong) touched.push(...await reopen(db, site.id, row));
  for (const row of before) if (row.props.guess && !payments.includes(String(row.props.payment))) touched.push(...await free(db, site.id, row));
  if (stored && accountId) await touchAccount(db, site.id, { id: accountId, trusted: true, user: owner.user });
  // The past ends with both of these, for all of it at once.
  if (!past || what === "refund") await follow(db, site.id, [...touched, ...(bill && customer && !past ? await judge(db, site.id, [customer], whole) : [])]);
  return "recorded";
}

export async function saveInvoice(db: Queryable, site: Site, invoice: any, how: Omit<How, "sure"> = {}) {
  const id = idOf(invoice), at = timeOf(invoice?.created) ?? new Date();
  if (id) await keep(db, site, invoice, idOf(invoice.customer), invoiceMoney(invoice, id, at), at, { ...how, sure: true });
}
export async function saveCheckout(db: Queryable, site: Site, session: any, at?: Date | null, how: Omit<How, "sure"> = {}) {
  const id = idOf(session), when = at ?? timeOf(session?.created) ?? new Date();
  if (id) await keep(db, site, session, idOf(session.customer), checkoutMoney(session, id, when), when, { ...how, sure: true });
}

/** Money that came in through a form of your own, without an invoice or a checkout. For those two, the charge only knows the exact time. */
export async function saveCharge(db: Queryable, site: Site, charge: any, how: Omit<How, "sure"> = {}) {
  const id = idOf(charge), payment = idOf(charge?.payment_intent) ?? id, at = timeOf(charge?.created), minor = cents(charge?.amount_captured ?? charge?.amount);
  if (!id || !payment || !at || charge.status !== "succeeded" || charge.captured === false || minor <= 0 || charge.invoice) return;
  const customer = idOf(charge.customer), currency = currencyOf(charge);
  if (await orderFor(db, site, numbersOn(charge), customer, how.room)) return;
  const rows = await ofPayment(db, site.id, payment), known = rows.find(row => row.name !== "payment_received"), alone = rows.find(row => row.name === "payment_received");
  // A webhook can have told of its invoice already, without saying which payment that was. The past brings every invoice with all of them.
  const bill = known || alone || how.past || !currency ? undefined : await nearest(db, site.id, "invoice_paid", { customer, minor, currency, at });
  if (bill) { await take(db, site.id, bill, payment); await follow(db, site.id, [payment]); }
  else if (!known) await keep(db, site, charge, customer, [{ key: payment, name: "payment_received", minor, at, payment, invoice: alone?.props.invoice as string | undefined }], at, { ...how, sure: true });
  else if (known.name === "checkout_paid" && known.at.getTime() !== at.getTime()) {
    tallyEvents(db, (await db.query(`update frondsight.events e set ts = $3 where e.site_id = $1 and e.id = $2 ${toCount("e", true)}`, [site.id, known.id, at])).rows);
    // Another day can have another rate, for what went back of it as well.
    if (site.convert) { await countSome(db, site.id, [known.id]); await follow(db, site.id, [payment]); }
  }
}

const CALLED_OFF = new Set(["failed", "canceled"]);
/** Two refunds of one payment can arrive at the same moment, and the second has to see the first. */
const oneAtATime = (db: Queryable, siteId: string, id: string | null) => db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${siteId} ${id}`]);

/**
 * Refunds of one payment, as they stand now: all of them, or the ones that are new. A refund that failed or was called back leaves
 * again. With `some`, only some of the products count here, and nothing goes back of a payment that is not here.
 */
export async function saveRefunds(db: Queryable, site: Site, refunds: any[], { past, room, some = false }: Omit<How, "sure" | "whole"> & { some?: boolean } = {}) {
  const charge = refunds.find(refund => refund.charge && typeof refund.charge === "object")?.charge, payment = idOf(refunds[0]?.payment_intent) ?? idOf(refunds[0]?.charge);
  if (!payment) return;
  const list = refunds.flatMap((refund): Money[] => { const id = idOf(refund); return id && cents(refund.amount) > 0 && !CALLED_OFF.has(refund.status) ? [{ key: id, name: "refund", minor: -cents(refund.amount), at: timeOf(refund.created) ?? new Date(), payment }] : []; });
  await oneAtATime(db, site.id, payment);
  if (some && !(await ofPayment(db, site.id, payment)).length) { await leaveAlone(db, site, { ...charge, customer: charge?.customer ?? refunds[0].customer }, payment, [payment], room); return; }
  // A webhook only told by how much the total had grown, so what it wrote makes way for the refunds themselves, and they need no more room.
  const moved = await dropEvents(db, "site_id = $1 and source = 'stripe' and name = 'refund' and props ->> 'payment' = $2 and (dedupe_key like 'st:evt\\_%' or dedupe_key = any($3))", [site.id, payment, refunds.filter(refund => CALLED_OFF.has(refund.status)).map(refund => `st:${idOf(refund)}`)]);
  // The charge knows the customer, and what your own form wrote on it.
  if (list.length) await keep(db, site, { ...charge, currency: refunds[0].currency }, idOf(charge?.customer) ?? idOf(refunds[0].customer), list, list[0].at, { sure: true, past, room: moved ? undefined : room });
}

/**
 * A payment that the buyer had their bank take back. Once that is lost, it is money that went back on the day on which it was
 * opened. As long as it is open, and when it was won, the payment stays what it was.
 */
export async function saveDispute(db: Queryable, site: Site, dispute: any, { past, room }: Omit<How, "sure" | "whole"> = {}): Promise<"recorded" | "ignored" | "refused"> {
  const id = idOf(dispute), payment = idOf(dispute?.payment_intent) ?? idOf(dispute?.charge), at = timeOf(dispute?.created), minor = cents(dispute?.amount);
  if (!id || !payment || !at || (dispute.status !== "won" && dispute.status !== "lost")) return "ignored";
  await oneAtATime(db, site.id, payment);
  const order = await orderFor(db, site, numbersOn(dispute), null, room), currency = currencyOf(dispute);
  if (order) { if (currency && minor > 0) await takenBack(db, site, order, { id, at, amount: fromMinor(minor, currency), currency, state: dispute.status }, room); return "recorded"; }
  if (dispute.status === "won") return (await dropEvents(db, "site_id = $1 and dedupe_key = $2 and source = 'stripe' and name = 'refund'", [site.id, `st:${id}`])) ? "recorded" : "ignored";
  // A payment that is not here was left out, or it was made before anybody told of them. Then there is nothing to take off.
  if (minor <= 0 || !(await db.query("select 1 from frondsight.events where site_id = $1 and source = 'stripe' and name <> 'refund' and props ->> 'payment' = $2 limit 1", [site.id, payment])).rowCount) return "ignored";
  return (await keep(db, site, { currency: dispute.currency }, null, [{ key: id, name: "refund", minor: -minor, at, payment, dispute: true }], at, { sure: true, past, room })) === "refused" ? "refused" : "recorded";
}

/**
 * A payment that a message tells of by itself, or as a part of an invoice. Either of the two can come first, and the second
 * one adds what the first did not know: who paid it, or what it was for.
 */
async function savePart(db: Queryable, site: Site, object: any, customer: string | null, item: Money & { payment: string }, at: Date, room: Room) {
  if (await orderFor(db, site, numbersOn(object, item.payment), customer, room)) return "ignored";
  const rows = await ofPayment(db, site.id, item.payment), alone = rows.find(row => row.name === "payment_received"), currency = currencyOf(object), invoice = item.invoice ?? (alone?.props.invoice as string | undefined);
  if (!currency) return "ignored";
  if (invoice) {
    const moved = await belongs(db, site.id, item, invoice, rows);
    if (moved) { await follow(db, site.id, moved); return "recorded"; }
  }
  if (rows.some(row => row !== alone)) return "ignored";
  const bill = alone || invoice ? undefined : await nearest(db, site.id, "invoice_paid", { customer, minor: item.minor, currency, at: item.at });
  if (bill) { await take(db, site.id, bill, item.payment); await follow(db, site.id, [item.payment]); return "recorded"; }
  const found = alone || invoice || !customer ? undefined : await pieceOf(db, site.id, { id: "", key: "", name: item.name, at: item.at, account: null, user: null, minor: item.minor, currency, props: { customer, payment: item.payment } });
  if (found) {
    for (const { minor, at: when, props } of found.parts) { const payment = String(props.payment); await belongs(db, site.id, { payment, minor, at: when }, found.invoice, await ofPayment(db, site.id, payment), true); }
    await follow(db, site.id, found.parts.map(({ props }) => String(props.payment))); return "recorded";
  }
  if (alone && (alone.props.customer || !customer) && (alone.props.invoice || !item.invoice)) return "ignored";
  const whose = customer ?? (alone?.props.customer as string | undefined) ?? null, said = await keep(db, site, object, whose, [{ ...item, invoice, minor: customer || !alone ? item.minor : alone.minor, at: alone?.at ?? item.at }], at, { room, sure: !!alone });
  // It belongs to somebody who was erased, or nobody wants to see it, and that was not known before.
  if (said === "ignored" && alone) await drop(db, site.id, alone);
  return said;
}

/**
 * How much of a payment a message says went back, apart from what is here already. It only carries the running total, and
 * "when applicable" the one before it. So each refund stands for a stretch between two totals, and what no other one covers is
 * new. Then it does not matter which of two messages came first. Refunds that were read with a key cover all from the beginning.
 */
function backSince(before: number, total: number, here: { minor: number; total: number | null }[]): number {
  const read = here.reduce((sum, one) => sum + (one.total === null ? one.minor : 0), 0);
  let at = before, left = 0;
  for (const [from, to] of [[0, read], ...here.flatMap(one => (one.total === null ? [] : [[one.total - one.minor, one.total]]))].sort((a, b) => a[0] - b[0])) { left += Math.max(0, Math.min(from, total) - at); at = Math.max(at, to); }
  return left + Math.max(0, total - at);
}

/** What a webhook tells, when it can be about money or about whose money it is. */
function told(event: any) {
  const object = event?.data?.object, type = event?.type, eventId = idOf(event);
  if (!object || typeof object !== "object" || typeof type !== "string" || !eventId) return undefined;
  const customer = type.startsWith("customer.") && !type.startsWith("customer.subscription") ? idOf(object) : idOf(object.customer), at = timeOf(event.created) ?? new Date(), id = idOf(object) ?? eventId, back = type === "charge.refunded";
  const money = type === "invoice.paid" ? invoiceMoney(object, id, at) : type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded" ? checkoutMoney(object, id, at) : [];
  const dispute = type.startsWith("charge.dispute."), opened = dispute && object.status === "lost" ? timeOf(object.created) : null;
  // One that somebody paid outside of Stripe names no payment, and is told with its invoice.
  const part = type === "invoice_payment.paid", payment = type === "payment_intent.succeeded" ? idOf(object) : part && (object.status ?? "paid") === "paid" ? idOf(object.payment?.payment_intent) ?? idOf(object.payment?.charge) : null, minor = cents(part ? object.amount_paid : object.amount_received);
  const alone = payment && minor > 0 ? { key: payment, name: "payment_received" as const, minor, at: (part && timeOf(object.status_transitions?.paid_at)) || at, payment, invoice: idOf(object.invoice) } : null;
  return { object, type, eventId, customer, at, id, back, money, dispute, part, alone, days: back ? [at] : opened ? [opened] : alone ? [alone.at] : money.map(item => item.at) };
}
/** Whether Stripe also tells of each payment by itself. Then one that finds no room is counted there, and not once more as its invoice or its checkout. */
const tellsTwice = async (siteId: string) => !!(await one("select 1 from frondsight.signals where site_id = $1 and kind = 'stripe_live' and detail = 'payment_intent.succeeded'", [siteId]));

/**
 * A webhook brings paid invoices, one-time checkouts, payments from a form of one's own, refunds and lost disputes. Nothing
 * else from the event is kept: no card, no customer name, no email.
 */
export async function recordStripe(site: Site, event: any): Promise<"recorded" | "linked" | "ignored" | "test" | "thin" | "refused" | "read"> {
  const note = told(event), no = await refusal(site, "payments");
  // In a full month it still tells whose money it is, and puts right what is there. Only what would be new is left out then.
  if (no && no.reason !== "full") {
    // Where a key is connected as well, the next read finds all of it again, and says itself what it had to leave out.
    if (note?.days.length && !note.part && event.livemode !== false && !(await one("select 1 from frondsight.stripe_connections where site_id = $1", [site.id])) && !(note.money.length && await tellsTwice(site.id))) for (const day of note.days) countUsage(site.workspace_id, day, { refused: 1 });
    return "refused";
  }
  // Stripe suggests this format for new endpoints. It names what happened and holds no amount, so it cannot become revenue.
  if (typeof event?.object === "string" && event.object.startsWith("v2.core.event")) { await signal(site.id, "stripe_thin"); return "thin"; }
  if (!note) return "ignored";
  const { object, type, eventId, customer, at, id, back, money, dispute, part, alone } = note;
  // Payments made with Stripe's test cards are not revenue. Settings says that they arrived.
  if (event.livemode === false) { await signal(site.id, "stripe_test", type); return "test"; }
  void signal(site.id, "stripe_live", type);
  // Where only some products count, a message does not say what each payment was for. So the key asks for it, and does so right away.
  if (await one(`update frondsight.stripe_connections set asked_at = ${note.days.length ? "null" : "asked_at"} where site_id = $1 and chosen is not null returning 1`, [site.id])) return note.days.length ? "read" : "ignored";

  const full = await fullDays(site, note.days), twice = full.size > 0 && money.length > 0 && await tellsTwice(site.id);
  return storing(site, async db => {
    // A read with the key waits here for this, and this for one page of a read. Otherwise neither would see the payment that the other is just writing down, and both would count it.
    const { rows: [link] } = await db.query("select stage is null and again_at is null and not counts ? 'left' as whole from frondsight.stripe_connections where site_id = $1 for share", [site.id]);
    const room: Room = { full: day => full.has(dayOf(day)), leave: item => { if (!link && !part && !twice) tally(db, item.at, { refused: 1 }); } };
    // Up to four messages speak of the same payment, and they come at the same moment. Each has to see what the one before it has written.
    await oneAtATime(db, site.id, "told");
    if (alone) return savePart(db, site, object, customer, alone, at, room);
    if (dispute) return saveDispute(db, site, object, { room });
    if (!back) {
      const [bill] = money, currency = currencyOf(object), invoice = bill?.name === "invoice_paid" && currency, said = await keep(db, site, object, customer, invoice ? money.length > 1 ? money : await billed(db, site.id, bill, customer, currency) : money, at, { room, whole: link?.whole });
      // All that was told of its payments before is in its sum now, or belongs to somebody who was erased.
      if (invoice && said !== "refused") for (const row of await waitingFor(db, site.id, id)) await drop(db, site.id, row);
      return said;
    }
    const payment = idOf(object.payment_intent) ?? id, currency = currencyOf(object) ?? "", total = cents(object.amount_refunded);
    await oneAtATime(db, site.id, payment);
    const { rows } = await db.query("select -coalesce(was, revenue)::float8 as amount, (props ->> 'total')::float8 as total from frondsight.events where site_id = $1 and source = 'stripe' and name = 'refund' and props ->> 'payment' = $2 and props ->> 'dispute' is null", [site.id, payment]);
    const minor = backSince(cents(event.data.previous_attributes?.amount_refunded), total, rows.map(row => ({ minor: toMinor(row.amount, currency), total: row.total === null ? null : toMinor(row.total, currency) })));
    return keep(db, site, object, customer, minor > 0 ? [{ key: eventId, name: "refund", minor: -minor, at, payment, total }] : [], at, { room });
  });
}

export const stripeSecret = (site: Site) => decrypt(site.stripe_secret_enc);
