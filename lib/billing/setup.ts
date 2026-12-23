import { sql } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { several } from "../format.ts";
import { billingSettings } from "../operator.ts";
import { adopt, EVENTS, isOurs, lives, refreshSubscription, taxed } from "./billing.ts";
import { plans, type Interval } from "./plans.ts";
import { cents, differences, lookupKey } from "./prices.ts";
import { canPass, isMissing, stripe, StripeError, VERSION, type Params } from "./stripe.ts";

/**
 * What the operator's Stripe account needs before anybody can buy: a product with two prices for each plan, the settings of the
 * customer portal, and the endpoint that tells us what happens. Both commands look at the same things. The setup makes what is
 * missing and puts right what somebody changed by hand, so it can run any number of times. The check only says it.
 */
type Say = (line: string) => void;

/** Software that companies use over the web. Taxes follow from it, and Managed Payments takes nothing without such a code. */
const TAX_CODE = "txcd_10103001";
/** Each plan is a product, because Checkout and invoices show the name of the product, and the one of a price to nobody. */
const productId = (plan: string) => `frondsight_${plan}`;

/** What a restricted key has to be allowed to write, in Stripe's words, each with a request that changes nothing: nobody has these ids. */
const RIGHTS: Record<string, [path: string, params?: Params]> = {
  Customers: ["/v1/customers/cus_none"], "Checkout Sessions": ["/v1/checkout/sessions/cs_none/expire"], Subscriptions: ["/v1/subscriptions/sub_none"], Invoices: ["/v1/invoices/in_none/void"], "Customer portal": ["/v1/billing_portal/sessions", { customer: "cus_none" }],
  Products: ["/v1/products/prod_none"], Prices: ["/v1/prices/price_none"], "Webhook Endpoints": ["/v1/webhook_endpoints/we_none"],
};
/** Only the setup changes these. The key that the service runs with can do without. */
const FOR_SETUP = ["Products", "Prices", "Webhook Endpoints"];
async function checkKey(repairs: boolean): Promise<void> {
  const lacks = await Promise.all(Object.entries(RIGHTS).map(async ([name, [path, params]]) => {
    const read = !repairs && FOR_SETUP.includes(name);
    try { await (read ? stripe.get(path) : stripe.post(path, params)); }
    catch (error) {
      if (!(error instanceof StripeError)) throw error;
      if (error.status === 401) throw new Error("Stripe does not know the key in BILLING_STRIPE_KEY. Was it deleted or replaced there?");
      if (error.status === 403) return `${name} to ${read ? "Read" : "Write"}`;
      if (error.status !== 400 && error.status !== 404) throw error;
    }
  })), missing = lacks.filter(Boolean);
  if (missing.length) throw new Error(`The key in BILLING_STRIPE_KEY may not do everything it has to. Set this in Stripe, on the page of the key: ${missing.join(", ")}.`);
}

const text = (value: unknown) => (Array.isArray(value) ? [...value].sort().join(", ") : String(value ?? "missing"));
/** Where something at Stripe is not as wanted, such as "features.subscription_update.enabled is true and not false". */
const unlike = (is: any, should: object, at = ""): string[] => Object.entries(should).flatMap(([name, wanted]) =>
  wanted && typeof wanted === "object" && !Array.isArray(wanted) ? unlike(is?.[name], wanted, `${at}${name}.`) : text(is?.[name]) === text(wanted) ? [] : [`${at}${name} is ${text(is?.[name])} and not ${text(wanted)}`]);

