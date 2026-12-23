/**
 * Shopify is asked through an app that the shop makes for itself. One question reads what is long ago and what is new:
 * orders by when they changed, with every movement of money on them. The question names each field that it wants, so a
 * name, an address, a mail address or a note never leaves the shop. The one thing that can hold anything is the list of
 * attributes of a cart. Of those, only the two that are ours are looked at.
 *
 * A message only says that an order changed. The order itself then comes from the list, whole and always in one form.
 */
import { sha256 } from "../core/secret.ts";
import { signedBy } from "../core/signature.ts";
import { ask, askForLess, because, jsonOf, later, lineFor, PaymentProblem, rest, sizeFor, type Question } from "./ask.ts";
import { currencyOf, idOf, listOf, minorOf, must, round, textOf, thing, timeOf, visitFrom, whoseOf, wholeOf } from "./common.ts";
import { keptPlace, reading } from "./reading.ts";
import { nothing, type Asking, type Link, type Page, type PaymentProvider, type Reason, type Told } from "./types.ts";

/** Each version lives for a year. This one until 2027-10-16. */
const VERSION = "2026-10", DAY = 86_400_000, EARLY = "2006-01-01T00:00:00Z", /** One question goes no deeper than 25,000 orders. */ DEEP = 20_000;
/** Money that came in before, when the card was sold, or that never moved. */
const NO_MONEY = new Set<unknown>(["gift_card", "shopify_store_credit"]), PAID = new Set<unknown>(["SALE", "CAPTURE"]), LOST = new Set<unknown>(["LOST", "ACCEPTED"]);
const ORDER = (more: string, line: string) => `id updatedAt test sourceName checkoutToken customAttributes { key value } customer { id } customerJourneySummary { ready customerOrderIndex } transactions { id kind status test createdAt processedAt gateway amountSet { shopMoney { amount currencyCode } } } ${more} lineItems(first: 5) { nodes { ${line}sellingPlan { sellingPlanId } } }`;
const ORDERS = (whole: boolean) => `query FrondSightOrders($first: Int = 100, $after: String, $since: String!) { orders(first: $first, after: $after, sortKey: UPDATED_AT, query: $since) { pageInfo { hasNextPage endCursor } nodes { ${whole ? ORDER("disputes { id initiatedAs status }", "title ") : ORDER("", "")} } } }`;
const HOOKS = "query FrondSightHooks { webhookSubscriptions(first: 100) { nodes { id topic uri } } }", HOOK = "mutation webhookSubscriptionCreate($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) { webhookSubscription { id } userErrors { field message } } }", UNHOOK = "mutation webhookSubscriptionDelete($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId userErrors { field message } } }";

// ---- What an order says ----

/** The number at the end of "gid://shopify/Order/5772377096262". As a number it would be rounded, so it stays text. */
const idIn = (value: unknown): string | null => (typeof value === "string" ? idOf(/^gid:\/\/shopify\/[A-Za-z]+\/(\d{1,30})(?:\?|$)/.exec(value)?.[1]) : null);
/** Buyers' wishes and gift texts stand among them. They are passed over by their name, without a look at the text. */
const visitsOf = (order: any) => { const own = (name: string) => [...listOf(order.customAttributes), ...listOf(order.note_attributes)].find(entry => (entry?.key ?? entry?.name) === name)?.value; return visitFrom({ frondsight_visit: own("__frondsight_visit") ?? own("frondsight_visit"), datafast_visitor_id: own("datafast_visitor_id") }); };

