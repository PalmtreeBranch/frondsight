/**
 * Polar sells in its own name: orders, subscriptions and refunds, in the smallest unit of the currency, with tax inside of
 * what was paid. No list can be asked for what changed. So each round reads all subscriptions and the newest orders, and
 * once a day the orders of a month, because a renewal can be paid three weeks after it was made.
 */
import { standardId, standardKey } from "../core/signature.ts";
import type { Status } from "../ingest/subscriptions.ts";
import { fromMinor, monthsBetween } from "../stripe/amounts.ts";
import { ask, because, jsonOf, lineFor, notThere, PaymentProblem, type Question } from "./ask.ts";
import { currencyOf, idOf, listOf, minorOf, must, periodOf, productOf, thing, timeOf, visitFrom, whoseOf } from "./common.ts";
import { polarAt } from "./marks.ts";
import { keptPlace, reading, tellTo } from "./reading.ts";
import { nothing, type Asking, type Bill, type Dispute, type Link, type Page, type PaymentProvider, type Refund, type Told, type Why } from "./types.ts";

/** What an answer looks like never changes because a year is over. Once this version is gone over there, it is asked without one. */
const VERSION = "2026-10", LIMIT = 100, DAY = 86_400_000;
const RIGHTS = ["orders:read", "subscriptions:read", "refunds:read"], DISPUTES = "disputes:read";
const PAID = new Set<unknown>(["paid", "refunded", "partially_refunded"]);
const STATUS = new Map<unknown, Status>([["trialing", "trial"], ["active", "active"], ["past_due", "late"], ["paused", "paused"], ["trial_ended", "paused"], ["canceled", "ended"], ["unpaid", "ended"]]);
const WHY = new Set<unknown>(["customer_service", "low_quality", "missing_features", "switched_service", "too_complex", "too_expensive", "unused", "other"] satisfies Why[]);

// ---- What the objects say ----

/** The part of an amount that is left without tax, for an order whose prices had the tax inside. */
function withoutTax(order: any): number {
  const net = minorOf(order?.net_amount) ?? 0, tax = minorOf(order?.tax_amount) ?? 0, all = net + tax;
  return all > 0 && tax > 0 && (minorOf(order.subtotal_amount) ?? 0) - (minorOf(order.discount_amount) ?? 0) === all ? net / all : 1;
}
const nameOf = (object: any) => productOf(object.product_id, thing(object.product).name);

function bills(order: any, subscription: string, currency: string): Bill[] {
  const items = listOf(order.items).map(thing), full = items.filter(item => !item.proration), whole = full.filter(item => item.start_timestamp), sum = (list: any[]) => list.reduce((all, item) => all + (minorOf(item.amount) ?? 0), 0);
  const bill = (at: Date, monthly: number | null): Bill => ({ subscription, at, monthly, plan: nameOf(order)[0]?.name ?? null, currency });
  // A line for the rest of a period only says on which day something changed.
  const changed = [...new Set(items.filter(item => item.proration).map(item => timeOf(item.start_timestamp)?.getTime()))].flatMap(at => (at ? [bill(new Date(at), null)] : []));
  const from = timeOf(whole[0]?.start_timestamp), to = timeOf(whole[0]?.end_timestamp);
  if (!from || !to || to <= from) return changed;
  const off = thing(order.discount).duration === "forever" ? (minorOf(order.discount_amount) ?? 0) * (sum(whole) / sum(full) || 0) : 0;
  return [...changed, bill(from, fromMinor(Math.round((sum(whole) - off) * withoutTax(order) / monthsBetween(from.getTime() / 1000, to.getTime() / 1000)), currency))];
}

function readOrder(told: Told, object: any, test: boolean) {
  if (!PAID.has(object.status)) return;
  const id = must(idOf(object.id), "It has no id."), subscription = idOf(object.subscription_id), currency = must(currencyOf(object.currency), "It has no currency."), at = must(timeOf(object.created_at), "It has no date.");
  // The balance is below 0 when credit paid a part, and above it when a debt was added.
  const minor = Math.max(0, must(minorOf(object.total_amount), "It has no amount.") + (minorOf(object.applied_balance_amount) ?? 0));
  const whose = whoseOf(object.customer_id, [object.metadata, thing(object.subscription).metadata], thing(object.customer).external_id);
  if (subscription) told.bills.push(...bills(object, subscription, currency));
  if (!minor) { told.people.push({ ...whose, at, checkout: idOf(object.checkout_id) }); return; }
  // One that moved here from another provider goes on with a renewal, unless it was still on trial when it moved.
  const moved = Boolean(thing(object.metadata).provider_subscription_id) && !thing(object.subscription).trial_start, reason = object.billing_reason === "subscription_create" ? "new" : object.billing_reason === "subscription_update" ? "change" : "renewal";
  told.payments.push({ ...whose, id, at, amount: fromMinor(minor, currency), currency, reason: subscription ? reason : null, ...(moved ? { goesOn: true } : {}), subscription, products: nameOf(object), checkout: idOf(object.checkout_id), test });
}

