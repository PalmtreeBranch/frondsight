/**
 * Dodo Payments sells in its own name. Its lists say when something was made and never when it changed. So each round begins
 * two days back, and once a day two weeks back, because a bank can take that long. All subscriptions are read each time,
 * or once a day when there are very many of them.
 *
 * What a list leaves out takes a question of its own: how much of a price is tax, what a discount that ends takes off, and
 * what a plan cost before it was changed. One page asks no more than a handful of those, and the next goes on behind them.
 */
import { standardId, standardKey } from "../core/signature.ts";
import type { Status } from "../ingest/subscriptions.ts";
import { monthsBetween } from "../stripe/amounts.ts";
import { ask, because, jsonOf, lineFor, notThere, PaymentProblem, type Question } from "./ask.ts";
import { currencyOf, idOf, listOf, minorOf, must, periodOf, productOf, round, textOf, thing, timeOf, visitFrom, whoseOf } from "./common.ts";
import { keptPlace, reading, tellTo } from "./reading.ts";
import { nothing, type Asking, type Bill, type Brand, type Dispute, type Link, type Page, type PaymentProvider, type Reason, type Refund, type Told, type Why } from "./types.ts";

const DAY = 86_400_000, EARLY = "2020-01-01T00:00:00Z", SIZE = 100, HANDFUL = 5, /** So many pages of subscriptions are read in every round. */ FEW = 20;
const REASON = new Map<unknown, Reason>([["new", "new"], ["renewal", "renewal"], ["plan_change", "change"], ["on_demand", "manual"]]);
const STATUS = new Map<unknown, Status>([["active", "active"], ["past_due", "late"], ["on_hold", "late"], ["paused", "paused"], ["cancelled", "ended"], ["expired", "ended"]]);
const REFUND = new Map<unknown, Refund["state"]>([["succeeded", "done"], ["pending", "open"], ["review", "open"], ["failed", "off"]]);
const DISPUTE = new Map<unknown, Dispute["state"]>([["dispute_lost", "lost"], ["dispute_accepted", "lost"], ["dispute_expired", "lost"], ["dispute_won", "won"], ["dispute_cancelled", "won"], ["dispute_opened", "open"], ["dispute_challenged", "open"]]);
const WHY = new Set<unknown>(["customer_service", "low_quality", "missing_features", "switched_service", "too_complex", "too_expensive", "unused", "other"] satisfies Why[]);
/** On hold means that the last bill was not paid and that nothing is asked for any more. After so long nobody counts on it. */
const LATE = 30 * DAY;

/** Dodo has its own list of how fine a currency is, which is not quite the one of Stripe. */
const WHOLE = new Set("BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF UGX VND VUV XAF XOF XPF".split(" ")), FINE = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
const inWhole = (minor: number, currency: string) => minor / (WHOLE.has(currency) ? 1 : FINE.has(currency) ? 1000 : 100);

// ---- What the objects say ----

const plansIn = (object: any): string[] => { const all = listOf(object.subscription_ids).flatMap(id => idOf(id) ?? []), one = idOf(object.subscription_id); return all.length || !one ? all : [one]; };
function readPayment(told: Told, object: any, test: boolean) {
  if (object.status !== "succeeded") return;
  const id = must(idOf(object.payment_id), "It has no id."), at = must(timeOf(object.created_at), "It has no date."), currency = must(currencyOf(object.currency), "It has no currency."), minor = must(minorOf(object.total_amount), "It has no amount.");
  const customer = thing(object.customer), whose = whoseOf(customer.customer_id, [object.metadata, customer.metadata]), [subscription = null, ...others] = plansIn(object);
  // The first bill of a free trial comes to nothing, and it is the one that names the visit.
  if (minor <= 0) { told.people.push({ ...whose, at }); return; }
  told.payments.push({
    ...whose, id, at, amount: round(inWhole(minor, currency)), currency, reason: REASON.get(object.charge_type) ?? (subscription ? "renewal" : null), subscription, ...(others.length ? { others } : {}),
    // Only a message says what was in the cart, and by id alone.
    products: listOf(object.product_cart).flatMap(item => productOf(item?.product_id, null)),
    // The page after a purchase has the id of the payment in its address.
    checkout: id, ...(object.payment_provider === "stripe" || object.payment_provider === "adyen" ? { through: object.payment_provider } : {}), test,
  });
}

