/**
 * WooCommerce runs on the server of the shop. Somebody typed its address, so it goes through the guard, and it is asked
 * slowly. Orders can be asked for by when they changed, and a refund changes its order. Amounts are text in whole units,
 * with tax and shipping in them. Names, addresses, mail and IP stay in the shop: the question leaves them out (`_fields`).
 *
 * An order is a payment when it has a date of payment and an amount. The plugin for WordPress sends the same orders to
 * /api/v1/events, with the same ids, so an order that comes both ways is one payment:
 *
 *   payment "wc:<order>", refund "wc:<order>:refund:<refund>", customer "wc_<number of the customer in the shop>"
 *
 * Somebody who orders without an account has the number 0. Such an order stands for itself and belongs to its visit.
 *
 * Many shops take cards with a plugin that uses a Stripe account of their own. Such an order knows its number over there, so
 * that it counts once where Stripe is connected here as well, see charge.ts.
 */
import { signedBy } from "../core/signature.ts";
import type { Status } from "../ingest/subscriptions.ts";
import { plain as shown } from "../notes/texts.ts";
import { ask, askForLess, because, jsonOf, lineFor, PaymentProblem, sizeFor, type Question } from "./ask.ts";
import { numbersIn } from "./charge.ts";
import { currencyOf, idOf, listOf, must, periodOf, productOf, round, thing, timeOf, visitFrom, whoseOf, wholeOf } from "./common.ts";
import { keptPlace, reading, tellTo } from "./reading.ts";
import { nothing, type Asking, type Link, type Page, type PaymentProvider, type Told } from "./types.ts";

const DAY = 86_400_000, VISIT = "_frondsight_visit", RENEWAL = "_subscription_renewal", SWITCH = "_subscription_switch", /** Where the two plugins for Stripe keep the number of a payment. */ INTENTS = ["_stripe_intent_id", "_payment_intent_id"];
const ORDER = "id,status,currency,date_created_gmt,date_modified_gmt,date_paid_gmt,total,customer_id,payment_method,transaction_id,refunds,meta_data", VISITS = `${VISIT},datafast_visitor_id,_datafast_visitor_id`, META = [VISITS, RENEWAL, SWITCH, ...INTENTS].join();
const SUBSCRIPTION = "id,parent_id,status,currency,date_created_gmt,date_modified_gmt,start_date_gmt,trial_end_date_gmt,cancelled_date_gmt,end_date_gmt,billing_period,billing_interval,total,total_tax,customer_id,line_items,meta_data";
/** After so long without the money, nobody who was on hold is a customer who is late. WooCommerce itself never ends such a subscription. */
const LATE = 30 * DAY;

// ---- What the objects say ----

/** What a plugin wrote to an order. A shop can keep anything there, so only a name that is asked for is looked at. */
const metaOf = (object: any, name: string): unknown => listOf(object.meta_data).find(entry => entry?.key === name)?.value;
const visitsOf = (object: any) => ({ frondsight_visit: metaOf(object, VISIT), datafast_visitor_id: metaOf(object, "datafast_visitor_id") ?? metaOf(object, "_datafast_visitor_id") });
const whoseIs = (object: any) => whoseOf(object.customer_id, [visitsOf(object)]);
/** Whether a Stripe account of the shop itself took the money, and which payment that is over there. The one behind WooPayments belongs to WooCommerce, and nobody can connect it. */
function stripeOf(object: any): { stripe?: { ids: string[] } } {
  const way = String(object.payment_method ?? ""), ids = numbersIn(...INTENTS.map(name => metaOf(object, name)), object.transaction_id);
  return !way.startsWith("woocommerce_payments") && (/stripe/i.test(way) || numbersIn(object.transaction_id).length) ? { stripe: { ids } } : {};
}
/** WordPress keeps a name the way a page would write it, so "Tea & Coffee" comes as "Tea &amp; Coffee". */
const soldIn = (object: any) => listOf(object.line_items).map(thing).sort((a, b) => (wholeOf(b.total) ?? 0) - (wholeOf(a.total) ?? 0)).flatMap(line => productOf(line.product_id, typeof line.name === "string" ? shown(line.name.slice(0, 2_000)) : null));