/** The price of one period with the discounts that end put back on. `amount` has all of them taken off. */
function priceOf(object: any): number {
  const amount = must(minorOf(object.amount), "It has no amount."), discount = thing(object.discount), prices = listOf(object.prices).map(thing), points = minorOf(discount.basis_points) ?? 0;
  if (!discount.duration || discount.duration === "forever") return amount;
  if (prices.length && prices.every(price => price.amount_type === "fixed")) return prices.reduce((sum, price) => sum + (minorOf(price.price_amount) ?? 0), 0);
  // After a discount of 100 percent nothing is left to work it out from.
  if (discount.type === "percentage") return points < 10_000 ? Math.round(amount * 10_000 / (10_000 - points)) : amount;
  return amount + (minorOf(thing(discount.amounts)[object.currency]) ?? 0);
}
const hasTaxInside = (object: any) => listOf(object?.prices).some(price => price?.tax_behavior === "inclusive");

/** `last` is the newest order with money in it. Without one, nobody knows how much of a price with tax inside is tax. */
function readSubscription(told: Told, object: any, test: boolean, last?: any) {
  // What was begun and never paid is no subscription.
  if (/^incomplete/.test(String(object.status))) return;
  const status = must(STATUS.get(object.status), "Its status is not known here."), id = must(idOf(object.id), "It has no id."), currency = must(currencyOf(object.currency), "It has no currency.");
  const period = must(periodOf(object.recurring_interval, object.recurring_interval_count ?? 1), "Its period is not known here."), startedAt = must(timeOf(object.started_at) ?? timeOf(object.created_at), "It has no date.");
  const discount = thing(object.discount), lasting = discount.duration === "forever" ? idOf(discount.id) : null, moved = thing(object.metadata).provider_subscription_id, trialEndsAt = timeOf(object.trial_end);
  told.subscriptions.push({
    ...whoseOf(object.customer_id, [object.metadata], thing(object.customer).external_id), id, at: timeOf(object.modified_at) ?? startedAt, status, products: nameOf(object), currency,
    monthly: fromMinor(Math.round(priceOf(object) * withoutTax(last) / period.months), currency), ...(hasTaxInside(object) && !last ? { rough: true } : {}), interval: period.interval, quantity: minorOf(object.seats) ?? minorOf(object.units),
    startedAt, trialEndsAt, canceledAt: timeOf(object.canceled_at), endsAt: timeOf(object.ends_at), endedAt: timeOf(object.ended_at), pausedAt: timeOf(object.paused_at) ?? (object.status === "trial_ended" ? trialEndsAt : null),
    // Beside the reason stands a comment that the customer typed. Nobody looks at that one here.
    why: WHY.has(object.customer_cancellation_reason) ? object.customer_cancellation_reason : object.status === "unpaid" ? "payment_failed" : null,
    lasting: lasting ? [lasting] : [], before: moved ? { id: idOf(moved), at: timeOf(object.created_at) ?? startedAt } : null, checkout: idOf(object.checkout_id), test,
  });
}

const REFUND = new Map<unknown, Refund["state"]>([["succeeded", "done"], ["pending", "open"], ["failed", "off"], ["canceled", "off"]]), DISPUTE = new Map<unknown, Dispute["state"]>([["lost", "lost"], ["won", "won"], ["needs_response", "open"], ["under_review", "open"]]);
/** What went back. The amount stands there without tax, and the tax beside it. */
function wentBack(object: any) {
  const currency = must(currencyOf(object.currency), "It has no currency."), minor = must(minorOf(object.amount), "It has no amount.") + (minorOf(object.tax_amount) ?? 0);
  return { id: must(idOf(object.id), "It has no id."), at: must(timeOf(object.created_at), "It has no date."), amount: fromMinor(minor, currency), currency, payment: must(idOf(object.order_id), "It names no order.") };
}
const readRefund = (told: Told, object: any, test: boolean) => { told.refunds.push({ ...wentBack(object), customer: idOf(object.customer_id), state: must(REFUND.get(object.status), "Its status is not known here."), test }); };
/** A `prevented` one was paid back by Polar and stands among the refunds. An early warning is only a warning. */
function readDispute(told: Told, object: any, test: boolean) {
  const state = DISPUTE.get(object.status), went = state && wentBack(object);
  if (went) told.disputes.push({ ...went, customer: idOf(thing(object.customer).id), state, test });
}