/** What only a question of its own tells about a subscription. */
interface More { /** The part of a price with tax inside that is left without it. */ net?: number; /** Its discounts with what they take off. */ discounts?: any[] }
const endsSometime = (object: any) => listOf(object.discounts).some(discount => minorOf(discount?.discount_cycles_remaining ?? discount?.cycles_remaining) !== null);
/** What the discounts that end took off is put back on, the last one first. A fixed sum stands nowhere, and after 100 percent nothing is left to work it out from. */
function priceOf(object: any, details: any[]): { amount: number; sure: boolean } {
  let amount = must(minorOf(object.recurring_pre_tax_amount), "It has no amount."), sure = true;
  for (const discount of [...details].map(thing).sort((a, b) => (minorOf(b.position) ?? 0) - (minorOf(a.position) ?? 0))) {
    if (minorOf(discount.cycles_remaining) === null) continue;
    const points = minorOf(discount.amount);
    if (discount.type === "percentage" && points !== null && points >= 0 && points < 10_000) amount = Math.round(amount * 10_000 / (10_000 - points)); else sure = false;
  }
  return { amount, sure };
}

/** `at` is when somebody asked, or the moment of the message: a subscription itself does not say when it changed. */
function readSubscription(told: Told, object: any, test: boolean, at: Date, more: More = {}) {
  // What was begun and never paid is no subscription.
  if (object.status === "pending" || object.status === "failed") return;
  const id = must(idOf(object.subscription_id), "It has no id."), known = must(STATUS.get(object.status), "Its status is not known here."), startedAt = must(timeOf(object.created_at), "It has no date."), currency = must(currencyOf(object.currency), "It has no currency.");
  const period = must(periodOf(object.payment_frequency_interval, object.payment_frequency_count), "Its period is not known here."), next = timeOf(object.next_billing_date), before = timeOf(object.previous_billing_date), days = minorOf(object.trial_period_days) ?? 0;
  // No field says that a trial runs. It does as long as nothing was billed after the beginning, and it ends with the first bill.
  const planned = days > 0 ? new Date(startedAt.getTime() + days * DAY) : null, unpaid = planned !== null && (!before || before.getTime() - startedAt.getTime() < DAY / 2), tries = unpaid && known === "active" && next !== null && next > at;
  // On hold right after a trial, it never was paid for.
  const held = next && next < at ? next : at, over = object.status === "on_hold" ? (unpaid ? held : new Date(held.getTime() + LATE)) : null, status: Status = tries ? "trial" : over && over <= at ? "paused" : known, leaves = object.cancel_at_next_billing_date === true && known !== "ended";
  const { amount, sure } = priceOf(object, more.discounts ?? listOf(object.discounts).filter(discount => discount?.type)), clear = sure && (more.discounts !== undefined || !listOf(object.discounts).some(discount => !discount?.type && minorOf(discount?.discount_cycles_remaining) !== null)), customer = thing(object.customer);
  told.subscriptions.push({
    ...whoseOf(customer.customer_id, [object.metadata, customer.metadata]), id, at, status, products: productOf(object.product_id, object.product_name), currency, monthly: round(inWhole(amount, currency) * (more.net ?? 1) / period.months, 4),
    ...(clear && (object.tax_inclusive !== true || more.net !== undefined) ? {} : { rough: true }), interval: period.interval, quantity: minorOf(object.quantity), startedAt, trialEndsAt: tries ? next : planned,
    // For one that ends with its period nobody says since when, so the time at which it was seen has to do.
    canceledAt: timeOf(object.cancelled_at) ?? (leaves ? at : null), endsAt: leaves ? next : null, endedAt: known === "ended" ? timeOf(object.cancelled_at) ?? timeOf(object.expires_at) ?? at : null, pausedAt: known === "paused" ? timeOf(object.paused_at) ?? at : status === "paused" ? over : null,
    // Beside the reason stand a comment that the customer typed, and who it was by name and mail address. Nobody looks at those here.
    why: WHY.has(object.cancellation_feedback) ? object.cancellation_feedback : null, lasting: [], before: null, byDates: true, test,
  });
}

