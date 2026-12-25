/**
 * Creem sells in its own name. Its list has the money and the past, and knows no visit, no date of a refund, and nothing
 * that tells a first payment from a renewal. Its messages know all three, and no past. So both are read, and meet in the
 * id of the transaction. Which payment is which `keep` works out, from the periods that were paid for.
 *
 * An install that nobody can reach from outside has the messages wait over there, for up to a day, and fetches them.
 */
import { signedBy, standardId, standardKey } from "../core/signature.ts";
import type { Status } from "../ingest/subscriptions.ts";
import { fromMinor, monthsBetween } from "../stripe/amounts.ts";
import { ask, because, jsonOf, lineFor, PaymentProblem, type Question } from "./ask.ts";
import { currencyOf, idOf, listOf, minorOf, must, periodOf, productOf, round, thing, timeOf, visitFrom, whoseOf } from "./common.ts";
import { keptPlace, reading, tellTo } from "./reading.ts";
import { nothing, type Asking, type Link, type Page, type PaymentProvider, type Told } from "./types.ts";

const DAY = 86_400_000, /** So many pages of subscriptions are read in every round. */ FEW = 3, /** So many messages are fetched at once, and each one is confirmed with a question of its own. */ FETCH = 25;
/** With these, money came in, whatever became of it. */
const CAME = new Set<unknown>(["paid", "refunded", "partialRefund", "chargeback", "chargedBack"]), GONE = new Set<unknown>(["refunded", "chargeback", "chargedBack"]);
/** Unpaid is what is left after the last try to get the money. Creem works with Stripe, and there it counts as paused as well. */
const STATUS = new Map<unknown, Status>([["active", "active"], ["trialing", "trial"], ["scheduled_cancel", "active"], ["past_due", "late"], ["expired", "late"], ["unpaid", "paused"], ["paused", "paused"], ["canceled", "ended"]]);
/** A subscription has one discount at most, and a payment does not say which. */
const CUT = "discount";

// ---- What the objects say ----

/** Something can stand there whole, or as its id alone. */
const idIn = (value: unknown): string | null => idOf(typeof value === "string" ? value : thing(value).id);
/** What a message says around a payment. The list has none of it. */
interface Around { customer?: any; metadata?: unknown[]; product?: any; subscription?: any; at?: Date | null }
const whoseIs = ({ customer, metadata = [] }: Around) => whoseOf(idIn(customer), metadata, thing(customer).external_id);

/** `now` is the time that money which went back gets, for nobody says when that was. */
function readPayment(told: Told, object: any, test: boolean, now: Date | null, around: Around = {}) {
  if (!CAME.has(object.status)) return;
  const id = must(idOf(object.id), "It has no id."), at = must(timeOf(object.created_at), "It has no date."), currency = must(currencyOf(object.currency), "It has no currency."), minor = minorOf(object.amount_paid) ?? 0, tax = minorOf(object.tax_amount) ?? 0, off = Math.max(0, minorOf(object.discount_amount) ?? 0);
  const customer = around.customer ?? object.customer, whose = whoseIs({ ...around, customer }), subscription = idIn(object.subscription), from = timeOf(object.period_start), to = timeOf(object.period_end), period = from && to && to > from ? { from, to } : null;
  if (minor <= 0) { told.people.push({ ...whose, at }); return; }
  const amount = round(fromMinor(minor, currency)), mode = object.mode === undefined ? test : object.mode !== "prod";
  told.payments.push({ ...whose, id, at, amount, currency, reason: null, subscription, ...(subscription && period ? { period } : {}), products: productOf(idIn(around.product), thing(around.product).name), checkout: idIn(object.order), test: mode });
  if (subscription && period) {
    const months = monthsBetween(period.from.getTime() / 1000, period.to.getTime() / 1000), monthly = (part: number) => round(fromMinor(part, currency) / months, 4);
    told.bills.push({ subscription, at: period.from, monthly: monthly(Math.max(0, minor - tax) + off), plan: productOf(idIn(around.product), thing(around.product).name)[0]?.name ?? null, currency, ...(off ? { cut: { discount: CUT, monthly: monthly(off) } } : {}), of: { payment: id, months } });
  }
  const back = minorOf(object.refunded_amount) ?? (GONE.has(object.status) ? minor : 0);
  if (back > 0) told.refunds.push({ id: `${id}:back:${back}`, at: now ?? at, rough: true, amount: round(fromMinor(back, currency)), currency, payment: id, customer: whose.customer, sum: true, state: "done", test: mode });
}