// ---- Asking ----

/** Where a round is. A moment stays the text that Polar wrote, because that is finer than a `Date`. */
interface Place {
  list: "subscriptions" | "orders" | "refunds" | "disputes"; page: number; /** The first round, which reads everything. */ past: boolean;
  /** When this round began, and when the last complete one did. */ began: string; last?: string;
  /** The day on which it last looked a month back, and whether this round does. */ day?: string; month?: boolean;
  /** Orders are read from here on. `newest` is the newest one of all. */ from?: string; newest?: string;
  /** Refunds are read down to here. For the next round: the newest one, and the oldest that is not decided yet. */ down?: string; top?: string; open?: string;
  /** The version that is not known any more over there. */ gone?: string;
}
type Params = [name: string, value: string][];
const iso = (at: number) => new Date(at).toISOString(), statuses: Params = [...PAID].map(status => ["status", String(status)]);
const isLast = (said: any, page: number) => said.items.length < LIMIT || (minorOf(thing(said.pagination).max_page) ?? Infinity) <= page;

/** A list, or one thing out of it, such as "orders/<id>". `gone` is set in `place` when the version is unknown, so that every question after this one goes without it. */
async function get(link: Pick<Link, "key" | "test">, path: string, params: Params, question: Question, place: { gone?: string } = {}): Promise<any> {
  const [list, one] = path.split("/"), address = `https://${link.test ? "sandbox-api" : "api"}.polar.sh/v1/${path}${one ? "" : `/?${new URLSearchParams(params)}`}`;
  const call = () => ask({ name: "Polar", line: lineFor("polar", link.key), perMinute: 300, hosts: ["api.polar.sh", "sandbox-api.polar.sh"], headers: { authorization: `Bearer ${link.key}`, ...(place.gone === VERSION ? {} : { "polar-version": VERSION }) } }, address, question);
  let answer = await call();
  if (answer.status === 404 && place.gone !== VERSION && !answer.headers.get("polar-version")) { place.gone = VERSION; answer = await call(); }
  if (answer.status === 401) throw new PaymentProblem("key", "Polar does not know this token any more. It has expired, or was deleted over there. Make a new one with No expiration and paste it here.");
  if (answer.status === 403) throw new PaymentProblem("rights", `The token may not read ${list}. Open it in Polar under Settings, Access Tokens, tick ${list}:read and save. The same token goes on.`);
  if (!answer.ok) throw new PaymentProblem("strange", `Polar answered with ${answer.status}.`, null, answer.status);
  const said = jsonOf("Polar", answer);
  if (!one && !Array.isArray(said.items)) throw new PaymentProblem("strange", "Polar answered without the list it was asked for.");
  return said;
}

/** The newest order with an amount of each of these subscriptions, thirty at a time, because an address with more of them is too long to be called. One list can hold several of the same, so whoever is missing is asked for again. */
async function lastOrders(link: Link, ids: string[], question: Question, place: Place): Promise<Map<string, any>> {
  const found = new Map<string, any>();
  for (let index = 0; index < ids.length; index += 30) for (let left = ids.slice(index, index + 30); left.length;) {
    const { items } = await get(link, "orders", [...left.map((id): Params[number] => ["subscription_id", id]), ...statuses, ["sorting", "-created_at"], ["limit", String(LIMIT)]], question, place);
    for (const item of items) { const id = idOf(item?.subscription_id); if (id && !found.has(id) && (minorOf(item.net_amount) ?? 0) > 0) found.set(id, item); }
    const missing = left.filter(id => !found.has(id));
    if (items.length < LIMIT || missing.length === left.length) break;
    left = missing;
  }
  return found;
}

const begin = (now: Date, last?: Place): Place => ({ list: "subscriptions", page: 1, past: !last, began: now.toISOString(), last: last?.began, day: last?.day, newest: last?.newest, down: last?.open ?? last?.down, gone: last?.gone });