export function readShopOrder(told: Told, order: any) {
  const id = must(idIn(order.id), "It has no id."), journey = thing(order.customerJourneySummary), index = journey.ready === true ? minorOf(journey.customerOrderIndex) : null, lines = listOf(thing(order.lineItems).nodes).map(thing);
  // Shopify never says that an order renews a subscription. These are the signs of one, and the second is for when the word changes.
  const again = String(order.sourceName).startsWith("subscription_contract") || (order.sourceName !== "web" && (index ?? 0) > 1 && lines.some(line => line.sellingPlan)), reason: Reason | null = again || (index ?? 0) > 1 ? "renewal" : index === 1 ? "new" : null;
  const whose = { ...whoseOf(idIn(thing(order.customer).id), []), ...visitsOf(order) }, checkout = typeof order.checkoutToken === "string" && order.checkoutToken ? sha256(order.checkoutToken) : null, name = textOf(lines[0]?.title), moves = listOf(order.transactions).map(thing).filter(move => move.status === "SUCCESS" && !NO_MONEY.has(move.gateway));
  // It names the company that took the money, and never its number over there. A card can be checked first and charged days later, and at Stripe that is one payment.
  const stripeOf = (move: any) => { const own = (one: any) => /stripe/i.test(String(one.gateway)), held = move.kind === "CAPTURE" ? timeOf(moves.find(one => one.kind === "AUTHORIZATION" && own(one))?.processedAt) : null; return own(move) ? { stripe: { ids: [], ...(held ? { held } : {}) } } : {}; };
  const read = (move: any) => { const { amount, currencyCode } = thing(thing(move.amountSet).shopMoney); return { id: must(idIn(move.id), "A payment on it has no id."), at: must(timeOf(move.processedAt) ?? timeOf(move.createdAt), "A payment on it has no date."), amount: round(must(wholeOf(amount), "A payment on it has no amount.")), currency: must(currencyOf(currencyCode), "A payment on it has no currency."), test: order.test === true || move.test === true }; };
  const payments = moves.filter(move => PAID.has(move.kind)).map(move => ({ ...read(move), ...stripeOf(move) })).filter(({ amount }) => amount > 0), refunds = moves.filter(move => move.kind === "REFUND").map(read).filter(({ amount }) => amount > 0);
  for (const payment of payments) told.payments.push({ ...whose, ...payment, reason, subscription: null, products: name ? [{ id: null, name }] : [], checkout });
  for (const refund of refunds) told.refunds.push({ ...refund, payment: payments[0]?.id ?? id, customer: whose.customer, state: "done" });
  // The order says that the bank took the money back, and not how much of it. That is all that was left, as a rule. Where nothing is left, a refund says it already.
  const left = round(payments.reduce((sum, { amount }) => sum + amount, 0) - refunds.reduce((sum, { amount }) => sum + amount, 0)), [first] = payments;
  for (const dispute of listOf(order.disputes).map(thing)) if (first && dispute.initiatedAs === "CHARGEBACK") told.disputes.push({ id: must(idIn(dispute.id), "A dispute on it has no id."), at: must(timeOf(order.updatedAt), "It has no date."), rough: true, amount: Math.max(0, left), currency: first.currency, payment: first.id, customer: whose.customer, state: LOST.has(dispute.status) ? (left > 0 ? "lost" : "won") : dispute.status === "WON" || dispute.status === "PREVENTED" ? "won" : "open", test: first.test });
}

// ---- Asking ----