/** The nearest moment at which a period can begin that is counted from `start` on, as a distance in milliseconds. */
function besides(start: Date, months: number, moment: Date): number {
  const whole = Number.isInteger(months), many = Math.max(0, Math.round((moment.getTime() - start.getTime()) / (months * 30.4375 * DAY)));
  if (!whole) return Math.abs(start.getTime() + many * months * 30.4375 * DAY - moment.getTime());
  // The 31st is the last day of a shorter month.
  const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + many * months + 1, 0)).getUTCDate();
  return Math.abs(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + many * months, Math.min(start.getUTCDate(), last), start.getUTCHours(), start.getUTCMinutes()) - moment.getTime());
}

function readSubscription(told: Told, object: any, test: boolean) {
  // What was begun and never paid is no subscription.
  if (object.status === "incomplete" || object.status === "incomplete_expired") return;
  const id = must(idOf(object.id), "It has no id."), known = must(STATUS.get(object.status), "Its status is not known here."), startedAt = must(timeOf(object.created_at), "It has no date."), at = timeOf(object.updated_at) ?? startedAt, product = thing(object.product), discount = thing(object.discount), paid = thing(object.last_transaction);
  const period = must(periodOf(product.recurring_interval ?? String(product.billing_period).replace(/^every-/, ""), product.recurring_interval_count ?? 1), "Its period is not known here."), currency = must(currencyOf(product.currency), "It has no currency."), price = must(minorOf(product.price), "It has no price."), units = minorOf(thing(listOf(object.items)[0]).units) ?? 1;
  const from = timeOf(object.current_period_start_date), until = timeOf(object.current_period_end_date), canceled = timeOf(object.canceled_at), days = minorOf(product.trial_period_days) ?? 0, planned = days > 0 ? new Date(startedAt.getTime() + days * DAY) : null, leaves = object.status === "scheduled_cancel";
  // Only the product says how long a trial is, and that can have changed since. There was one when the periods are counted from its end.
  const tried = planned && from && from.getTime() > startedAt.getTime() + DAY && besides(planned, period.months, from) < Math.min(1.5 * DAY, besides(startedAt, period.months, from)) ? planned : null;
  // Once it is called off, or the card turned out to be empty, the status no longer says that this period is the trial. It is, when it lasts from the beginning until the trial ends. A month that was paid can be just as long, and has a payment.
  const alike = from && until && Math.abs((until.getTime() - from.getTime()) / DAY - period.months * 30.4375) <= 3.5, first = known !== "trial" && object.status !== "active" && planned && from && until
    && Math.abs(from.getTime() - startedAt.getTime()) < DAY && Math.abs(until.getTime() - planned.getTime()) < 1.5 * DAY && !(alike && (idOf(object.last_transaction_id) ?? idIn(object.last_transaction))) ? until : null, status: Status = first && leaves ? "trial" : known;
  const lasts = discount.duration === "forever", off = minorOf(discount.amount) ?? 0, full = price * units, left = !lasts ? full : discount.type === "percentage" ? full * (100 - Math.min(100, Math.max(0, off))) / 100 : Math.max(0, full - off);
  // With the tax inside of the price, the last payment tells how much of it that is.
  const inside = product.tax_mode === "inclusive", sum = minorOf(paid.amount_paid) ?? 0, tax = minorOf(paid.tax_amount), net = !inside ? 1 : sum > 0 && tax !== null && tax >= 0 && tax < sum ? 1 - tax / sum : null;
  // One that ran until the end of its period was changed again at that end. One that was stopped at once was not.
  const ended = status === "ended" ? (until && at >= until ? until : canceled ?? at) : null;
  told.subscriptions.push({
    ...whoseIs({ customer: object.customer, metadata: [object.metadata] }), id, at, status, products: productOf(idIn(object.product), product.name), currency, monthly: round(fromMinor(left, currency) * (net ?? 1) / period.months, 4), ...(net === null ? { rough: true } : {}), interval: period.interval, quantity: units,
    startedAt, trialEndsAt: status === "trial" ? until : first ?? tried, canceledAt: canceled ?? (leaves ? at : null), endsAt: leaves ? until : null, endedAt: ended, pausedAt: status === "paused" ? at : null, why: null, lasting: lasts ? [CUT] : [], before: null, test: object.mode === undefined ? test : object.mode !== "prod",
  });
}