/** Looks at everything, and gives back how much of it is wrong in the end. */
async function goThrough(say: Say, repairs: boolean): Promise<number> {
  const url = publicUrl(), { key, tax, webhookSecret } = billingSettings();
  if (!url) throw new Error("Set PUBLIC_URL first. Stripe has to know where this service is.");
  if (!key) throw new Error("Set BILLING_STRIPE_KEY first, to the secret key of your Stripe account or to a restricted one.");
  await checkKey(repairs);
  let wrong = 0;
  /** `wrong` is empty for what is right, and undefined for what is missing. */
  const look = async (what: string, problems: string[] | undefined, repair: () => Promise<unknown>) => {
    if (problems && !problems.length) return say(`${what}: right.`);
    if (repairs) await repair(); else wrong++;
    say(`${what}: ${problems ? `${problems.join(", ")}.${repairs ? " Put right." : ""}` : repairs ? "made." : "missing."}`);
  };

  for (const plan of plans) {
    const id = productId(plan.id), product = await stripe.get(`/v1/products/${id}`).catch(error => { if (!isMissing(error)) throw error; }), wanted = { name: `FrondSight ${plan.name}`, tax_code: TAX_CODE, active: true };
    // Stripe gives the code back in two places, and says of neither that it is always there.
    await look(`Product ${wanted.name}`, product && unlike({ ...product, tax_code: product.tax_code ?? product.tax_details?.tax_code }, wanted), () => (product ? stripe.post(`/v1/products/${id}`, wanted) : stripe.post("/v1/products", { id, ...wanted })));
    for (const interval of ["month", "year"] satisfies Interval[]) {
      const key = lookupKey(plan, interval), [price] = (await stripe.get("/v1/prices", { lookup_keys: [key] })).data, problems = price && [...differences(price, plan, interval), ...unlike(price, { product: id })];
      // Nobody can buy a price that is not active, and it can be made active again. Everything else needs a new one, and whoever pays the old one goes on with it.
      if (price && !problems.length && !price.active) await look(`Price ${key}`, ["it is not active"], () => stripe.post(`/v1/prices/${price.id}`, { active: true }));
      else await look(`Price ${key}`, problems, () => stripe.post("/v1/prices", {
        product: id, currency: "eur", unit_amount: cents(plan, interval), recurring: { interval }, tax_behavior: "exclusive", nickname: `${plan.name} by ${interval}`, lookup_key: key, transfer_lookup_key: true, metadata: { plan: plan.id, interval, events: String(plan.events) },
      }));
    }
  }

  const portal = (await stripe.all("/v1/billing_portal/configurations", { active: true })).find(isOurs), settings = {
    name: "FrondSight", default_return_url: url, metadata: { frondsight: "portal" }, business_profile: { privacy_policy_url: `${url}/privacy`, terms_of_service_url: `${url}/terms` },
    // Plans are changed on our own page, which knows how many events a month has and says what it costs. With Managed Payments, name and address belong to Stripe.
    features: {
      invoice_history: { enabled: true }, payment_method_update: { enabled: true }, customer_update: { enabled: true, allowed_updates: tax === "managed" ? ["email"] : ["address", "email", "name", "tax_id"] },
      subscription_cancel: { enabled: true, mode: "at_period_end" }, subscription_update: { enabled: false }, subscription_pause: { enabled: false },
    },
  };
  await look("Customer portal", portal && unlike(portal, settings), () => stripe.post(`/v1/billing_portal/configurations${portal ? `/${portal.id}` : ""}`, settings));

  const address = `${url}/api/billing/webhook`, endpoints = (await stripe.all("/v1/webhook_endpoints")).filter(endpoint => endpoint.url === address), wanted = { enabled_events: EVENTS, status: "enabled" };
  if (!endpoints.length && !/^https:\/\/(?!127\.|\[|([^/]+\.)?localhost(:|$))/.test(url)) {
    say(`Webhook endpoint: Stripe cannot reach ${url}. To try it on your own computer, run \`stripe listen --forward-to ${address}\` and set BILLING_STRIPE_WEBHOOK_SECRET to the secret it shows.`);
  } else {
    let secret: string | undefined;
    await look(`Webhook endpoint ${address}`, endpoints[0] && unlike(endpoints[0], wanted), async () => {
      if (endpoints[0]) await stripe.post(`/v1/webhook_endpoints/${endpoints[0].id}`, { enabled_events: EVENTS, disabled: false });
      else secret = (await stripe.post("/v1/webhook_endpoints", { url: address, enabled_events: EVENTS, api_version: VERSION, description: "FrondSight plans" })).secret;
    });
    if (secret) { say("Put this into .env and start the service again. Stripe shows it only in its Dashboard from now on:"); say(`BILLING_STRIPE_WEBHOOK_SECRET=${secret}`); }
    else if (endpoints.length && !webhookSecret) { wrong++; say("BILLING_STRIPE_WEBHOOK_SECRET is not set. In Stripe's Dashboard, open Webhooks and this endpoint, reveal the signing secret and put it into .env."); }
    if (endpoints.length > 1) { wrong++; say(`Webhook endpoint: there are ${endpoints.length} with this address, and each has a secret of its own. Keep the one whose secret is in .env, and delete the others in Stripe's Dashboard.`); }
  }

  // Managed Payments and taxes are switched on in Stripe's Dashboard, and only a purchase shows whether they are. Nobody gets the address of this one.
  const [price] = (await stripe.get("/v1/prices", { lookup_keys: [lookupKey(plans[0], "month")], active: true })).data;
  if (price) {
    try {
      const { id } = await stripe.post("/v1/checkout/sessions", { mode: "subscription", line_items: [{ price: price.id, quantity: 1 }], success_url: url, ...taxed() });
      await stripe.post(`/v1/checkout/sessions/${id}/expire`);
      say(`Checkout with BILLING_TAX=${tax}: right.`);
    } catch (error) {
      if (!(error instanceof StripeError) || canPass(error)) throw error;
      wrong++; say(`Checkout with BILLING_TAX=${tax}: nobody can buy anything. ${error.message}`);
    }
  }
  return wrong;
}

/** Makes products, prices, portal and webhook endpoint at Stripe, and says what has to go into .env. */
export async function setUpBilling(say: Say): Promise<void> { await goThrough(say, true); }

/** Compares what is at Stripe with what is sold here, and asks about every plan. Throws at the end when something is not right. */
export async function checkBilling(say: Say): Promise<void> {
  let wrong = await goThrough(say, false), asked = 0;
  const known = await sql<{ workspace_id: string; customer_id: string }>("select workspace_id, customer_id from frondsight.billing where customer_id is not null order by workspace_id");
  for (const { workspace_id } of known) {
    try { await refreshSubscription(workspace_id); asked++; }
    catch (error) { wrong++; say(`Workspace ${workspace_id} could not be checked: ${error instanceof Error ? error.message : error}`); }
  }
  say(`Plans: asked about ${several(asked, "workspace")}.`);
  // Somebody whose row is missing has paid and gets nothing, as after a backup from before the purchase was put back.
  const customers = new Set(known.map(row => row.customer_id));
  for (const sub of await stripe.all("/v1/subscriptions")) {
    if (!lives(sub) || !sub.metadata?.workspace || customers.has(sub.customer)) continue;
    const found = await adopt(sub);
    if (!found) wrong++;
    say(`Subscription ${sub.id} of customer ${sub.customer} ${found ? `was missing here. It belongs to workspace ${sub.metadata.workspace} again.` : `runs for workspace ${sub.metadata.workspace}, which is not here or pays for another one. Cancel and refund it, or find out whose it is.`}`);
  }
  if (wrong) throw new Error(`${several(wrong, "thing")} ${wrong === 1 ? "is" : "are"} not right. \`billing setup\` repairs what stands at Stripe, and the lines above say the rest.`);
}
