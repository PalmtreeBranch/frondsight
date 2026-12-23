/**
 * Paddle sells in its own name. Amounts are text in the smallest unit of the currency, with tax inside of what was paid.
 * Payments can be asked for by when they changed, subscriptions and what went back cannot. It counts questions by the
 * address that they come from and not by the key, so everybody who is connected here shares one line.
 */
import { isFresh, signedBy } from "../core/signature.ts";
import type { Status } from "../ingest/subscriptions.ts";
import { fromMinor } from "../stripe/amounts.ts";
import { ask, because, jsonOf, notThere, PaymentProblem, type Question } from "./ask.ts";
import { currencyOf, idOf, listOf, minorOf, must, periodOf, productOf, thing, timeOf, visitFrom, whoseOf } from "./common.ts";
import { keptPlace, reading, tellTo } from "./reading.ts";
import { nothing, type Asking, type Bill, type Dispute, type Link, type Page, type PaymentProvider, type Reason, type Refund, type Told } from "./types.ts";

const RIGHTS = ["transaction.read", "subscription.read", "adjustment.read"], DAY = 86_400_000;
const KEY = /^pdl_(live|sdbx)_(apikey_[a-z\d]{26})_[a-zA-Z\d]{22}_[a-zA-Z\d]{3}$/;
const STATUS = new Map<unknown, Status>([["trialing", "trial"], ["active", "active"], ["past_due", "late"], ["paused", "paused"], ["canceled", "ended"]]);
const REASON = new Map<unknown, Reason>([["web", "new"], ["api", "new"], ["subscription_recurring", "renewal"], ["subscription_update", "change"]]);
const REFUND = new Map<unknown, Refund["state"]>([["approved", "done"], ["pending_approval", "open"], ["rejected", "off"], ["reversed", "off"]]);
/** What a bank took back. A warning moves the money as well, and only one of the two comes. What Paddle wins back is an entry of its own, and the first one is `reversed` then. */
const DISPUTE = new Map<unknown, Dispute["state"]>([["chargeback", "lost"], ["chargeback_warning", "lost"], ["chargeback_reverse", "won"], ["chargeback_warning_reverse", "won"]]);
const page = (test: boolean) => `https://${test ? "sandbox-" : ""}vendors.paddle.com`;

// ---- What the objects say ----

const sum = <T>(list: T[], amount: (item: T) => number) => list.reduce((all, item) => all + amount(item), 0);
const cycleOf = (cycle: any) => (cycle ? periodOf(cycle.interval, cycle.frequency) : null), priceOf = (item: any) => (minorOf(thing(thing(item.price).unit_price).amount) ?? 0) * (minorOf(item.quantity) ?? 1);
/** A line for the rest of a period. */
const isPart = (line: any) => Boolean(line.proration) && Number(line.proration.rate) !== 1;

function bills(object: any, subscription: string, currency: string): Bill[] {
  const cycles = new Map(listOf(object.items).map(item => [thing(item?.price).id, cycleOf(thing(item?.price).billing_cycle)])), lines = listOf(thing(object.details).line_items).map(thing).filter(line => cycles.get(line.price_id)), whole = lines.filter(line => !isPart(line));
  const plan = nameOf(whole.length ? whole : lines)[0]?.name ?? null, bill = (at: unknown, monthly: number | null, cut?: Bill["cut"]): Bill[] => { const time = timeOf(at); return time ? [{ subscription, at: time, monthly, plan, currency, ...(cut ? { cut } : {}) }] : []; };
  // What is billed for a change counts for the rest of a period only. The next whole bill has the amount.
  if (object.origin === "subscription_update") return bill(object.billed_at, null);
  const changed = [...new Set(lines.filter(isPart).map(line => thing(line.proration.billing_period).starts_at))].flatMap(at => bill(at, null));
  if (!whole.length) return changed;
  const { months } = cycles.get(whole[0].price_id)!, total = sum(whole, line => minorOf(thing(line.totals).subtotal) ?? 0), off = sum(whole, line => minorOf(thing(line.totals).discount) ?? 0), discount = idOf(object.discount_id);
  const monthly = Math.round(total / months), less = monthly - Math.round((total - off) / months);
  return [...changed, ...bill(thing(object.billing_period).starts_at, fromMinor(monthly, currency), discount && less ? { discount, monthly: fromMinor(less, currency) } : undefined)];
}
/** What was sold, the dearest first. */
const nameOf = (lines: any[]) => [...lines].sort((a, b) => (minorOf(thing(b.totals).subtotal) ?? 0) - (minorOf(thing(a.totals).subtotal) ?? 0)).flatMap(line => productOf(thing(line.product).id, thing(line.product).name));