/** A message, from our address or out of the queue. */
function readEvent(told: Told, said: any, test: boolean) {
  const object = thing(said.object), kind = String(said.eventType), at = timeOf(said.created_at), checkout = thing(object.checkout), subscription = thing(object.subscription);
  if (kind === "checkout.completed") reading(told, "payment", object, () => {
    const order = thing(object.order), whose: Around = { customer: object.customer ?? order.customer, metadata: [object.metadata, subscription.metadata] }, id = idIn(order.transaction), when = must(at ?? timeOf(order.created_at), "It has no date.");
    // A free trial and a free product come without a payment. They still say who it is, and where from.
    if (!id) { told.people.push({ ...whoseIs(whose), at: when }); return; }
    const abroad = currencyOf(order.fx_currency);
    readPayment(told, {
      id, status: "paid", created_at: when.getTime(), mode: object.mode, order: order.id, subscription: object.subscription, period_start: subscription.current_period_start_date, period_end: subscription.current_period_end_date,
      ...(abroad ? { amount_paid: order.fx_amount_paid, currency: abroad, tax_amount: order.fx_tax_amount, discount_amount: order.fx_discount_amount } : { amount_paid: order.amount_paid, currency: order.currency, tax_amount: order.tax_amount, discount_amount: order.discount_amount }),
    }, test, null, { ...whose, product: object.product });
  });
  else if (kind === "refund.created" || kind === "dispute.created") reading(told, kind === "refund.created" ? "refund" : "dispute", object, () => {
    const paid = thing(object.transaction), back = minorOf(paid.refunded_amount) ?? must(minorOf(object.refund_amount ?? object.amount), "It has no amount."), id = must(idOf(paid.id), "It names no payment."), when = timeOf(object.created_at) ?? at;
    // The payment stands in there whole, so that one is known even if nothing else ever said so.
    readPayment(told, { ...paid, refunded_amount: 0 }, test, null, { customer: object.customer ?? paid.customer, metadata: [checkout.metadata, subscription.metadata], product: thing(object.order).product });
    if (kind === "refund.created" && object.status !== undefined && object.status !== "succeeded") return;
    const { currency, customer, test: tried } = must(told.payments.at(-1), "Its payment cannot be read.");
    told.refunds.push({ id: `${id}:back:${back}`, at: must(when, "It has no date."), amount: round(fromMinor(back, currency)), currency, payment: id, customer, sum: true, state: "done", test: tried });
  });
  else if (kind.startsWith("subscription.")) {
    reading(told, "subscription", object, () => readSubscription(told, object, test));
    if (kind === "subscription.paid") reading(told, "payment", object.last_transaction, () => readPayment(told, { subscription: object.id, ...thing(object.last_transaction) }, test, null, { customer: object.customer, metadata: [object.metadata], product: object.product }));
  }
}

// ---- Asking ----

type List = "queue" | "subscriptions" | "transactions" | "refunded" | "partialRefund" | "chargeback";
interface Place {
  list: List; page: number; /** The first round, which reads everything. */ past: boolean; /** When this round began, and when the last complete one did. */ began: string; last?: string;
  /** The day on which it last looked further back, and whether this round does. */ day?: string; daily?: boolean; /** How many pages all subscriptions took the last time. */ many?: number;
  /** This list is read from its last page to its first. */ up?: boolean;
}
type Params = [name: string, value: string][];
const iso = (at: number) => new Date(at).toISOString();
const begin = (now: Date, last?: Place): Place => ({ list: "queue", page: 1, past: !last, began: now.toISOString(), last: last?.began, day: last?.day, daily: last?.day !== now.toISOString().slice(0, 10), many: last?.many });
const HOSTS = ["api.creem.io", "test-api.creem.io"], AROUND = 10 * 60_000;