/** Subscriptions first, because a bill needs the one it is about. Then the orders, oldest first, and then what went back from them. */
async function list(link: Link, text: string | null, { since = null, now = new Date(), signal }: Asking = {}): Promise<Page> {
  const place = keptPlace<Place>(text) ?? begin(now), told = nothing(), question = { signal, past: place.past }, { past } = place, oldest = since?.toISOString() ?? iso(Date.UTC(2015, 0, 1));
  const pages = (): Params => [["page", String(place.page)], ["limit", String(LIMIT)]], next = (then: Place["list"]) => { place.list = then; place.page = 1; };
  let done = false, at: Date | null = null;
  if (place.list === "subscriptions") {
    // A round begins with its first question. The place for it was written when the last one ended, and that can be weeks ago: the plan had ended, or the key.
    if (place.page === 1) place.began = now.toISOString();
    const said = await get(link, "subscriptions", [["sorting", "started_at"], ...pages()], question, place);
    // Only a price with tax inside needs its last order, and only when something happened. For the others the amount stays what it is.
    const changed = (item: any) => !place.last || !(Date.parse(item.modified_at) < Date.parse(place.last) - DAY);
    const last = await lastOrders(link, said.items.flatMap((item: any) => (hasTaxInside(item) && ["active", "past_due"].includes(item.status) && changed(item) ? idOf(item.id) ?? [] : [])), question, place);
    for (const item of said.items) reading(told, "subscription", item, () => readSubscription(told, item, link.test, last.get(item.id)));
    if (!isLast(said, place.page)) place.page++;
    else {
      const today = place.began.slice(0, 10), month = place.day !== today, from = place.newest ? iso(Date.parse(place.newest) - (month ? 30 : 1) * DAY) : oldest;
      next("orders"); place.day = today; place.month = month; place.from = from > oldest ? from : oldest;
      if (place.month && place.down) place.down = [place.down, iso(now.getTime() - 30 * DAY)].sort()[0];
    }
  } else if (place.list === "orders") {
    const said = await get(link, "orders", [...statuses, ["created_after", place.from!], ["sorting", "created_at"], ...pages()], question, place);
    for (const item of said.items) reading(told, "payment", item, () => readOrder(told, item, link.test));
    const last: string | undefined = said.items.findLast((item: any) => timeOf(item?.created_at))?.created_at, moment = (at = timeOf(last)) ? at.getTime() - 1 : 0;
    if (last && !(place.newest && place.newest > last)) place.newest = last;
    if (isLast(said, place.page)) next("refunds");
    // On from the last moment, and not from the next page: the pages shift when an order in the middle gets paid.
    else if (moment > Date.parse(place.from!)) { place.from = iso(moment); place.page = 1; } else place.page++;
  } else if (place.list === "refunds") {
    const said = await get(link, "refunds", [["sorting", "-created_at"], ...pages()], question, place);
    for (const item of said.items) reading(told, "refund", item, () => {
      readRefund(told, item, link.test);
      if (!place.top || item.created_at > place.top) place.top = item.created_at;
      // One that is not decided is looked at again, for as long as a bank can take for it.
      if (item.status === "pending" && Date.parse(item.created_at) > now.getTime() - 60 * DAY && !(place.open && place.open < item.created_at)) place.open = item.created_at;
    });
    const last = said.items.at(-1)?.created_at, enough = place.down && place.down > oldest ? place.down : oldest;
    if (!isLast(said, place.page) && !(typeof last === "string" && last < enough)) place.page++;
    else { place.down = place.top && !(place.down && place.down > place.top) ? place.top : place.down; next("disputes"); }
  } else {
    // Whoever did not tick this right still gets everything else. A lost one is not taken off then.
    const said = await get(link, "disputes", [["status", "lost"], ["status", "won"], ["sorting", "-created_at"], ...pages()], question, place).catch(error => { if (because(error, "rights")) return { items: [] }; throw error; });
    for (const item of said.items) reading(told, "dispute", item, () => readDispute(told, item, link.test));
    if (!isLast(said, place.page) && (place.past || place.month)) place.page++; else done = true;
  }
  return { told, place: JSON.stringify(done ? begin(now, place) : place), done, past, at };
}

/** The orders since then. When there are more than fit in one answer, the older ones wait for the next round. */
async function newest(link: Link, place: string | null, { since, signal }: { since: Date; signal?: AbortSignal }) {
  const told = nothing(), { items } = await get(link, "orders", [...statuses, ["created_after", since.toISOString()], ["sorting", "-created_at"], ["page", "1"], ["limit", String(LIMIT)]], { signal }, { gone: keptPlace<Place>(place)?.gone });
  for (const item of items.reverse()) reading(told, "payment", item, () => readOrder(told, item, link.test));
  return { told };
}