function readTransaction(told: Told, object: any, test: boolean) {
  // One that an import made is only on paper: Paddle takes the first money at the next renewal.
  if (object.status !== "completed" || object.origin === "subscription_import") return;
  const id = must(idOf(object.id), "It has no id."), subscription = idOf(object.subscription_id), currency = must(currencyOf(object.currency_code), "It has no currency."), details = thing(object.details), minor = Math.max(0, must(minorOf(thing(details.totals).grand_total), "It has no amount."));
  // `payments` holds the tries that failed as well, and the name on the card. No more than the time is taken from it.
  const at = must(timeOf(listOf(object.payments).find(payment => payment?.status === "captured")?.captured_at) ?? timeOf(object.billed_at) ?? timeOf(object.created_at), "It has no date."), whose = whoseOf(object.customer_id, [object.custom_data]);
  if (subscription) told.bills.push(...bills(object, subscription, currency));
  if (!minor) { told.people.push({ ...whose, at, checkout: id }); return; }
  told.payments.push({ ...whose, id, at, amount: fromMinor(minor, currency), currency, reason: subscription ? REASON.get(object.origin) ?? "manual" : null, subscription, products: nameOf(listOf(details.line_items).map(thing)), checkout: id, test });
}

/** What is paid again and again. All of it is switched off while a subscription is paused, and still worth what it was. */
const itemsOf = (object: any) => { const again = listOf(object.items).map(thing).filter(item => item.recurring), active = again.filter(item => item.status !== "inactive"); return (active.length ? active : again).sort((a, b) => priceOf(b) - priceOf(a)); };
const lastingOf = (object: any) => { const discount = thing(object.discount); return discount.type === "recurring" && !discount.ends_at ? idOf(discount.id) : null; };
/** Whether the prices alone say what comes in: without tax, in this currency, the same in every country, and nothing taken off. */
const isPlain = (object: any) => !object.discount && itemsOf(object).every(({ price }) => thing(price).tax_mode === "external" && !listOf(price.unit_price_overrides).length && thing(price.unit_price).currency_code === object.currency_code);
const isMore = (item: any) => Boolean(thing(item.price).billing_cycle) && !isPart(item), shape = (items: any[]) => items.map(item => `${thing(item.price).id} ${item.quantity} ${thing(thing(item.price).unit_price).amount}`).sort().join();