async function get(link: Pick<Link, "key" | "test">, path: string, params: Params, { fast = false, ...question }: Question & { fast?: boolean } = {}): Promise<any> {
  // It names no limit, and asks programs that watch a shop to be sparing. Confirming a message is not looking for anything.
  const answer = await ask({ name: "Creem", line: `${lineFor("creem", link.key)}${fast ? " fast" : ""}`, perMinute: fast ? 300 : 60, hosts: HOSTS, headers: { "x-api-key": link.key, ...(question.body ? { "content-type": "application/json" } : {}) } }, `https://${HOSTS[link.test ? 1 : 0]}/v1/${path}${params.length ? `?${new URLSearchParams(params)}` : ""}`, question);
  if (answer.status === 401 || answer.status === 403) throw new PaymentProblem(answer.status === 401 ? "key" : "rights", `Creem does not take this key for ${path.split("/")[0]}. It was deleted over there, or it may not do that. Make a new one with the rights that stand here, and paste it here.`, null, answer.status);
  if (!answer.ok) throw new PaymentProblem("strange", `Creem answered with ${answer.status}.`, null, answer.status);
  return answer.status === 204 || question.method === "DELETE" ? {} : jsonOf("Creem", answer);
}
/** One page of a list, and how many there are. */
async function pageOf(link: Pick<Link, "key" | "test">, path: string, params: Params, question: Question): Promise<{ items: any[]; pages: number | null; more: boolean }> {
  const said = await get(link, path, params, question), { next_page, total_pages } = thing(said.pagination);
  if (!Array.isArray(said.items)) throw new PaymentProblem("strange", "Creem answered without the list it was asked for.");
  return { items: said.items, pages: Number.isSafeInteger(total_pages) && total_pages >= 0 ? total_pages : null, more: Number(next_page) > 0 };
}

/** The messages that wait in the queue. */
async function waiting(link: Link, question: Question): Promise<{ told: Told; stored?: Page["stored"]; full: boolean }> {
  const items = listOf(thing(await get(link, `webhooks/${link.settings.queue}/events/pending`, [["limit", String(FETCH)]], question)).items), ids = items.flatMap(item => idOf(thing(item).id) ?? []), told = nothing();
  for (const item of items) for (const [name, list] of Object.entries(tellTo(String(thing(item).body), (told, said) => readEvent(told, said, link.test)))) told[name as keyof Told].push(...list as never[]);
  return { told, full: items.length >= FETCH && ids.length > 0, ...(ids.length ? { stored: async () => {
    // One that is not confirmed only comes again.
    try { for (const id of ids) await get(link, `webhooks/${link.settings.queue}/events/${id}/ack`, [], { method: "POST", body: JSON.stringify({ status_code: 200 }), signal: question.signal, tries: 1, fast: true }); } catch (error) { if (!(error instanceof PaymentProblem)) throw error; }
  } } : {}) };
}
/** Somebody deleted the queue over there, or the key may not read it any more. The payments still come from the list. A key that has ended gets the same answer, so the list says which of the two it is. */
const noQueue = (link: Link, question: Question) => async (error: unknown): Promise<null> => {
  if (refused(error)) await pageOf(link, "transactions/search", [["page_size", "1"], ["page_number", "1"]], question);
  else if (!(error instanceof PaymentProblem) || error.status !== 404) throw error;
  return null;
};

/** The messages that wait, which say more, or what was paid since then. When there is more than fits in one answer, the rest waits for the next round. */
async function newest(link: Link, _place: string | null, { since, signal }: { since: Date; signal?: AbortSignal }) {
  const heard = link.settings.queue ? await waiting(link, { signal }).catch(noQueue(link, { signal })) : null, told = nothing();
  if (heard) return heard;
  for (const item of (await pageOf(link, "transactions/search", [["page_size", "100"], ["created_after", since.toISOString()], ["page_number", "1"]], { signal })).items.reverse()) reading(told, "payment", item, () => readPayment(told, item, link.test, new Date()));
  return { told };
}