/** What a plan was worth before each change, out of all payments of a subscription. Between two changes the price stays, and a bill can only be lower than it. */
function storyOf(subscription: string, payments: any[], net: number): Bill[] {
  const parts: { at: Date; most: number | null; currency: string }[] = [];
  for (const { payment, period } of payments.map(thing).filter(payment => payment.status === "succeeded" && plansIn(payment).length === 1).map(payment => ({ payment, period: thing(listOf(payment.service_periods).find(item => item?.subscription_id === subscription)) })).sort((a, b) => (timeOf(a.payment.created_at)?.getTime() ?? 0) - (timeOf(b.payment.created_at)?.getTime() ?? 0))) {
    const from = timeOf(period.starts_at), to = timeOf(period.ends_at), currency = currencyOf(payment.currency), total = minorOf(payment.total_amount) ?? 0;
    if (!from || !to || to <= from || !currency) continue;
    // What is paid for a change is the difference, or the rest of a period.
    if (payment.charge_type === "plan_change" || !parts.length) parts.push({ at: from, most: null, currency });
    const part = parts.at(-1)!;
    if (payment.charge_type === "plan_change" || payment.includes_usage === true || period.proration_factor !== "1" || total <= 0 || currency !== part.currency) continue;
    const monthly = inWhole(total, currency) * net / monthsBetween(from.getTime() / 1000, to.getTime() / 1000);
    part.most = Math.max(part.most ?? 0, monthly);
  }
  // What it is worth since the last change, the subscription itself says, and better.
  return parts.length > 1 ? parts.map(({ at, most, currency }, index) => ({ subscription, at, monthly: index < parts.length - 1 && most ? round(most, 4) : null, plan: null, currency })) : [];
}

function readRefund(told: Told, object: any, test: boolean) {
  const state = must(REFUND.get(object.status), "Its status is not known here."), currency = currencyOf(object.currency), minor = minorOf(object.amount), id = must(idOf(object.refund_id), "It has no id."), payment = must(idOf(object.payment_id), "It names no payment."), at = must(timeOf(object.created_at), "It has no date.");
  if (state === "done" && (minor === null || !currency)) must(null, "It has no amount.");
  told.refunds.push({ id, at, amount: currency && minor !== null ? round(inWhole(minor, currency)) : 0, currency, payment, customer: idOf(thing(object.customer).customer_id), state, test });
}
/** The amount is text here. In all that was seen it is the smallest unit, as everywhere else. One with a decimal point can only be whole units. */
function readDispute(told: Told, object: any, test: boolean) {
  const state = must(DISPUTE.get(object.dispute_status), "Its status is not known here."), currency = must(currencyOf(object.currency), "It has no currency."), minor = minorOf(object.amount), whole = minor === null && typeof object.amount === "string" && /^\d{1,12}\.\d{1,3}$/.test(object.amount) ? Number(object.amount) : null;
  told.disputes.push({ id: must(idOf(object.dispute_id), "It has no id."), at: must(timeOf(object.created_at), "It has no date."), amount: round(minor === null ? must(whole, "It has no amount.") : inWhole(minor, currency)), currency, payment: must(idOf(object.payment_id), "It names no payment."), customer: idOf(thing(object.customer).customer_id), state, test });
}