/** `last` is the newest bill of the subscription. It is worth as much as the bill says, as long as both are about the same things. */
function readSubscription(told: Told, object: any, test: boolean, last?: any) {
  const id = must(idOf(object.id), "It has no id."), status = must(STATUS.get(object.status), "Its status is not known here."), currency = must(currencyOf(object.currency_code), "It has no currency."), period = must(cycleOf(object.billing_cycle), "Its period is not known here.");
  const startedAt = must(timeOf(object.started_at) ?? timeOf(object.created_at), "It has no date."), at = timeOf(object.updated_at) ?? startedAt, items = itemsOf(object), lasting = lastingOf(object), planned = thing(object.scheduled_change), leaves = planned.action === "cancel";
  const totals = thing(thing(object.recurring_transaction_details).totals), exact = minorOf(totals.subtotal), price = sum(items, priceOf), bill = last && shape(listOf(last.items).filter(isMore)) === shape(items) ? bills(last, id, currency).at(-1) : undefined;
  // The first bill of a trial is about the same things, for nothing.
  const billed = bill && currencyOf(last.currency_code) === currency && (bill.monthly || !price) ? bill.monthly! - (bill.cut && bill.cut.discount === lasting ? bill.cut.monthly : 0) : null;
  const monthly = exact !== null ? fromMinor(Math.round((exact - (lasting ? minorOf(totals.discount) ?? 0 : 0)) / period.months), currency) : billed ?? fromMinor(Math.round(price / period.months), currency);
  told.subscriptions.push({
    ...whoseOf(object.customer_id, [object.custom_data]), id, at, status, currency, monthly, ...(exact === null && billed === null && !isPlain(object) ? { rough: true } : {}), interval: period.interval, quantity: minorOf(items[0]?.quantity), products: items.flatMap(item => productOf(thing(item.product).id, thing(item.product).name)),
    // Nobody says when it was called off. Nothing else changes between that and the end.
    startedAt, trialEndsAt: listOf(object.items).map(item => timeOf(thing(item?.trial_dates).ends_at)).find(Boolean) ?? null, canceledAt: leaves ? at : timeOf(object.canceled_at), endsAt: leaves ? timeOf(planned.effective_at) : null, endedAt: status === "ended" ? timeOf(object.canceled_at) ?? at : null, pausedAt: timeOf(object.paused_at),
    why: null, lasting: lasting ? [lasting] : [], before: object.import_meta ? { id: idOf(thing(object.import_meta).external_id), at: timeOf(object.created_at) ?? startedAt } : null, test,
  });
}

function readAdjustment(told: Told, object: any, test: boolean) {
  const dispute = DISPUTE.get(object.action), state = must(REFUND.get(object.status), "Its status is not known here.");
  // A credit moves no money: it is taken off the next bill, and that one is smaller then.
  if (!dispute && object.action !== "refund") return;
  const currency = must(currencyOf(object.currency_code), "It has no currency."), minor = Math.abs(must(minorOf(thing(object.totals).total), "It has no amount."));
  const went = { id: must(idOf(object.id), "It has no id."), at: must(timeOf(object.created_at), "It has no date."), amount: fromMinor(minor, currency), currency, payment: must(idOf(object.transaction_id), "It names no transaction."), customer: idOf(object.customer_id), test };
  if (!dispute) told.refunds.push({ ...went, state });
  else told.disputes.push({ ...went, state: object.status === "reversed" ? "won" : object.status === "approved" ? dispute : "open" });
}

// ---- Asking ----

/** Where a round is. A moment stays the text that Paddle wrote: it has nine decimals, and a `Date` three. */
interface Place {
  list: "subscriptions" | "transactions" | "adjustments"; /** The first round, which reads everything. */ past: boolean; /** The id on which the last page ended. */ after?: string;
  /** When this round began, and when the last complete one did. */ began: string; last?: string;
  /** Transactions that changed from here on. */ from?: string;
  /** What went back is read down to this id. For the next round: the newest one, and the oldest that is not decided yet. */ down?: string; top?: string; open?: string;
}
type Params = [name: string, value: string][];