async function list(link: Link, text: string | null, { since = null, now = new Date(), signal }: Asking = {}): Promise<Page> {
  const place = keptPlace<Place>(text) ?? begin(now);
  // A round begins with its first question. The place for it was written when the last one ended, and what was bought since then would wait for the round after this one.
  if (place.list === "queue") Object.assign(place, { began: now.toISOString(), daily: place.day !== now.toISOString().slice(0, 10) });
  const told = nothing(), { past } = place, { test, settings } = link, question = { signal, past }, later = (at: number) => iso(Math.max(at, since?.getTime() ?? 0));
  const next = (list: List) => { place.list = list; place.page = 1; place.up = undefined; }, whole = past || place.daily || (place.many ?? 0) <= FEW;
  let without: string[] | undefined;
  if (place.list === "queue" && (past || !settings.queue)) next(whole ? "subscriptions" : "transactions");
  let done = false, at: Date | null = null, stored: Page["stored"];
  if (place.list === "queue") {
    const heard = await waiting(link, question).catch(noQueue(link, question));
    if (heard) { Object.assign(told, heard.told); stored = heard.stored; without = []; }
    else without = ["Creem no longer keeps its messages for us, so a purchase that is no subscription shows no visit. Connect Creem once more, and it does again."];
    if (!heard?.full) next(whole ? "subscriptions" : "transactions");
  } else if (place.list === "subscriptions") {
    const { items, more } = await pageOf(link, "subscriptions/search", [["page_size", "100"], ["page_number", String(place.page)]], question);
    for (const item of items) reading(told, "subscription", item, () => readSubscription(told, item, test));
    if (more && items.length) place.page++; else { place.many = place.page; next("transactions"); }
  } else {
    // A bank can take days, so what was not paid yet is looked at again, and once a day further back. A refund and a chargeback can come for half a year. All of that goes from the last round on, because nobody may have asked for weeks: the plan had ended, or the key.
    const from = past ? since?.toISOString() : later(Date.parse(place.last ?? place.began) - (place.list !== "transactions" ? 180 : place.daily ? 14 : 2) * DAY), filter: Params = [["page_size", "100"], ...(from ? [["created_after", from]] : []) as Params, ["created_before", place.began], ...(place.list === "transactions" ? [] : [["status", place.list]]) as Params];
    const read = () => pageOf(link, "transactions/search", [...filter, ["page_number", String(place.page)]], question);
    let page = await read();
    // The newest come first. From the last page to the first, each payment finds the ones before it, and with a fixed end no page moves.
    if (!place.up && place.page === 1 && page.pages !== null && page.pages > 1) { place.up = true; place.page = page.pages; page = await read(); }
    for (const item of [...page.items].reverse()) reading(told, "payment", item, () => readPayment(told, item, test, past ? null : now));
    at = place.list === "transactions" ? timeOf(thing(page.items[0]).created_at) : null;
    if (place.up ? place.page > 1 : page.more && page.items.length > 0) place.page += place.up ? -1 : 1;
    else {
      const order: List[] = place.daily && !past ? ["transactions", "refunded", "partialRefund", "chargeback"] : ["transactions"], following = order[order.indexOf(place.list) + 1];
      if (following) next(following); else done = true;
    }
    if (done && place.daily) place.day = place.began.slice(0, 10);
  }
  return { told, place: JSON.stringify(done ? begin(now, place) : place), done, past, at, ...(without ? { without } : {}), ...(stored ? { stored } : {}) };
}