/** `dates` says when a refund was made. The order names its refunds without that. */
export function readOrder(told: Told, object: any, dates?: ReadonlyMap<string, Date>) {
  const id = must(idOf(object.id), "It has no number."), at = timeOf(object.date_paid_gmt), changed = timeOf(object.date_modified_gmt) ?? at, whose = whoseIs(object);
  // Not paid, or not yet: a transfer and cash on delivery get their date when the shop says that the money is there.
  if (!at) return;
  const amount = must(wholeOf(object.total), "It has no amount.");
  if (amount <= 0) { told.people.push({ ...whose, at }); return; }
  const currency = must(currencyOf(object.currency), "It has no currency."), renewed = idOf(metaOf(object, RENEWAL)), switched = idOf(metaOf(object, SWITCH)), refunds = listOf(object.refunds).map(thing).filter(refund => idOf(refund.id));
  // A renewal is a copy of the first order with everything that stood on it, so its own mark is looked at first.
  told.payments.push({ ...whose, id, at, amount: round(amount), currency, reason: renewed ? "renewal" : switched ? "change" : null, subscription: renewed ?? switched, products: soldIn(object), checkout: id, back: refunds.map(refund => `${id}:refund:${refund.id}`), ...stripeOf(object), test: false });
  for (const refund of refunds) {
    const exact = dates?.get(String(refund.id)), back = Math.abs(wholeOf(refund.total) ?? 0);
    if (back) told.refunds.push({ id: `${id}:refund:${refund.id}`, at: exact ?? changed ?? at, ...(exact ? {} : { rough: true }), amount: round(back), currency, payment: id, customer: whose.customer, state: "done", test: false });
  }
}

/** The status, with the moment it began when nobody said it. Payment is late while a subscription is on hold, and a trial is active over there. */
function statusOf(object: any, changed: Date, now: Date): { status: Status; pausedAt?: Date } | null {
  const trial = timeOf(object.trial_end_date_gmt);
  if (object.status === "pending") return null;
  if (object.status === "active" || object.status === "pending-cancel") return { status: trial && trial > now ? "trial" : "active" };
  if (object.status === "on-hold") { const over = new Date(changed.getTime() + LATE); return over <= now ? { status: "paused", pausedAt: over } : { status: "late" }; }
  return { status: must(new Map<unknown, Status>([["cancelled", "ended"], ["expired", "ended"], ["switched", "ended"]]).get(object.status), "Its status is not known here.") };
}
export function readSubscription(told: Told, object: any, now: Date) {
  const id = must(idOf(object.id), "It has no number."), startedAt = must(timeOf(object.start_date_gmt) ?? timeOf(object.date_created_gmt), "It has no date."), at = timeOf(object.date_modified_gmt) ?? startedAt, is = statusOf(object, at, now);
  // One that was never paid for is no subscription.
  if (!is) return;
  const period = must(periodOf(object.billing_period, object.billing_interval), "Its period is not known here."), currency = must(currencyOf(object.currency), "It has no currency."), total = must(wholeOf(object.total), "It has no amount."), end = timeOf(object.end_date_gmt), canceled = timeOf(object.cancelled_date_gmt), lines = listOf(object.line_items).map(thing);
  told.subscriptions.push({
    ...whoseIs(object), id, at, status: is.status, products: soldIn(object), currency, monthly: round(Math.max(0, total - (wholeOf(object.total_tax) ?? 0)) / period.months, 4), interval: period.interval, quantity: lines.length === 1 && Number.isSafeInteger(lines[0].quantity) ? lines[0].quantity : null,
    startedAt, trialEndsAt: timeOf(object.trial_end_date_gmt), canceledAt: canceled ?? (object.status === "pending-cancel" ? at : null), endsAt: is.status === "ended" ? null : end, endedAt: is.status === "ended" ? end ?? canceled ?? at : null, pausedAt: is.pausedAt ?? null,
    why: null, lasting: [], before: null, began: idOf(object.parent_id), byDates: true, test: false,
  });
}

// ---- Asking ----