async function get(link: Pick<Link, "key" | "test">, path: string, params: Params, question: Question): Promise<any> {
  const hosts = ["api.paddle.com", "sandbox-api.paddle.com"], answer = await ask({ name: "Paddle", line: link.test ? "paddle test" : "paddle", perMinute: 240, hosts, headers: { authorization: `Bearer ${link.key}`, "paddle-version": "1", "skip-count": "true" } }, `https://${hosts[link.test ? 1 : 0]}/${path}${params.length ? `?${new URLSearchParams(params)}` : ""}`, question);
  if (answer.ok) return jsonOf("Paddle", answer);
  let code: unknown;
  try { code = thing(thing(answer.json()).error).code; } catch { /* The status says enough. */ }
  // A key that is not known gets 403 here, and so does one that may not read something.
  if (answer.status === 403 && code === "forbidden") throw new PaymentProblem("rights", `The key may not read ${path.split("/")[0]}. Make a new one in Paddle that may read ${RIGHTS.join(", ")}, and paste it here.`);
  if (answer.status === 401 || answer.status === 403) throw new PaymentProblem("key", "Paddle does not know this key any more. It has expired, or was revoked over there. Make a new one without an expiry date and paste it here.");
  throw new PaymentProblem("strange", `Paddle answered with ${answer.status}.`, null, answer.status);
}
async function pageOf(link: Pick<Link, "key" | "test">, path: string, params: Params, question: Question): Promise<{ items: any[]; after: string | null }> {
  const said = await get(link, path, params, question), next = thing(thing(said.meta).pagination);
  if (!Array.isArray(said.data)) throw new PaymentProblem("strange", "Paddle answered without the list it was asked for.");
  // `next` is there on the last page as well. Of the address in it only the id is taken, so that the key goes nowhere else.
  const after = next.has_more === true && typeof next.next === "string" && URL.canParse(next.next) ? idOf(new URL(next.next).searchParams.get("after")) : null;
  return { items: said.data, after: said.data.length ? after ?? (next.has_more === true ? idOf(said.data.at(-1)?.id) : null) : null };
}

/** The newest bill for a whole period of each of these subscriptions, thirty at a time. A page can hold several of the same, so whoever is missing is asked for again. */
async function lastBills(link: Link, ids: string[], question: Question): Promise<Map<string, any>> {
  const found = new Map<string, any>();
  for (let index = 0; index < ids.length; index += 30) for (let left = ids.slice(index, index + 30); left.length;) {
    const { items, after } = await pageOf(link, "transactions", [["subscription_id", left.join()], ["status", "completed"], ["origin", "web,api,subscription_recurring"], ["order_by", "billed_at[DESC]"], ["per_page", "30"]], question);
    for (const item of items) { const id = idOf(item?.subscription_id); if (id && !found.has(id)) found.set(id, item); }
    const missing = left.filter(id => !found.has(id));
    if (!after || missing.length === left.length) break;
    left = missing;
  }
  return found;
}

const begin = (now: Date, last?: Place): Place => ({ list: "subscriptions", past: !last, began: now.toISOString(), last: last?.began, from: last?.from, down: last?.open ?? last?.down });