// ---- Asking ----

type List = "subscriptions" | "payments" | "refunds" | "disputes" | "taxes";
/** Where a round is. A moment stays the text that Dodo wrote, because that can be finer than a `Date`. */
interface Place {
  list: List; /** The first round, which reads everything. */ past: boolean; /** When this round began, and when the last complete one did. */ began: string; last?: string; /** The day on which it last looked further back, and whether this round does. */ day?: string; daily?: boolean;
  /** This list is read from here on. */ floor?: string; /** How far it is: the moment of the last one that was read, the page among those of one moment, and its id. */ edge?: string; page: number; skip?: string; /** How many pages it had so far, and the newest moment in it. */ pages: number; top?: string;
  /** How many pages all subscriptions took the last time. */ many?: number; /** The newest payment and the newest refund, and the oldest refund that is not decided. */ paid?: string; back?: string; open?: string;
  /** Lists come newest first and do not take an order. */ down?: boolean; /** Some prices have the tax inside. */ inside?: boolean;
}
type Params = [name: string, value: string][];
const iso = (at: number) => new Date(at).toISOString(), madeAt = (item: any): string | undefined => (timeOf(item?.created_at) ? item.created_at : undefined), after = (a: string, b: string) => Date.parse(a) > Date.parse(b), WORD: Record<List, string> = { subscriptions: "subscriptions", payments: "payments", refunds: "refunds", disputes: "disputes", taxes: "subscriptions" };
const begin = (now: Date, last?: Place): Place => ({ list: "subscriptions", past: !last, began: now.toISOString(), last: last?.began, day: last?.day, daily: last?.day !== now.toISOString().slice(0, 10), page: 0, pages: 0, many: last?.many, paid: last?.paid, back: last?.back, open: last?.open, down: last?.down });

async function get(link: Pick<Link, "key" | "test">, path: string, params: Params, question: Question): Promise<any> {
  // The whole business shares 240 questions a minute, with the checkouts of the shop among them. So half of that is left alone, and the past takes a quarter.
  const answer = await ask({ name: "Dodo Payments", line: lineFor("dodo", link.key), perMinute: 110, hosts: ["live.dodopayments.com", "test.dodopayments.com"], headers: { authorization: `Bearer ${link.key}` } }, `https://${link.test ? "test" : "live"}.dodopayments.com/${path}${params.length ? `?${new URLSearchParams(params)}` : ""}`, question);
  if (answer.status === 401) throw new PaymentProblem("key", "Dodo Payments does not know this key any more. It has expired, or was deleted over there. Make a new one with No expiry and paste it here.");
  if (answer.status === 403) {
    let code: unknown;
    try { code = thing(answer.json()).code; } catch { /* A page in its place says nothing either. */ }
    if (code === "IP_ADDRESS_NOT_ALLOWED") throw new PaymentProblem("rights", "This key works from certain addresses only, and ours is not among them. In Dodo Payments, open the key under Developer, API Keys, and add our address to the IP Allowlist, or empty it.");
    if (code === "MERCHANT_NOT_LIVE") throw new PaymentProblem("shop", "This business may not take real payments at Dodo Payments yet. Connect it once it is live, or use a key of the test mode.");
    throw new PaymentProblem("rights", `The key may not read ${path.split("/")[0]}. In Dodo Payments, open it under Developer, API Keys, choose Edit Permissions, and allow it to read ${path.split("/")[0]}. The same key goes on.`);
  }
  if (!answer.ok) throw new PaymentProblem("strange", `Dodo Payments answered with ${answer.status}.`, null, answer.status);
  return jsonOf("Dodo Payments", answer);
}
async function itemsOf(link: Pick<Link, "key" | "test">, path: string, params: Params, question: Question): Promise<any[]> {
  const said = await get(link, path, params, question);
  if (!Array.isArray(said.items)) throw new PaymentProblem("strange", "Dodo Payments answered without the list it was asked for.");
  return said.items;
}
/** The part of a payment that is left without its tax. */
const netIn = (payment: any): number | undefined => { const total = minorOf(payment?.total_amount) ?? 0, tax = minorOf(payment?.tax); return total > 0 && tax !== null && tax >= 0 && tax < total ? 1 - tax / total : undefined; };