/** The address of a shop out of what somebody pasted: "acme", "acme.myshopify.com" or the address of its admin. The secret goes to no other host. */
export function shopIn(typed: string | undefined): string | null {
  const text = typed?.trim().toLowerCase() ?? "", name = /^(?:https?:\/\/)?admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)(?:[/?#]|$)/.exec(text)?.[1] ?? /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)(?:\.myshopify\.com(?:[/?#].*)?)?$/.exec(text)?.[1];
  return name && name.length <= 60 ? `${name}.myshopify.com` : null;
}

type At = Pick<Link, "key" | "settings">;
interface Token { token: string; scopes: string[]; until: number }
const tokens = (): Map<string, Token> => ((globalThis as unknown as { __frondsightShopTokens?: Map<string, Token> }).__frondsightShopTokens ??= new Map());
const serviceOf = ({ settings }: At, headers: Record<string, string> = {}) => ({ name: "Shopify", line: lineFor("shopify", settings.shop), perMinute: 60, hosts: [settings.shop], headers });
const GONE = "Shopify finds no shop at this address. It ends in .myshopify.com and stands under Settings, Domains.";

/** What an app asks with lives for a day. It stays in memory, and whoever has none gets a new one. */
async function tokenFor(link: At, question: Question, fresh = false): Promise<Token> {
  const { shop, client } = link.settings, own = sha256(`${shop} ${client} ${link.key}`), known = tokens().get(own);
  if (known && !fresh && known.until > Date.now() + 5 * 60_000) return known;
  const answer = await ask(serviceOf(link), `https://${shop}/admin/oauth/access_token`, { ...question, past: false, method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: client, client_secret: link.key }).toString() });
  let said: any;
  try { said = thing(answer.json()); } catch { throw answer.status === 404 ? new PaymentProblem("shop", GONE) : new PaymentProblem("strange", `Shopify answered with ${answer.status} and no data.`); }
  if (!answer.ok || typeof said.access_token !== "string") {
    if (said.error === "app_not_installed") throw new PaymentProblem("shop", "The app is not installed in this shop yet. In the Dev Dashboard, open the app, go to Installs, and install it.");
    if (said.error === "shop_not_permitted") throw new PaymentProblem("shop", "The app belongs to another organization than the shop. Make it in the organization of the shop: the Dev Dashboard shows which one is chosen at the top.");
    if (said.error === "application_cannot_be_found") throw new PaymentProblem("key", "Shopify knows no app with this Client ID. Copy it again from the settings of the app.");
    throw new PaymentProblem("key", "Shopify does not take the Client secret. Copy it again from the settings of the app. After it was changed there, the new one belongs here.");
  }
  const token = { token: said.access_token, scopes: String(said.scope ?? "").split(/[\s,]+/).filter(Boolean), until: Date.now() + (Number(said.expires_in) || 3_600) * 1000 };
  if (tokens().size > 5_000) tokens().clear();
  tokens().set(own, token);
  return token;
}

/** Whoever asked for too much at once can ask for less. */
class TooMuch extends Error {}
async function graph(link: At, query: string, variables: Record<string, unknown>, question: Question): Promise<any> {
  const { shop } = link.settings;
  for (let attempt = 1, fresh = false; ; attempt++) {
    const { token } = await tokenFor(link, question, fresh);
    let answer;
    try { answer = await ask(serviceOf(link, { "x-shopify-access-token": token }), `https://${shop}/admin/api/${VERSION}/graphql.json`, { tries: 2, ...question, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query, variables }), most: 20_000_000 }); }
    catch (error) { throw error instanceof PaymentProblem && error.why === "down" && error.status !== null ? new TooMuch(error.message) : error; }
    if (answer.status === 401) { if (fresh) throw new PaymentProblem("key", "Shopify does not take what it gave this app itself. Look whether the app is still installed in the shop."); fresh = true; continue; }
    if (answer.status === 404) throw new PaymentProblem("shop", GONE);
    if (answer.status === 402 || answer.status === 423) throw new PaymentProblem("shop", "This shop is closed or paused at the moment. Payments are read again once it is open.");
    const said = jsonOf("Shopify", answer), errors = listOf(said.errors).map(thing), words = textOf(typeof said.errors === "string" ? said.errors : errors[0]?.message) ?? "", codes = new Set(errors.map(error => thing(error.extensions).code));
    // It says no in three ways with the same status, so its own words have to say which one it is.
    if (answer.status === 403) throw new PaymentProblem("rights", `Shopify does not let the app in. When the app was paused, press Reactivate API access in its settings in the Dev Dashboard. When it has an IP allowlist, add our address there.${words ? ` Its words: ${words}` : ""}`);
    if (codes.has("THROTTLED")) {
      if (attempt >= 8) throw new PaymentProblem("busy", `Shopify got too many questions at once. ${question.soon ? later(true) : "It goes on by itself in a few minutes."}`);
      const { requestedQueryCost, throttleStatus } = thing(thing(said.extensions).cost), { currentlyAvailable, restoreRate } = thing(throttleStatus);
      await rest(Math.min(30_000, Math.max(1_000, (Number(requestedQueryCost) - Number(currentlyAvailable)) / Number(restoreRate) * 1000 || 0)), question.signal);
      continue;
    }
    if (codes.has("MAX_COST_EXCEEDED") || codes.has("INTERNAL_SERVER_ERROR")) throw new TooMuch("It was too much at once.");
    if (codes.has("ACCESS_DENIED") || /not approved to access/i.test(words)) throw new PaymentProblem("rights", /not approved to access|protected customer data/i.test(words) ? "The app may not read orders yet. In the Dev Dashboard, open the app, go to Settings, Access requests, Protected customer data access, and request the first level only." : "The app may not read everything that is needed. Make a new version of it with the scopes read_orders, read_all_orders and read_customers, release it, and approve it in the shop.");
    if (errors.length) throw new PaymentProblem("strange", `Shopify did not understand the question. Its words: ${words}`, null, 422);
    if (!answer.ok) throw new PaymentProblem("strange", `Shopify answered with ${answer.status}.`, null, answer.status);
    return thing(said.data);
  }
}