async function list(link: Link, text: string | null, { since = null, now = new Date(), signal }: Asking = {}): Promise<Page> {
  const place = keptPlace<Place>(text) ?? begin(now), told = nothing(), question = { signal, past: place.past }, { past } = place, on: Params = place.after ? [["after", place.after]] : [];
  let done = false, at: Date | null = null;
  if (place.list === "subscriptions") {
    const { items, after } = await pageOf(link, "subscriptions", [...on, ["per_page", past ? "50" : "200"]], question);
    // For most prices only a bill says how much of them is tax. That is looked up for the ones that run, and only when something happened.
    const changed = (item: any) => !place.last || !(Date.parse(item.updated_at) < Date.parse(place.last) - 3_600_000), wanted = items.filter(item => idOf(item?.id) && STATUS.has(item.status) && item.status !== "canceled" && !isPlain(item) && changed(item)).map(item => item.id as string);
    const last = await lastBills(link, wanted, question);
    for (const item of items) {
      const bill = last.get(item?.id), before = told.subscriptions.length;
      reading(told, "subscription", item, () => readSubscription(told, item, link.test, bill));
      // No bill yet, as in a trial, or something changed after it: Paddle works out the next one, unless none is to come.
      if (told.subscriptions.length === before || !told.subscriptions[before].rough || !wanted.includes(item.id) || ["cancel", "pause"].includes(thing(item.scheduled_change).action)) continue;
      const object = thing((await get(link, `subscriptions/${item.id}`, [["include", "recurring_transaction_details"]], question)).data);
      if (object.id === item.id) { told.subscriptions.length = before; reading(told, "subscription", object, () => readSubscription(told, object, link.test, bill)); }
    }
    place.after = after ?? undefined;
    if (!after) { place.list = "transactions"; if (!place.from) place.from = (since ?? new Date(Date.UTC(2012, 0, 1))).toISOString(); }
  } else if (place.list === "transactions") {
    const { items, after } = await pageOf(link, "transactions", [["status", "completed"], ["order_by", "updated_at[ASC]"], ["updated_at[GTE]", place.from!], ...on, ["per_page", "30"]], question);
    for (const item of items) reading(told, "payment", item, () => readTransaction(told, item, link.test));
    const last = items.findLast(item => timeOf(item?.updated_at))?.updated_at as string | undefined;
    at = timeOf(last);
    // On from the last moment and not after the last id: whatever changes in between moves to the end, and everything up to there would be skipped.
    if (after && last && last > place.from!) { place.from = last; place.after = undefined; }
    else if (after) place.after = after;
    else {
      // The next round begins a little earlier, for one that was written down late.
      if (last) place.from = new Date(timeOf(last)!.getTime() - 10 * 60_000).toISOString();
      place.after = undefined; place.list = "adjustments";
    }
  } else {
    const { items, after } = await pageOf(link, "adjustments", [["action", ["refund", ...DISPUTE.keys()].join()], ["order_by", "id[DESC]"], ...on, ["per_page", "50"]], question);
    for (const item of items) reading(told, "refund", item, () => {
      readAdjustment(told, item, link.test);
      if (!place.top || item.id > place.top) place.top = item.id;
      // Paddle looks at most refunds before the money goes back. Until then they are asked for again.
      if (item.status === "pending_approval" && Date.parse(item.created_at) > now.getTime() - 60 * DAY && !(place.open && place.open < item.id)) place.open = item.id;
    });
    const last = items.at(-1), enough = (place.down && last?.id < place.down) || (since && (timeOf(last?.created_at) ?? since) < since);
    if (after && !enough) place.after = after;
    else { done = true; place.down = place.top && !(place.down && place.down > place.top) ? place.top : place.down; }
  }
  return { told, place: JSON.stringify(done ? begin(now, place) : place), done, past, at };
}

/** What was paid since then. When there is more than fits in one answer, the older ones wait for the next round. */
async function newest(link: Link, _place: string | null, { since, signal }: { since: Date; signal?: AbortSignal }) {
  const told = nothing(), { items } = await pageOf(link, "transactions", [["status", "completed"], ["order_by", "updated_at[DESC]"], ["updated_at[GTE]", since.toISOString()], ["per_page", "30"]], { signal });
  for (const item of items.reverse()) reading(told, "payment", item, () => readTransaction(told, item, link.test));
  return { told };
}