/** Subscriptions first, because a payment and a change belong to one. Then the payments, what went back, what a bank took back, and in the first round the taxes that nobody has to wait for. */
async function list(link: Link, text: string | null, { since = null, now = new Date(), signal }: Asking = {}): Promise<Page> {
  const place = keptPlace<Place>(text) ?? begin(now), told = nothing(), { past } = place;
  // A round begins with its first question. The place for it was written when the last one ended, and that can be weeks ago: the plan had ended, or the key.
  if (place.list === "subscriptions" && !place.floor) Object.assign(place, { began: now.toISOString(), daily: place.day !== now.toISOString().slice(0, 10) });
  const { test } = link, question = { signal, past }, brand: Params = link.settings.brand ? [["brand_id", link.settings.brand]] : [], day = Date.parse(place.began), oldest = since?.toISOString() ?? EARLY, all = past || place.daily || (place.many ?? 0) <= FEW;
  const back = (from: string | undefined, days: number) => { const at = from && iso(Date.parse(from) - days * DAY); return at && after(at, oldest) ? at : oldest; }, some = place.daily ? 14 : 2;
  // A subscription that began long ago can still run, so `since` is not about those.
  const floors: Record<List, () => string> = {
    subscriptions: () => (all ? EARLY : iso(Date.parse(place.last!) - 2 * DAY)), taxes: () => EARLY, payments: () => back(place.paid, some), disputes: () => (past ? oldest : back(place.last ?? place.began, 180)),
    refunds: () => { const from = back(place.back, some); return place.open && after(from, place.open) ? place.open : from; },
  };
  place.floor ??= floors[place.list]();
  const path = WORD[place.list], filter: Params = [...(path === "subscriptions" || path === "payments" ? brand : []), ...(path === "payments" ? [["status", "succeeded"]] : place.list === "taxes" ? [["status", "active"]] : []) as Params];
  const read = (): Promise<any[]> => itemsOf(link, path, [...filter, ...(place.down ? [["created_at_gte", place.floor!], ...(place.edge ? [["created_at_lte", place.edge]] : [])] : [["created_at_gte", place.edge ?? place.floor!], ["sort_by", "created_at"], ["sort_order", "asc"]]) as Params, ["page_size", String(SIZE)], ["page_number", String(place.page)]], question);
  /** From here on the newest come first, down to where the reading was. */
  const turn = () => { place.down = true; place.floor = place.edge ?? place.floor; place.edge = place.skip = undefined; place.page = 0; };
  let items: any[] = [];
  try { items = await read(); }
  catch (error) {
    // Whoever may not read disputes still gets everything else. A lost one is not taken off then.
    if (place.list === "disputes" && because(error, "rights")) items = [];
    // The order can be asked for since December 2026.
    else if (!place.down && error instanceof PaymentProblem && (error.status === 400 || error.status === 422)) { turn(); items = await read(); }
    else throw error;
  }
  if (!place.down && items.length > 1 && after(madeAt(items[0]) ?? EARLY, madeAt(items.at(-1)) ?? EARLY)) turn();
  // Whoever does not keep to the moment that was asked for would send the same page for ever.
  const first = madeAt(items[0]), edge = place.edge ?? (place.down ? undefined : place.floor);
  if (first && edge && (place.down ? after(first, edge) : after(edge, first))) throw new PaymentProblem("strange", "Dodo Payments answered with another time than the one that it was asked for.");

  const one = async (path: string): Promise<any> => { try { return thing(await get(link, path, [], question)); } catch (error) { if (error instanceof PaymentProblem && error.status === 404) return {}; throw error; } };
  /** How much of a price is tax says the newest payment with money in it, and what a discount takes off the subscription itself. */
  const more = async (item: any): Promise<More> => {
    const id = idOf(item.subscription_id), found: More = {};
    if (id && item.tax_inclusive === true) { const payment = (await itemsOf(link, "payments", [["subscription_id", id], ["status", "succeeded"], ["page_size", "10"], ["page_number", "0"]], question)).filter(payment => (minorOf(payment?.total_amount) ?? 0) > 0).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0], paid = idOf(payment?.payment_id); if (paid) found.net = netIn(await one(`payments/${paid}`)); }
    if (id && endsSometime(item)) { const { discounts } = await one(`subscriptions/${id}`); if (Array.isArray(discounts)) found.discounts = discounts; }
    return found;
  };
  const unclear = (item: any) => ["active", "past_due", "on_hold"].includes(item.status) && (item.tax_inclusive === true || endsSometime(item)), recent = (item: any) => [item.created_at, item.previous_billing_date].some(at => timeOf(at) && Date.parse(at) > Date.parse(place.last ?? place.began) - 2 * DAY);
  /** Each list with what takes a question of its own, and how one of them is read. */
  const how: Record<List, { costs(item: any): boolean; take(item: any, costly: boolean): Promise<void> }> = {
    subscriptions: { costs: item => !past && unclear(item) && recent(item), async take(item, costly) { const extra = costly ? await more(item) : {}; if (past && unclear(item)) place.inside = true; reading(told, "subscription", { id: item.subscription_id, ...item }, () => readSubscription(told, item, test, now, extra)); } },
    taxes: { costs: unclear, async take(item, costly) { if (costly) { const extra = await more(item); reading(told, "subscription", { id: item.subscription_id, ...item }, () => readSubscription(told, item, test, now, extra)); } } },
    payments: { costs: item => item.status === "succeeded" && item.charge_type === "plan_change" && plansIn(item).length === 1, async take(item, costly) {
      reading(told, "payment", { id: item.payment_id, ...item }, () => readPayment(told, item, test));
      const [id] = plansIn(item);
      if (!costly || !id) return;
      const payments = await itemsOf(link, "payments", [["subscription_id", id], ["status", "succeeded"], ["page_size", String(SIZE)], ["page_number", "0"]], question), paid = idOf(payments.find(payment => (minorOf(payment?.total_amount) ?? 0) > 0)?.payment_id), net = paid ? netIn(await one(`payments/${paid}`)) : undefined;
      if (net !== undefined) told.bills.push(...storyOf(id, payments, net));
    } },
    refunds: { costs: item => item.status === "succeeded" && (minorOf(item.amount) === null || !currencyOf(item.currency)), async take(item, costly) {
      const full = costly && idOf(item.refund_id) ? { ...item, ...await one(`refunds/${idOf(item.refund_id)}`) } : item;
      reading(told, "refund", { id: item.refund_id, ...full }, () => { readRefund(told, full, test); if (told.refunds.at(-1)!.state === "open" && after(item.created_at, iso(day - 60 * DAY)) && !(place.open && !after(place.open, item.created_at))) place.open = item.created_at; });
    } },
    disputes: { costs: () => false, async take(item) { reading(told, "dispute", { id: item.dispute_id, ...item }, () => readDispute(told, item, test)); } },
  };

  if (place.list === "refunds" && !place.edge && !place.skip) place.open = undefined;
  const { costs, take } = how[place.list], idIn = (item: any) => idOf(item?.[{ subscriptions: "subscription_id", taxes: "subscription_id", payments: "payment_id", refunds: "refund_id", disputes: "dispute_id" }[place.list]]);
  let index = place.skip ? items.findIndex(item => idIn(item) === place.skip) + 1 : 0;
  for (let asked = 0; index < items.length; index++) {
    const item = thing(items[index]), costly = costs(item);
    if (costly && ++asked > HANDFUL) break;
    await take(item, costly);
    const made = madeAt(item);
    if (made && !(place.top && !after(made, place.top))) place.top = made;
  }
  const rest = index < items.length, last = items.slice(0, index).findLast(madeAt), moment = madeAt(last), at = place.list === "payments" ? timeOf(moment) : null;
  let done = false;
  if (rest || items.length >= SIZE) {
    if (moment && moment !== place.edge) { place.edge = moment; place.page = 0; } else if (!rest) place.page++;
    place.skip = idIn(items[index - 1]) ?? place.skip; if (!rest) place.pages++;
  } else {
    const next = (list: List) => { place.list = list; place.floor = place.edge = place.skip = place.top = undefined; place.page = place.pages = 0; };
    if (place.list === "subscriptions") { if (all) place.many = place.pages + 1; next("payments"); }
    else if (place.list === "payments") { place.paid = place.top ?? place.paid; next("refunds"); }
    else if (place.list === "refunds") { place.back = place.top ?? place.back; if (past || place.daily) next("disputes"); else done = true; }
    else if (place.list === "disputes" && past && place.inside) next("taxes");
    else done = true;
    if (done && place.daily) place.day = place.began.slice(0, 10);
  }
  return { told, place: JSON.stringify(done ? begin(now, place) : place), done, past, at };
}