/** The address of a shop out of what somebody pasted, which can be any of its pages. Null when it is none that a key can be sent to. */
export function shopAt(typed: string | undefined): string | null {
  const text = typed?.trim() ?? "", url = URL.parse(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  return url && url.protocol === "https:" && url.hostname.includes(".") && !url.username && !url.password ? `${url.origin}${url.pathname.replace(/\/(wp-admin|wp-json|wp-login\.php|index\.php)(\/.*)?$/, "").replace(/\/+$/, "")}` : null;
}
type Params = [name: string, value: string][];

async function get(link: Pick<Link, "key" | "settings">, path: string, params: Params, question: Question): Promise<{ said: any; headers: Headers }> {
  const { shop, way } = link.settings, [user, password] = link.key.split(":"), open = way === "address";
  const answer = await ask({ name: "The shop", line: lineFor("woocommerce", shop), perMinute: 60, headers: open ? {} : { authorization: `Basic ${Buffer.from(link.key).toString("base64")}` } }, `${shop}/wp-json/wc/v3/${path}?${new URLSearchParams([...params, ...(open ? [["consumer_key", user], ["consumer_secret", password]] : [])])}`, { timeout: question.soon ? 20_000 : 60_000, ...question });
  let said: any;
  try { said = jsonOf("The shop", answer); } catch { throw new PaymentProblem("shop", answer.status === 401 || answer.status === 403 ? "Something in front of the shop does not let our question through, such as a security plugin or a firewall. Allow /wp-json/wc/ there." : "The shop answers with a page for people where data should be. In WordPress, open Settings, Permalinks, and choose anything but Plain. If that is not it, a security plugin blocks the API."); }
  if (answer.ok) return { said, headers: answer.headers };
  if (answer.status === 401 && said.code === "woocommerce_rest_authentication_error") throw new PaymentProblem(/permission/i.test(String(said.message)) ? "rights" : "key", /permission/i.test(String(said.message)) ? "This key may only write. Make one with the permission Read." : "The secret does not belong to this key. Copy both again, or make a new key.");
  if (answer.status === 401) throw new PaymentProblem("key", "The shop does not know this key any more. It was deleted there. Make a new one and paste it here.");
  if (answer.status === 403) throw new PaymentProblem("rights", "The user that the key belongs to may not read orders. Make a key for an administrator or a shop manager.", null, 403);
  if (answer.status === 404) throw new PaymentProblem("shop", "WordPress answers at this address, and WooCommerce does not. Look whether it is switched on there.", null, 404);
  throw new PaymentProblem("strange", `The shop answered with ${answer.status}.`);
}
/** `pages` is how many there are. A page can be short although more follow, because a shop leaves out what the user of the key may not see. */
async function pageAt(link: Pick<Link, "key" | "settings">, path: string, params: Params, question: Question): Promise<{ items: any[]; pages: number | null }> {
  const { said, headers } = await get(link, path, params, question), pages = headers.get("x-wp-totalpages");
  if (!Array.isArray(said)) throw new PaymentProblem("strange", "The shop answered without the list it was asked for.");
  return { items: said, pages: pages && /^\d{1,9}$/.test(pages) ? Number(pages) : null };
}
const listAt = async (...of: Parameters<typeof pageAt>): Promise<any[]> => (await pageAt(...of)).items;

/** Where a round is. Moments are UTC without a zone: with one, a shop before 11.4 shifts them by its own. */
interface Place {
  list: "subscriptions" | "orders"; page: number; /** How many at once, for the number of the page. A small server gets fewer. */ size: number; /** The first round, which reads everything. */ past: boolean; /** When this round began, and when the last complete one did. */ began: string; last?: string;
  /** The day on which all subscriptions were read, and whether this round does it, or finds none. */ day?: string; all?: boolean; none?: boolean; /** Orders that changed after this second. */ from?: string; /** Before 9.0 there is no list of refunds. */ old?: boolean;
}
const plain = (at: number) => new Date(at).toISOString().slice(0, 19);
const begin = (now: Date, last?: Place): Place => {
  const began = now.toISOString(), all = last?.day !== began.slice(0, 10);
  return { list: last?.none && !all ? "orders" : "subscriptions", page: 1, size: last?.size ?? 100, past: !last, began, last: last?.began, day: began.slice(0, 10), all, none: last?.none, from: last?.from, old: last?.old };
};

/** When the refunds on these orders were made, with one question for all of them. Before 9.0 a shop has no list of them, and is asked order by order. */
async function datesFor(link: Link, orders: any[], question: Question, old = false): Promise<Map<string, Date>> {
  const dates = new Map<string, Date>(), with_ = orders.filter(order => timeOf(order?.date_paid_gmt) && listOf(order.refunds).length), ids = with_.flatMap(order => listOf(order.refunds).flatMap(refund => idOf(refund?.id) ?? [])), fields: Params = [["per_page", "100"], ["_fields", "id,date_created_gmt"]];
  const note = (list: any[]) => { for (const refund of list) { const at = timeOf(refund?.date_created_gmt), id = idOf(refund?.id); if (at && id) dates.set(id, at); } };
  if (old) for (const order of with_) note(await listAt(link, `orders/${idOf(order.id)}/refunds`, fields, question));
  else for (let index = 0; index < ids.length; index += 100) note(await listAt(link, "refunds", [["include", ids.slice(index, index + 100).join()], ...fields], question));
  return dates;
}

/** The orders that changed since then, with a second question where money went back. When there are more than fit in one answer, the older ones wait for the next round. */
async function newest(link: Link, place: string | null, { since, signal }: { since: Date; signal?: AbortSignal }) {
  const told = nothing(), question = { signal }, { old = false } = keptPlace<Place>(place) ?? {}, items = await listAt(link, "orders", [["per_page", String(sizeFor(lineFor("woocommerce", link.settings.shop), old ? 10 : 100))], ["page", "1"], ["orderby", "modified"], ["order", "desc"], ["dates_are_gmt", "true"], ["modified_after", plain(since.getTime())], ["include_meta", META], ["_fields", ORDER]], question), dates = await datesFor(link, items, question, old);
  for (const item of items.reverse()) reading(told, "payment", item, () => readOrder(told, item, dates));
  return { told };
}

async function list(link: Link, text: string | null, { since = null, now = new Date(), signal }: Asking = {}): Promise<Page> {
  const place = keptPlace<Place>(text) ?? begin(now), told = nothing(), { past } = place, question = { signal, past }, line = lineFor("woocommerce", link.settings.shop);
  /** A server that cannot manage a hundred at once gets asked for fewer, from the same moment on. */
  const pageOf = async (path: string, params: Params): Promise<{ items: any[]; more: boolean }> => {
    for (;;) {
      const size = sizeFor(line, place.old ? 10 : 100);
      if (size !== place.size) { place.size = size; place.page = 1; }
      try { const { items, pages } = await pageAt(link, path, [["per_page", String(size)], ["page", String(place.page)], ...params], { ...question, ...(size > 10 ? { tries: 1 } : {}) }); return { items, more: pages === null ? items.length >= size : place.page < pages }; }
      // Whoever is out of time lets the next turn know as well.
      catch (error) { if ((because(error, "down") || signal?.aborted) && size > 10) askForLess(line, size, 10); if (!because(error, "down") || size <= 10) throw error; }
    }
  };
  let done = false, at: Date | null = null;
  if (place.list === "subscriptions") {
    // They belong to a plugin that most shops do not have. Whatever it does not know in a question, it leaves aside, and then all of them come.
    const found = await pageOf("subscriptions", [["orderby", "id"], ["order", "asc"], ["status", "any"], ...(place.all || !place.last ? [] : [["dates_are_gmt", "true"], ["modified_after", plain(Date.parse(place.last) - 3_600_000)]] as Params), ["include_meta", VISITS], ["_fields", SUBSCRIPTION]]).catch(error => {
      if (!because(error, "shop") && !because(error, "rights")) throw error;
      // The page of a firewall does not say whether there is a plugin. All of them are asked for again in the next round then.
      if (!error.status) place.day = undefined;
      return null;
    });
    for (const item of found?.items ?? []) reading(told, "subscription", item, () => readSubscription(told, item, now));
    place.none = found === null;
    if (found?.more) place.page++; else { place.list = "orders"; place.page = 1; }
  } else {
    place.from ??= plain((since?.getTime() ?? Date.UTC(2005, 0, 1)) - 1000);
    const orders = () => pageOf("orders", [["orderby", "modified"], ["order", "asc"], ["dates_are_gmt", "true"], ["modified_after", place.from!], ["include_meta", META], ["_fields", ORDER]]);
    let { items, more } = await orders(), dates: Map<string, Date>;
    // One question for each order takes long, so a page gets short then, and is read once more.
    try { dates = await datesFor(link, items, question, place.old); }
    catch (error) { if (!because(error, "shop") || place.old) throw error; place.old = true; ({ items, more } = await orders()); dates = await datesFor(link, items, question, true); }
    for (const item of items) reading(told, "payment", item, () => readOrder(told, item, dates));
    at = timeOf(items.findLast(item => timeOf(item?.date_modified_gmt))?.date_modified_gmt);
    if (!more) { done = true; if (at) place.from = plain(at.getTime() - 60_000); }
    else {
      // The second itself is left out over there, so one goes back by one. A whole page within one second is the only reason to count pages: orders move while somebody reads them.
      const from = at ? plain(at.getTime() - 1000) : place.from;
      if (from > place.from) { place.from = from; place.page = 1; } else place.page++;
    }
  }
  return { told, place: JSON.stringify(done ? begin(now, place) : place), done, past, at };
}

export const woocommerce: PaymentProvider = {
  id: "woocommerce", name: "WooCommerce", rights: ["Read"],
  fields: [{ name: "shop", label: "Address of the shop", example: "https://shop.example.com", secret: false }, { name: "key", label: "Consumer key", example: "ck_…", secret: true }, { name: "secret", label: "Consumer secret", example: "cs_…", secret: true }],
  steps: () => ["In WordPress, open WooCommerce, Settings, Advanced, REST API.", "Press Add key, and write FrondSight as the description.", "Choose a user who may read orders, such as an administrator, and Read as the permission.", "Press Generate API key, and copy both the consumer key and the consumer secret. The secret is shown once."],
  keyPage: () => null,
  wrong(given) {
    const shop = shopAt(given.shop);
    if (!shop) return /^http:/i.test(given.shop?.trim() ?? "") ? "The address has to begin with https://, because WooCommerce takes a key only there." : "Write the address of the shop, such as https://shop.example.com.";
    if (!/^ck_[a-z0-9]{32,64}$/i.test(given.key?.trim() ?? "")) return "A consumer key begins with ck_. Copy all of it.";
    return /^cs_[a-z0-9]{32,64}$/i.test(given.secret?.trim() ?? "") ? null : "A consumer secret begins with cs_. Copy all of it.";
  },
  async check(given, { signal } = {}) {
    const shop = shopAt(given.shop)!, key = `${given.key.trim()}:${given.secret.trim()}`, question = { signal, soon: true }, first = (way: string) => listAt({ key, settings: { shop, way } }, "orders", [["per_page", "1"], ["_fields", "id"]], question);
    // Some servers drop the header with the key on the way. Over https the key may stand in the address as well.
    const way = await first("header").then(() => "header", async error => { if (!because(error, "key")) throw error; try { await first("address"); return "address"; } catch (again) { throw because(again, "key") ? new PaymentProblem("key", "The shop does not know this key. Copy both parts again, or make a new one.") : again; } });
    const name = shop.slice(8);
    return { link: { key, secret: null, settings: { shop, way }, test: false }, name, shop: name, until: null, writes: null, without: [], brands: [] };
  },
  verify({ headers, body }, { secret }) {
    // No time is signed, so an old message could be sent again. The id of the delivery has to count once.
    return signedBy([secret], body, [headers.get("x-wc-webhook-signature")], "base64") ? { id: idOf(headers.get("x-wc-webhook-delivery-id")), timed: false } : null;
  },
  read: ({ headers, body }) => tellTo(body, (told, said) => {
    if (/^subscription\./.test(headers.get("x-wc-webhook-topic") ?? "")) reading(told, "subscription", said, () => readSubscription(told, said, new Date()));
    else reading(told, "payment", said, () => readOrder(told, said));
  }),
  list, newest,
  hook: {
    events: ["Order updated"], ours: true,
    words: address => ["In WordPress, open WooCommerce, Settings, Advanced, Webhooks, and press Add webhook.", "Give it a name, set Status to Active and Topic to Order updated.", `Paste this address as the Delivery URL: ${address}`, "Paste the secret that stands here, leave the API version as it is, and press Save webhook."],
    greets: ({ body }) => /^webhook_id=\d{1,12}$/.test(body.trim()),
  },
  // Another shop has an order with the same number, so it has to be paid at the same time as well.
  knows: async (link, { id, at }, { signal } = {}) => (await listAt(link, "orders", [["include", id], ["_fields", "id,date_paid_gmt"]], { signal, soon: true })).some(order => idOf(thing(order).id) === id && Math.abs((timeOf(order.date_paid_gmt)?.getTime() ?? 0) - at.getTime()) < 60_000),
  mixes: true,
  visitIn: object => visitFrom(visitsOf(thing(object))),
};

/**
 * The page of the shop on which its owner lets us in with one button, and does not have to copy anything. The shop posts the
 * key to `callback` and signs nothing. So `token` has to be a random one of ours that is tied to the site and counts once.
 */
export const connectPage = (shop: string, { token, back, callback }: { token: string; back: string; callback: string }) => `${shop}/wc-auth/v1/authorize?${new URLSearchParams({ app_name: "FrondSight", scope: "read", user_id: token, return_url: back, callback_url: callback })}`;
/** What the shop then posts to `callback`: answer exactly 200, or it deletes the key again. Null when it is something else. */
export function connected(body: string): { token: string; key: string; secret: string } | null {
  let said: any;
  try { said = thing(JSON.parse(body)); } catch { return null; }
  const token = String(said.user_id ?? ""), { consumer_key: key, consumer_secret: secret } = said;
  return token.length <= 200 && token && /^ck_[a-z0-9]{32,64}$/i.test(String(key)) && /^cs_[a-z0-9]{32,64}$/i.test(String(secret)) ? { token, key, secret } : null;
}