const EVENTS = ["checkout.completed", "refund.created", "dispute.created", "subscription.paid", "subscription.active", "subscription.trialing", "subscription.update", "subscription.scheduled_cancel", "subscription.canceled", "subscription.past_due", "subscription.unpaid", "subscription.paused"];
const refused = (error: unknown): error is PaymentProblem => error instanceof PaymentProblem && (error.status === 401 || error.status === 403);
export const creem: PaymentProvider = {
  id: "creem", name: "Creem", rights: ["transactions:read", "subscriptions:read", "webhooks:read", "webhooks:write"],
  fields: [{ name: "key", label: "API key", example: "creem_…", secret: true }],
  steps: (test = false) => [`Open the dashboard of Creem${test ? ", and switch on Test Mode at the bottom of the menu" : ""}.`, "Go to Developers, API Keys, and make a new key. Write FrondSight as its name.", "Switch Full access off. In the table, tick Read for Subscriptions and Transactions, and Read and Write for Webhooks.", "Press Create key, copy it and paste it here."],
  keyPage: () => "https://www.creem.io/dashboard/developers",
  wrong(given) {
    const key = given.key?.trim() ?? "";
    if (/^whsec_/.test(key)) return "This is the signing secret of a webhook. The API key begins with creem_ and stands under Developers, API Keys.";
    return /^creem_[A-Za-z0-9_-]{12,200}$/.test(key) ? null : "A key of Creem begins with creem_. Copy all of it.";
  },
  async check(given, { signal } = {}) {
    const key = given.key.trim(), test = key.startsWith("creem_test_"), question = { signal, soon: true }, look = async (path: string): Promise<any[] | null> => { try { return (await pageOf({ key, test }, path, [["page_size", "1"], ["page_number", "1"]], question)).items; } catch (error) { if (refused(error)) return null; throw error; } };
    const payments = await look("transactions/search"), subscriptions = await look("subscriptions/search");
    // It has one answer for a key that it does not know and for one that may not do something.
    if (!payments && !subscriptions) throw new PaymentProblem("key", "Creem does not take this key. Look whether you copied all of it, or make a new one with the rights that stand here.");
    if (!payments || !subscriptions) throw new PaymentProblem("rights", `The key may not read ${payments ? "subscriptions" : "transactions"}. Make a new one with the rights that stand here.`);
    const hooks = await look("webhooks");
    return {
      link: { key, secret: null, settings: {}, test }, name: null, shop: idOf(thing(hooks?.[0]).store_id), until: null, writes: null,
      without: hooks ? [] : ["A purchase that is no subscription shows no visit, because only a message of Creem names it, and the key may not set those up. Give it Read and Write for Webhooks, or add our address by hand."], brands: [],
    };
  },
  verify({ headers, body }, { secret }, now) {
    if (!secret) return null;
    // Its own library already looks for this way first, and its documentation knows only the other one.
    if (headers.has("webhook-signature")) { const id = standardId(headers, body, [standardKey(secret)], now); return id ? { id, timed: true } : null; }
    if (!signedBy([secret], body, [headers.get("creem-signature")], "hex")) return null;
    let id: string | null = null;
    try { id = idOf(thing(JSON.parse(body)).id); } catch { /* What it is, `read` says. */ }
    return { id, timed: false };
  },
  read: ({ body }, { test }) => tellTo(body, (told, said) => readEvent(told, said, test)),
  list, newest,
  hook: {
    events: EVENTS, queue: true,
    words: (address, test = false) => [`Open the dashboard of Creem${test ? " in Test Mode" : ""}, go to Developers, Webhooks, and add an endpoint.`, `Paste this address: ${address}`, "Choose the events that stand here, or all of them.", "Save it, copy the signing secret and paste it here."],
    async make(link, address) {
      const question = { soon: true, tries: 1 };
      // One that was made before with another key would go on sending, signed with a secret that nobody here has any more.
      if (address) for (const { id, url } of (await pageOf(link, "webhooks", [["page_size", "100"], ["page_number", "1"]], question)).items.map(thing)) if (url === address && idOf(id)) await this.drop!(link, id);
      const made = thing(await get(link, "webhooks", [], { ...question, method: "POST", body: JSON.stringify({ name: "FrondSight", ...(address ? { url: address } : { delivery_mode: "cli" }), events: EVENTS }) })), id = idOf(made.id), shop = idOf(made.store_id);
      const secret: unknown = id && (made.secret ?? thing(await get(link, `webhooks/${id}/secret`, [], question)).secret);
      if (!id || typeof secret !== "string" || !secret) throw new PaymentProblem("strange", "Creem answered without the address that it was asked to make.");
      return { id, secret, ...(shop ? { shop } : {}), ...(address ? {} : { settings: { queue: id } }) };
    },
    async drop(link, id) { try { await get(link, `webhooks/${id}`, [], { method: "DELETE", soon: true }); } catch (error) { if (!(error instanceof PaymentProblem && error.status === 404)) throw error; } },
  },
  // Its documentation names no page for a customer.
  // It answers no question about one payment. So the ones from around that time are looked through.
  knows: async (link, { id, at }, { signal } = {}) => (await pageOf(link, "transactions/search", [["page_size", "100"], ["created_after", iso(at.getTime() - AROUND)], ["created_before", iso(at.getTime() + AROUND)], ["page_number", "1"]], { signal, soon: true })).items.some(item => idOf(thing(item).id) === id),
  visitIn: said => { const object = thing(thing(said).object ?? said); return visitFrom(object.metadata, thing(object.subscription).metadata, thing(object.checkout).metadata); },
};