interface Place {
  /** `disputed` are the orders that a bank took back, once a day, because nobody says whether that moves the time of an order. */ list: "orders" | "disputed"; /** Orders that changed from here on, as Shopify writes it. */ from: string; after?: string; /** How many of this question were read. */ read: number;
  past: boolean; began: string; day?: string; daily?: boolean; /** The newest change that was seen, and the oldest order of today of which Shopify has not worked out yet whether it is the first of its customer. */ top?: string; open?: string; /** Fields that it does not know, it was not asked for. */ less?: boolean;
}
// Without fractions, because from 2027-01 on a time with ".000" is that very moment and leaves out the rest of the second.
const second = (at: number) => `${new Date(at).toISOString().slice(0, 19)}Z`;
const begin = (now: Date, from: string, last?: Place): Place => ({ list: "orders", from, read: 0, past: !last, began: now.toISOString(), day: last?.day, daily: last?.day !== now.toISOString().slice(0, 10), ...(last?.less ? { less: true } : {}) });

async function list(link: Link, text: string | null, { since = null, now = new Date(), signal }: Asking = {}): Promise<Page> {
  const place = keptPlace<Place>(text) ?? begin(now, since ? second(since.getTime()) : EARLY), told = nothing(), { past } = place, line = lineFor("shopify", link.settings.shop), question = { signal, past }, back = Math.max(Date.parse(place.began) - 180 * DAY, since?.getTime() ?? 0);
  let data: any;
  for (let size = sizeFor(line, 100); ;) {
    const search = place.list === "orders" ? `updated_at:>='${place.from}'` : `(chargeback_status:lost OR chargeback_status:accepted) created_at:>='${second(back)}'`;
    try { data = await graph(link, ORDERS(!place.less), { first: size, after: place.after ?? null, since: search }, question); break; }
    catch (error) {
      // Orders with very many records are too much for one answer.
      if (error instanceof TooMuch) { if (size <= 5) throw new PaymentProblem("down", "Shopify has trouble of its own at the moment. It is asked again by itself."); size = askForLess(line, size, 5); }
      else if (error instanceof PaymentProblem && error.status === 422 && !place.less) place.less = true;
      else throw error;
    }
  }
  const { nodes, pageInfo } = thing(data.orders), orders = listOf(nodes).map(thing), { hasNextPage, endCursor } = thing(pageInfo);
  if (!Array.isArray(nodes)) throw new PaymentProblem("strange", "Shopify answered without the list it was asked for.");
  for (const order of orders) {
    reading(told, "payment", { ...order, id: idIn(order.id) }, () => readShopOrder(told, order));
    const at = timeOf(order.updatedAt), journey = order.customerJourneySummary;
    if (place.list !== "orders" || !at) continue;
    if (!place.top || at > timeOf(place.top)!) place.top = order.updatedAt;
    if (journey && journey.ready === false && at.getTime() > Date.parse(place.began) - DAY && !place.open) place.open = order.updatedAt;
  }
  place.read += orders.length;
  let done = false;
  const top = timeOf(place.top)?.getTime();
  if (hasNextPage === true && typeof endCursor === "string" && orders.length) {
    // Before the list ends too early, a new one begins where this one is.
    if (place.read >= DEEP && top && second(top) > place.from) { place.from = second(top); place.after = undefined; place.read = 0; } else place.after = endCursor;
  } else if (place.list === "orders" && place.daily && !past) { place.list = "disputed"; place.after = undefined; place.read = 0; }
  else { done = true; if (past || place.daily) place.day = place.began.slice(0, 10); }
  // A change can show up a little later than its time. What is not worked out yet is asked for again.
  const next = done && begin(now, second(Math.min(top ? top - 120_000 : Infinity, timeOf(place.open)?.getTime() ?? Infinity, top ? Infinity : Date.parse(place.from))), place);
  return { told, place: JSON.stringify(next || place), done, past, at: place.list === "orders" ? timeOf(place.top) : null };
}