export const polar: PaymentProvider = {
  id: "polar", name: "Polar", rights: RIGHTS, names: true,
  fields: [{ name: "key", label: "Access token", example: "polar_oat_…", secret: true }],
  steps: (test = false) => [
    `Open ${polarAt(test).slice(8)} and look at the name of the organization on the page. It has to be the one that sells on this site.`, "Go to Settings, Access Tokens, and press Create token.", "Set Expiration to No expiration. Otherwise the connection ends after 30 days.",
    `Tick ${RIGHTS.join(", ")} and ${DISPUTES}, and nothing that ends in write.`, "Press Create Token, copy it and paste it here. Polar shows it once.",
  ],
  quick: ["Check that the right organization stands on top.", "Under Expiration choose No expiration, or it ends after 30 days.", "Create it, copy it, and paste it here."],
  // Polar made this page for a program of its own. It is the page of the steps with the name and the rights filled in.
  keyPage: (test = false) => `${polarAt(test)}/to/dashboard/cli/token?name=FrondSight&scopes=${[...RIGHTS, DISPUTES].join(",")}`,
  wrong: given => (/^polar_oat_[A-Za-z0-9_-]{20,200}$/.test(given.key?.trim() ?? "") ? null : "A token of Polar begins with polar_oat_. Copy all of it."),
  async check(given, { signal } = {}) {
    const key = given.key.trim(), question = { signal, soon: true };
    const look = async (test: boolean, path: string, limit = LIMIT): Promise<any[] | null> => { try { return (await get({ key, test }, path, [["sorting", "-created_at"], ["limit", String(limit)]], question)).items; } catch (error) { if (because(error, "rights")) return null; throw error; } };
    // A token does not say whether it belongs to the sandbox.
    let test = false;
    const orders = await look(false, "orders").catch(error => { if (!because(error, "key")) throw error; test = true; return look(true, "orders"); })
      .catch(error => { throw because(error, "key") ? new PaymentProblem("key", "Polar does not know this token. Look whether you copied all of it, or make a new one.") : error; });
    const refunds = await look(test, "refunds", 1), disputes = await look(test, "disputes", 1), subscriptions = await get({ key, test }, "subscriptions", [["sorting", "-started_at"], ["limit", String(LIMIT)]], question).then(said => said.items as any[]).catch(error => { if (because(error, "rights")) return null; throw error; });
    if (!orders || !subscriptions || !refunds) throw new PaymentProblem("rights", `The token may not read everything that is needed. Open it in Polar under Settings, Access Tokens, tick ${[!orders && RIGHTS[0], !subscriptions && RIGHTS[1], !refunds && RIGHTS[2]].filter(Boolean).join(" and ")}, and save. Then paste it here again.`);
    const seen = [...orders, ...subscriptions].map(thing);
    return {
      link: { key, secret: null, settings: {}, test }, name: null, shop: [...seen.map(item => idOf(thing(item.product).organization_id)), idOf(refunds[0]?.organization_id)].find(Boolean) ?? null, until: null, writes: null,
      without: disputes ? [] : [`Money that a buyer took back through the bank is not taken off here, because the token may not read disputes. For that, tick ${DISPUTES} as well.`],
      brands: [...new Map(seen.flatMap(nameOf).map(product => [product.id, product])).values()],
    };
  },
  verify({ headers, body }, { secret }, now) {
    // A secret from before September 2026 is the key as it stands, and a newer one holds it in base64. Neither says which it is.
    const id = secret ? standardId(headers, body, [standardKey(secret), secret], now) : null;
    return id ? { id, timed: true } : null;
  },
  read: ({ body }, { test }) => tellTo(body, (told, said) => {
    const data = thing(said.data), what = String(said.type).split(".")[0];
    if (what === "order") reading(told, "payment", data, () => readOrder(told, data, test));
    if (what === "refund") reading(told, "refund", data, () => readRefund(told, data, test));
    if (what === "dispute") reading(told, "dispute", data, () => readDispute(told, data, test));
    if (what === "subscription") reading(told, "subscription", data, () => readSubscription(told, data, test));
  }),
  list, newest,
  hook: {
    events: ["order.paid", "order.refunded", "refund.created", "refund.updated", "subscription.created", "subscription.updated", "subscription.migrated", "dispute.updated"],
    words: (address, test = false) => [`Open ${polarAt(test).slice(8)}, go to Settings, Webhooks, and press Add Endpoint.`, `Paste this address: ${address}`, "Leave Format on Raw, and tick the events that stand here.", "Press Create, then Copy Secret, and paste the secret here. Polar shows it once."],
  },
  knows: (link, { id }, { signal } = {}) => get(link, `orders/${id}`, [], { signal, soon: true }).then(() => true, notThere),
  visitIn: object => { const { data, metadata, subscription } = thing(object); return visitFrom(thing(data).metadata, metadata, thing(subscription).metadata); },
};