/** The payments since then. The newest come first when no order is asked for. When there are more than fit in one answer, the older ones wait for the next round. */
async function newest(link: Link, _place: string | null, { since, signal }: { since: Date; signal?: AbortSignal }) {
  const told = nothing(), items = await itemsOf(link, "payments", [...(link.settings.brand ? [["brand_id", link.settings.brand]] : []) as Params, ["status", "succeeded"], ["created_at_gte", since.toISOString()], ["page_size", String(SIZE)], ["page_number", "0"]], { signal });
  for (const item of items.reverse().map(thing)) reading(told, "payment", { id: item.payment_id, ...item }, () => readPayment(told, item, link.test));
  return { told };
}

const EVENTS = ["payment.succeeded", "refund.succeeded", "refund.failed", "subscription.active", "subscription.updated", "subscription.renewed", "subscription.plan_changed", "subscription.on_hold", "subscription.past_due", "subscription.paused", "subscription.unpaused", "subscription.cancelled", "subscription.expired", "dispute.won", "dispute.lost", "dispute.accepted", "dispute.expired", "dispute.cancelled"];
export const dodo: PaymentProvider = {
  id: "dodo", name: "Dodo Payments", rights: ["payments:read", "subscriptions:read", "refunds:read"],
  fields: [{ name: "key", label: "API key", example: "dodo_live_…", secret: true }],
  steps: (test = false) => [`Open app.dodopayments.com and switch to ${test ? "Test Mode" : "Live Mode"}.`, "Go to Developer, API Keys, and press Create API key.", "Write FrondSight as the name, choose Read-only reporting as the permission, and No expiry as the expiration.", "Create the key, copy it and paste it here. It is shown once."],
  keyPage: () => "https://app.dodopayments.com/developer/api-keys",
  wrong(given) {
    const key = given.key?.trim() ?? "";
    if (/^whsec_/.test(key)) return "This is the signing secret of a webhook. The API key stands under Developer, API Keys.";
    // Keys from before December 2026 have no beginning that tells them apart.
    return /^[A-Za-z0-9._-]{16,300}$/.test(key) ? null : "This is no key of Dodo Payments. Newer ones begin with dodo_live_. Copy all of it.";
  },
  async check(given, { signal } = {}) {
    const key = given.key.trim(), question = { signal, soon: true }, marked = /^dodo_(live|test)_/.exec(key)?.[1];
    const me = (test: boolean) => get({ key, test }, "me", [], question).catch(error => { if (because(error, "strange")) return {}; throw error; });
    let test = marked === "test";
    const said = await me(test).catch(error => { if (marked || !because(error, "key")) throw error; test = true; return me(true); }).catch(error => { throw because(error, "key") ? new PaymentProblem("key", "Dodo Payments does not know this key. Look whether you copied all of it, or make a new one.") : error; });
    const look = async (path: string, params: Params): Promise<any[] | string> => { try { return await itemsOf({ key, test }, path, params, question); } catch (error) { if (because(error, "rights") && error instanceof PaymentProblem && !error.message.includes("IP Allowlist")) return path; throw error; } }, one: Params = [["page_size", "1"], ["page_number", "0"]];
    const payments = await look("payments", [["page_size", String(SIZE)], ["page_number", "0"]]), others = [await look("subscriptions", one), await look("refunds", one)], disputes = await look("disputes", one), brands = await look("brands", []);
    const missing = [payments, ...others].filter(found => typeof found === "string");
    if (missing.length) throw new PaymentProblem("rights", `The key may not read everything that is needed. In Dodo Payments, open it under Developer, API Keys, choose Edit Permissions, and allow it to read ${new Intl.ListFormat("en-GB").format(missing as string[])}. Then paste it here again.`);
    const { credential, business_id, business_name } = thing(said), scopes = listOf(thing(credential).scopes).filter(scope => typeof scope === "string"), several: Brand[] = Array.isArray(brands) ? brands.map(thing).filter(brand => !brand.archived_at).flatMap(brand => productOf(brand.brand_id, brand.name)) : [...new Set((payments as any[]).map(payment => idOf(payment?.brand_id)))].flatMap(id => productOf(id, null));
    return {
      link: { key, secret: null, settings: {}, test }, name: textOf(business_name), shop: idOf(business_id), until: timeOf(thing(credential).expires_at), writes: scopes.length ? scopes.some(scope => /:write$|^\*$/.test(scope)) : null,
      without: Array.isArray(disputes) ? [] : ["Money that a buyer took back through the bank is not taken off here, because the key may not read disputes. For that, allow it to read disputes as well."],
      // One brand is all there is to read. With several, each can have a website of its own.
      brands: several.length > 1 ? several : [],
    };
  },
  verify({ headers, body }, { secret }, now) {
    const id = secret ? standardId(headers, body, [standardKey(secret)], now) : null;
    return id ? { id, timed: true } : null;
  },
  read: ({ body }, { test, settings }) => tellTo(body, (told, said) => {
    const data = thing(said.data), what = String(said.type).split(".")[0], at = timeOf(said.timestamp) ?? new Date();
    // The messages of a business hold all of its brands.
    if (settings.brand && idOf(data.brand_id) && data.brand_id !== settings.brand) return;
    if (what === "payment") reading(told, "payment", { id: data.payment_id, ...data }, () => readPayment(told, data, test));
    if (what === "refund") reading(told, "refund", { id: data.refund_id, ...data }, () => readRefund(told, data, test));
    if (what === "subscription") reading(told, "subscription", { id: data.subscription_id, ...data }, () => readSubscription(told, data, test, at));
    if (what === "dispute") reading(told, "dispute", { id: data.dispute_id, ...data }, () => readDispute(told, data, test));
  }),
  list, newest,
  hook: {
    events: EVENTS,
    words: (address, test = false) => [`Open app.dodopayments.com in ${test ? "Test Mode" : "Live Mode"}, go to Developer, Webhooks, and press Add endpoint.`, `Paste this address: ${address}`, "Choose the events that stand here. When none is chosen, all of them come, and that works too.", "Press Create endpoint. The signing secret stands on the tab Overview. Copy it and paste it here."],
  },
  // Its documentation names the page of a payment, and none for a customer.
  knows: (link, { id }, { signal } = {}) => get(link, `payments/${id}`, [], { signal, soon: true }).then(() => true, notThere),
  visitIn: object => { const { data, metadata } = thing(object); return visitFrom(thing(data).metadata, metadata); },
};