const TOPICS = ["ORDERS_PAID", "REFUNDS_CREATE"];
export const shopify: PaymentProvider = {
  id: "shopify", name: "Shopify", rights: ["read_orders", "read_all_orders", "read_customers"], subscriptions: false,
  fields: [{ name: "shop", label: "Address of the shop", example: "acme.myshopify.com", secret: false }, { name: "client", label: "Client ID", example: "0123456789abcdef0123456789abcdef", secret: false }, { name: "key", label: "Client secret", example: "shpss_…", secret: true }],
  steps: () => [
    "In the admin of your shop, open Settings, Apps, Develop apps, and then the Dev Dashboard. If you have several organizations, choose the one of the shop at the top.",
    "Press Create app, write FrondSight as its name, and create it.",
    "Under scopes, paste read_orders,read_all_orders,read_customers. Leave everything else, and press Release.",
    "Open Settings of the app, then Access requests, Protected customer data access, Manage. Choose the first level only, without names, mail addresses, phones and addresses, and request it.",
    "Open Installs, and install the app in your shop.",
    "Open Settings of the app again, and copy the Client ID and the Client secret into the fields here.",
  ],
  keyPage: () => null,
  wrong(given) {
    if (!shopIn(given.shop)) return "Write the address of the shop that ends in .myshopify.com. It stands under Settings, Domains.";
    if (!/^[a-z0-9]{20,64}$/i.test(given.client?.trim() ?? "")) return "The Client ID is a long row of letters and digits. It stands in the settings of the app.";
    const key = given.key?.trim() ?? "";
    return /^shpat_/.test(key) ? "This is an access token. The Client secret stands beside the Client ID, in the settings of the app." : /^[A-Za-z0-9_-]{20,100}$/.test(key) ? null : "The Client secret is not complete. Copy it again from the settings of the app.";
  },
  async check(given, { signal } = {}) {
    const shop = shopIn(given.shop)!, link: Link = { key: given.key.trim(), secret: null, settings: { shop, client: given.client.trim() }, test: false }, question = { signal, soon: true }, { scopes } = await tokenFor(link, question, true);
    // What may write may read as well, and is not named twice.
    const may = (scope: string) => scopes.includes(scope) || scopes.includes(scope.replace("read_", "write_")), missing = ["read_orders", "read_customers"].filter(scope => !may(scope));
    if (missing.length) throw new PaymentProblem("rights", `The app may not read everything that is needed. Make a new version of it with the scopes read_orders,read_all_orders,read_customers, release it, and approve it in the shop. Missing: ${missing.join(", ")}.`);
    const data = await graph(link, `query FrondSightShop { shop { name } orders(first: 1) { nodes { id transactions { id } customer { id } } } }`, {}, question).catch(error => { throw error instanceof TooMuch ? new PaymentProblem("down", error.message) : error; });
    return {
      link, name: textOf(thing(data.shop).name) ?? shop, shop, until: null, writes: scopes.some(scope => scope.startsWith("write_")), brands: [],
      without: scopes.some(scope => /_all_orders$/.test(scope)) ? [] : ["Only the orders of the last 60 days can be read. For older ones, add the scope read_all_orders in a new version of the app, release it, and approve it in the shop."],
    };
  },
  verify({ headers, body }, { secret, key }) {
    // An address that the app made is signed with its secret, and one that was typed in the shop with the secret of the shop. No time is signed.
    return body.startsWith("{") && signedBy([secret, key], body, [headers.get("x-shopify-hmac-sha256")], "base64") ? { id: idOf(headers.get("x-shopify-webhook-id")), timed: false } : null;
  },
  read: () => nothing(),
  list,
  hook: {
    events: ["Order payment", "Refund create"],
    words: address => ["In the admin of your shop, open Settings, Notifications, Webhooks, and press Create webhook.", "Choose the event Order payment and the format JSON.", `Paste this address: ${address}`, "Save it, and make a second one with the event Refund create in the same way.", "The page says what your webhooks are signed with. Copy that and paste it here."],
    wakes: ({ headers }) => /^(orders|refunds|disputes|order_transactions)\//.test(headers.get("x-shopify-topic") ?? ""),
    async make(link, address) {
      if (!address) throw new PaymentProblem("shop", "Shopify can only send to an address that it can reach. Orders are read without it as well, a few times an hour.");
      // It takes the same address only once. One that is left from before is signed with the same secret, so it will do.
      const ids: string[] = [], there = listOf(thing((await graph(link, HOOKS, {}, { soon: true })).webhookSubscriptions).nodes).map(thing);
      for (const topic of TOPICS) {
        const known = idIn(there.find(hook => hook.topic === topic && hook.uri === address)?.id);
        if (known) { ids.push(known); continue; }
        // Only the id of the order comes along. Shopify drops a message in which nothing changed, so the time has to be in it.
        const { webhookSubscription, userErrors } = thing((await graph(link, HOOK, { topic, webhookSubscription: { uri: address, includeFields: ["id", "admin_graphql_api_id", "updated_at"] } }, { soon: true })).webhookSubscriptionCreate), id = idIn(thing(webhookSubscription).id);
        if (!id) { for (const made of ids) await this.drop!(link, made); throw new PaymentProblem("shop", `Shopify did not take the address. Its words: ${textOf(thing(listOf(userErrors)[0]).message) ?? "none"}`); }
        ids.push(id);
      }
      return { id: ids.join("-"), secret: link.key };
    },
    async drop(link, id) { for (const one of id.split("-")) await graph(link, UNHOOK, { id: `gid://shopify/WebhookSubscription/${one}` }, { soon: true }); },
  },
  // Without the right to all orders nobody can tell about one that is older than sixty days, and then nobody is asked about it either.
  knows: async (link, { id, at }, { signal } = {}) => !!thing((await graph(link, "query FrondSightKnows($id: ID!) { node(id: $id) { id } }", { id: `gid://shopify/OrderTransaction/${id}` }, { signal, soon: true })).node).id
    || (at.getTime() < Date.now() - 59 * DAY && !(await tokenFor(link, { signal, soon: true })).scopes.some(scope => /_all_orders$/.test(scope))),
  linkTo: (customer, { settings }) => (settings.shop && /^\d+$/.test(customer) ? `https://${settings.shop}/admin/customers/${customer}` : null),
  visitIn: order => visitsOf(thing(order)),
};