export const paddle: PaymentProvider = {
  id: "paddle", name: "Paddle", rights: RIGHTS,
  fields: [{ name: "key", label: "API key", example: "pdl_live_apikey_…", secret: true }],
  steps: (test = false) => [
    `Open ${page(test).slice(8)}, go to My account, Settings, Authentication, and open the tab API keys.`, "Press New API key and give it a name, such as FrondSight.", "Empty the expiry date. Paddle sets 90 days, and the connection would end with them. Leave Rotatable off.",
    `Tick ${RIGHTS.join(", ")}, and nothing that ends in write.`, "Press Save, copy the key and paste it here. Paddle shows it once.",
  ],
  keyPage: (test = false) => `${page(test)}/settings/authentication`,
  wrong(given) {
    const key = given.key?.trim() ?? "";
    if (KEY.test(key)) return null;
    if (/^(live|test)_[a-z\d]{20,}$/i.test(key)) return "This is the token for the checkout on your own pages. An API key begins with pdl_live_apikey_ or pdl_sdbx_apikey_.";
    if (/^[a-z\d]{50}$/.test(key)) return "This is a key of the old kind, which can do everything. Make a new one that can only read.";
    return "A key of Paddle begins with pdl_live_apikey_ or pdl_sdbx_apikey_ and has 69 characters. Copy all of it.";
  },
  async check(given, { signal } = {}) {
    const key = given.key.trim(), [, kind, id] = KEY.exec(key) ?? [], link = { key, test: kind === "sdbx" }, question = { signal, soon: true };
    // The address of the API itself says what a key may do, to any key and also without one.
    const caller = thing(thing((await get(link, "", [], question)).data).caller), has: string[] = listOf(caller.permissions).filter(right => typeof right === "string"), writes = has.filter(right => !right.endsWith(".read")), missing = RIGHTS.filter(right => !has.includes(right));
    if (!caller.account) throw new PaymentProblem("key", "Paddle does not know this key. Look whether you copied all of it, or make a new one.");
    if (writes.length) throw new PaymentProblem("writes", `This key can do more than read: ${writes.slice(0, 4).map(right => right.slice(0, 60)).join(", ")}${writes.length > 4 ? " and more" : ""}. Make one that can only read, so that nothing over there can be changed with it.`);
    if (missing.length) throw new PaymentProblem("rights", `The key may not read everything that is needed. Make a new one that has ${missing.join(" and ")} as well.`);
    // A key may always look at itself. Only one page of the documentation says so, so a no means that nobody knows.
    const until = await get(link, `api-keys/${id}`, [], question).then(said => timeOf(thing(said.data).expires_at)).catch(error => { if (because(error, "rights") || because(error, "key") || because(error, "strange")) return null; throw error; });
    const subscriptions = (await pageOf(link, "subscriptions", [["per_page", "200"]], question)).items, transactions = (await pageOf(link, "transactions", [["status", "completed"], ["per_page", "30"]], question)).items;
    const sold = [...subscriptions.flatMap(item => listOf(item?.items)), ...transactions.flatMap(item => listOf(thing(item?.details).line_items))].flatMap(item => productOf(thing(item?.product).id, thing(item?.product).name));
    return { link: { key, secret: null, settings: {}, test: link.test }, name: null, shop: idOf(caller.account.id), until, writes: false, without: [], brands: [...new Map(sold.map(product => [product.id, product])).values()] };
  },
  verify({ headers, body }, { secret }, now) {
    const parts = (headers.get("paddle-signature") ?? "").slice(0, 2_000).split(";").map(part => part.split("=", 2)), time = parts.find(([name]) => name === "ts")?.[1];
    if (!isFresh(time, now) || !signedBy([secret], `${time}:${body}`, parts.flatMap(([name, value]) => (name === "h1" ? [value] : [])))) return null;
    return { id: idOf(/"event_id"\s*:\s*"([^"]+)"/.exec(body)?.[1]), timed: true };
  },
  read: ({ body }, { test }) => tellTo(body, (told, said) => {
    const data = thing(said.data), what = String(said.event_type).split(".")[0];
    if (what === "transaction") reading(told, "payment", data, () => readTransaction(told, data, test));
    if (what === "subscription") reading(told, "subscription", data, () => readSubscription(told, data, test));
    if (what === "adjustment") reading(told, "refund", data, () => readAdjustment(told, data, test));
  }),
  list, newest,
  hook: {
    events: ["transaction.completed", "subscription.created", "subscription.updated", "subscription.canceled", "subscription.imported", "adjustment.created", "adjustment.updated"],
    words: (address, test = false) => [`Open ${page(test).slice(8)}, go to Events, Notifications, and press New destination. Ten of them can be active.`, `Leave the type on URL, and paste this address: ${address}`, "Tick the events that stand here, and press Save destination.", "Open the menu of the new destination, press Edit destination, copy the secret key and paste it here."],
  },
  knows: (link, { id }, { signal } = {}) => get(link, `transactions/${id}`, [], { signal, soon: true }).then(() => true, notThere),
  linkTo: (customer, { test }) => `${page(test)}/customers-v2/${encodeURIComponent(customer)}`,
  visitIn: object => { const { data, custom_data, customData } = thing(object); return visitFrom(thing(data).custom_data, custom_data, customData); },
};
