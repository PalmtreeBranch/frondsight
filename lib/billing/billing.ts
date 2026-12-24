import { isUuid, one, sql, tx } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { withLease } from "../core/lease.ts";
import { count, date } from "../format.ts";
import { Limiter, limits } from "../ingest/ratelimit.ts";
import { printable, tellOperator } from "../operator-notes.ts";
import { billingReady, billingSettings, supportEmail } from "../operator.ts";
import { usageOf } from "../usage/meter.ts";
import { forgetStanding, standingOf, WORKSPACE, type BillingRow, type WorkspaceRow } from "../workspace/standing.ts";
import { workspaceById, type Workspace } from "../workspace/workspaces.ts";
import { monthOf } from "./month.ts";
import { planById, plans, sizes, UNKNOWN_EVENTS, type Interval, type Plan, type PlanId } from "./plans.ts";
import { differences, lookupKey, productId, soldFor } from "./prices.ts";
import { canPass, isMissing, stripe, StripeError, type Params } from "./stripe.ts";

/**
 * Plans of a hosted install, paid through the operator's own Stripe account. What a workspace has is only ever what Stripe
 * says when it is asked. Nobody believes a browser that comes back, or what stands in an event: both are only reasons to ask.
 * `look` asks and stores, and everything that changes something at Stripe does it alone, one at a time for each workspace.
 */

/** Stripe's words for a subscription. Every other one is about a first payment that has not come through, and counts as nothing. */
const RUNS = ["active", "trialing"], OWES = ["past_due", "unpaid", "paused"], OVER = ["canceled", "incomplete_expired"];
const isOne = (states: string[]) => (it: { status: string } | undefined) => !!it && states.includes(it.status);
const isOver = isOne(OVER);
export const runs = isOne(RUNS), owes = isOne(OWES), lives = isOne([...RUNS, ...OWES]);
/** In the portal somebody sets the date, here the other one is set. */
export const isCancelled = (sub: any): boolean => !!sub.cancel_at || !!sub.cancel_at_period_end;

const seconds = () => Math.floor(Date.now() / 1000), HOUR = 3_600;
export const timeOf = (at: number | null | undefined) => (at ? new Date(at * 1000) : null);
const help = () => { const email = supportEmail(); return email ? ` Write to ${email} if it stays like this.` : ""; };
/** For a `catch`: what Stripe does not know is undefined, and everything else stays an error. */
const nothing = (error: unknown): undefined => { if (!isMissing(error)) throw error; };

/** What members can make us ask Stripe without changing anything. When one of them asks without end, Stripe turns all of us away. Pages and actions each have a copy of this file, so it stands where both find it. */
const holder = globalThis as unknown as { __frondsightAsks?: Limiter }, asks = (holder.__frondsightAsks ??= new Limiter(30, 60, 5_000));
export const mayAsk = (key: string) => asks.allow(key);
const notAgain = (workspaceId: string) => { if (!mayAsk(workspaceId)) throw new Error("That was asked a lot of times just now. Wait a minute, then try again."); };

const PAID = "The payment has come through, so this plan runs. You can still cancel it for the end of its period.";

/** Stripe's own words are for the log. Whoever pressed a button reads what they can do. */
async function inWords<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (!(error instanceof StripeError)) throw error;
    console.error(`[frondsight] ${printable(error.message)}`);
    if (canPass(error)) throw new Error(`Stripe does not answer right now. Try again in a few minutes.${help()}`);
    await tellOperator(`billing ${error.right ?? error.code ?? error.status}`, `Stripe refuses what a customer wants to do. ${error.message}`);
    throw new Error(`Stripe did not accept this. We have been told and look into it.${help()}`);
  }
}

const lease = (workspaceId: string) => `billing:${workspaceId}`;
/** One change at a time for each workspace. Whoever comes second is told so, and never waits for a bank. */
async function alone<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const done = await withLease(lease(workspaceId), async () => ({ value: await inWords(work) }));
  if (!done) throw new Error("The plan of this workspace is being changed right now. Wait a moment, then look at it again.");
  return done.value;
}

interface Found { row: BillingRow; /** Everything that Stripe has for this customer. */ all: any[]; /** The one that says what the workspace has. */ counts?: any; /** Stripe does not know the customer. */ unknown?: boolean }

/** One that runs, before one with an open payment, before one that is over. Of two that run it is the first, and of those that are over the last. */
function counting(all: any[]): any {
  const first = (states: string[], order: (sub: any) => number) => all.filter(isOne(states)).sort((a, b) => order(a) - order(b))[0];
  return first(RUNS, sub => sub.created) ?? first(OWES, sub => sub.created) ?? first(["canceled"], sub => -sub.ended_at);
}

/**
 * Asks Stripe what the customer of a workspace has, and stores the answer. Undefined without a customer. Nothing is locked
 * while Stripe thinks. The time is noted before the question, so an answer that took long never replaces a newer one.
 * `ended` is a subscription that Stripe itself has called deleted, in an event with its signature.
 */
async function look(workspaceId: string, ended?: string): Promise<Found | undefined> {
  const row = isUuid(workspaceId) ? await one<BillingRow & { asked: string }>("select *, clock_timestamp()::text as asked from frondsight.billing where workspace_id = $1 and customer_id is not null", [workspaceId]) : undefined;
  if (!row) return undefined;
  const customer = row.customer_id!, all = (await stripe.all("/v1/subscriptions", { customer, status: "all" }).catch(nothing)) ?? [], counts = counting(all);
  // That there is nothing is only believed of a customer who is there, or who Stripe says was deleted. With a wrong key nobody is there.
  if (!lives(counts) && !(await stripe.get(`/v1/customers/${customer}`).catch(nothing)) && (!ended || ended !== row.subscription_id)) {
    await sql("update frondsight.billing set checked_at = $3::timestamptz where workspace_id = $1 and customer_id = $2 and checked_at < $3::timestamptz", [workspaceId, customer, row.asked]);
    if (lives(row)) await tellOperator(`billing unknown ${workspaceId}`, `Stripe does not know customer ${customer} of workspace ${workspaceId}, whose plan is ${row.status} here. Nothing was changed. Is BILLING_STRIPE_KEY the key of the account where it was bought?`);
    return { row, all: [], unknown: true };
  }
  // A checkout is forgotten when a plan runs, when nobody can pay it any more, and when its plan came and went.
  const checkout = row.checkout_id && !runs(counts) ? await stripe.get(`/v1/checkout/sessions/${row.checkout_id}`).catch(nothing) : undefined;
  const settled = !!row.checkout_id && (!checkout || checkout.status === "expired" || all.some(sub => sub.id === checkout.subscription && isOver(sub)));

  const item = counts?.items.data[0], price = item?.price, sold = soldFor(price), end = item?.current_period_end, interval = price?.recurring?.interval_count === 1 && ["month", "year"].includes(price.recurring.interval) ? price.recurring.interval : null;
  const stored = await tx(async db => (await db.query(`
    with stored as (
      update frondsight.billing b set checked_at = $3::timestamptz, status = coalesce($4, case b.status when 'none' then 'none' else 'canceled' end), subscription_id = coalesce($5, b.subscription_id),
        plan = coalesce($6, b.plan, $7), events = coalesce($8::bigint, b.events, $9::bigint), interval = case when $5::text is null then b.interval else $10 end,
        period_end = coalesce($11::timestamptz, b.period_end), cancel_at = $12::timestamptz, past_due_since = case when $13 then coalesce(b.past_due_since, $3::timestamptz) end,
        checkout_id = case when $14 and b.checkout_id = $15 then null else b.checkout_id end
      where b.workspace_id = $1 and b.customer_id = $2 and b.checked_at < $3::timestamptz returning b.status
    ), going_on as (update frondsight.workspaces set ended_at = null where id = $1 and ended_at is not null and (select status from stored) = any($16))
    select status from stored`, [workspaceId, customer, row.asked, counts?.status ?? null, counts?.id ?? null, sold?.plan ?? null, counts ? "scale" : null, sold?.events ?? null, counts ? UNKNOWN_EVENTS : null, interval,
      timeOf(end), timeOf(counts?.cancel_at ?? (counts?.cancel_at_period_end ? end : null)), owes(counts), settled, row.checkout_id, RUNS])).rows.length);
  forgetStanding(workspaceId);
  if (stored && lives(counts) && !sold) await tellOperator(`billing price ${price?.id}`, `Price ${price?.id} at Stripe does not say what it is for, and workspace ${workspaceId} pays it. Set plan (${sizes.map(plan => plan.id).join(", ")}) and events (such as 500000) in its metadata. Until then the workspace keeps what it had, or gets ${count(UNKNOWN_EVENTS)} events a month.`);
  const others = all.filter(sub => lives(sub) && sub !== counts);
  if (stored && others.length) await tellOperator(`billing double ${workspaceId}`, `Workspace ${workspaceId} has more than one subscription at Stripe. ${counts.id} counts. Cancel and refund ${others.map(sub => sub.id).sort().join(" and ")}, customer ${customer}.`);
  return { row, all, counts };
}

/** What can still be paid. After the last try Stripe writes an invoice off, if its settings say so, and takes the money for it all the same. Asked in this order, one that is written off right now is not missed. */
const payable = async (of: { customer: string } | { subscription: string }): Promise<any[]> => [...await stripe.all("/v1/invoices", { ...of, status: "open" }), ...await stripe.all("/v1/invoices", { ...of, status: "uncollectible" })];
/** Voids an invoice that nobody has to pay any more, and says whether somebody has paid it. A person has to look at one that Stripe does not void. */
async function voided(id: string): Promise<{ paid: boolean }> {
  try { await stripe.post(`/v1/invoices/${id}/void`); return { paid: false }; }
  catch (error) {
    if (!(error instanceof StripeError) || canPass(error)) throw error;
    const { status } = await stripe.get(`/v1/invoices/${id}`);
    if (!["paid", "void"].includes(status)) await tellOperator(`billing invoice ${id}`, `Nobody has to pay invoice ${id} any more, but Stripe does not void it. Do it by hand, or it can still be paid. ${error.message}`);
    return { paid: status === "paid" };
  }
}
/** Stripe leaves invoices open when their subscription ends, and in the portal they could still be paid, also next to a new plan. When this fails, the next look makes up for it. */
async function voidLeftovers({ row, all }: Found): Promise<void> {
  if (!all.some(isOver)) return;
  try {
    for (const invoice of await payable({ customer: row.customer_id! }))
      if (all.some(sub => sub.id === invoice.parent?.subscription_details?.subscription && isOver(sub))) await voided(invoice.id);
  } catch (error) { console.error(`[frondsight] could not void what is open for ${row.customer_id}:`, error instanceof Error ? printable(error.message) : error); }
}

/** Asks Stripe and stores the answer. */
export async function refreshSubscription(workspaceId: string, ended?: string): Promise<void> {
  const found = billingSettings().key ? await look(workspaceId, ended) : undefined;
  if (found) await voidLeftovers(found);
}
/** After a change. It is made, whatever happens here, and Stripe sends an event for it too. */
async function settle(workspaceId: string): Promise<void> {
  try { await refreshSubscription(workspaceId); }
  catch (error) { console.error(`[frondsight] could not look at the plan of ${workspaceId} after a change:`, error instanceof Error ? printable(error.message) : error); }
}

/** What a page can do without, it waits for no longer than this. */
export const inTime = <T>(work: Promise<T>): Promise<T | undefined> => Promise.race([work, new Promise<undefined>(resolve => { setTimeout(resolve, 5_000, undefined); })]);
/**
 * For the page of a workspace, before it shows anything. It asks Stripe when somebody comes back from there, with `from=stripe`
 * in the address, when a purchase was begun and may be paid by now, and when the period that we know of is over. It never
 * throws, and the page opens in any case.
 */
export async function refreshForPage(workspaceId: string, from?: unknown): Promise<void> {
  if (!billingReady() || !isUuid(workspaceId)) return;
  try {
    const row = await one(`select 1 from frondsight.billing where workspace_id = $1 and customer_id is not null
      and ($2 or checkout_id is not null or (status = any($3) and least(cancel_at, period_end) < now()))`, [workspaceId, from === "stripe", RUNS]);
    if (row && mayAsk(`page ${workspaceId}`)) await inTime(refreshSubscription(workspaceId));
  } catch (error) { console.error(`[frondsight] could not look at the plan of ${workspaceId} for its page:`, error instanceof Error ? printable(error.message) : error); }
}

/**
 * Every round of the background work, for the ones that nobody asked about for a day. Stripe tells us of every change, and
 * this finds what got lost. A checkout that was begun is asked about every hour, or somebody who paid could wait for a day.
 */
export async function repairSubscriptions(now: Date): Promise<void> {
  if (!billingReady()) return;
  const until = Date.now() + 60_000;
  let failures = 0;
  for (const { workspace_id, checked_at } of await sql<BillingRow>(`select workspace_id, checked_at from frondsight.billing where customer_id is not null
      and checked_at < $1::timestamptz - case when checkout_id is null then interval '1 day' else interval '1 hour' end order by checked_at limit 1000`, [now])) {
    if (Date.now() > until) return;
    try { await refreshSubscription(workspace_id); failures = 0; }
    catch (error) {
      console.error(`[frondsight] could not check the plan of ${workspace_id}:`, error instanceof Error ? printable(error.message) : error);
      if (!(error instanceof StripeError)) continue;
      const refused = error.status === 401 || error.status === 403;
      if (refused) await tellOperator("billing key", `Stripe refuses BILLING_STRIPE_KEY, so nobody can buy or change a plan. ${error.right ? `It lacks the right ${error.right}.` : "Was it replaced?"} Run \`billing check\` once it is right.`);
      // One customer who makes trouble must not keep the others waiting, but when nothing works the next round tries again.
      if (!refused && ++failures < 5) continue;
      if (!refused && now.getTime() - checked_at.getTime() > 48 * HOUR * 1000) await tellOperator("billing silent", "Stripe has not answered for two days, so nobody knows whether the plans here are still right. The log has the errors.");
      return;
    }
  }
}

/** What we want to hear about. Each one is only a reason to ask. */
export const EVENTS = [
  "checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed",
  "invoice.paid", "invoice.payment_failed", "invoice.payment_action_required",
];
const idOf = (it: unknown): string | undefined => (typeof it === "string" ? it : (it as { id?: string } | null)?.id);

/** An event of Stripe whose signature is right. It can come late, twice, and before the one that happened first. */
export async function takeEvent(event: any): Promise<void> {
  const object = event?.data?.object, customer = idOf(object?.customer);
  if (!customer || !EVENTS.includes(event.type)) return;
  const row = await one<BillingRow>("select workspace_id from frondsight.billing where customer_id = $1", [customer]);
  if (row) return refreshSubscription(row.workspace_id, event.type === "customer.subscription.deleted" ? object.id : undefined);
  // One of ours who is missing here has paid, so somebody has to know.
  if (!event.type.startsWith("customer.subscription.") || !isPlan(object)) return;
  const sub = await stripe.get(`/v1/subscriptions/${object.id}`).catch(nothing);
  if (lives(sub)) await adopt(sub);
}
/** The account can sell other things too. A plan names its workspace, or it is one of our products, also at a price that somebody made by hand. */
export const isPlan = (sub: any): boolean => !!sub.metadata?.workspace || sizes.some(plan => productId(plan) === idOf(sub.items?.data?.[0]?.price?.product));
/** A plan of a customer that nobody here knows, as after a backup was put back. It belongs to the workspace that it names, unless something else is paid there. Then a person has to look, and this says at what. */
export async function adopt(sub: any): Promise<string | undefined> {
  const workspaceId = sub.metadata?.workspace, customer = idOf(sub.customer)!;
  const [mine] = isUuid(workspaceId) ? await sql(`insert into frondsight.billing as b (workspace_id, customer_id) select id, $2 from frondsight.workspaces where id = $1
    on conflict (workspace_id) do update set customer_id = excluded.customer_id where b.customer_id is null or b.status <> all($3) returning workspace_id`, [workspaceId, customer, [...RUNS, ...OWES]]) : [];
  if (mine) { await refreshSubscription(workspaceId); return undefined; }
  const text = `Subscription ${sub.id} of customer ${customer} runs at Stripe ${workspaceId ? `for workspace ${workspaceId}, which is not here or pays for another one. Cancel and refund it, or find out whose it is.` : "and does not say for which workspace, so nobody gets anything for it. Write `workspace` and the id of the workspace into its metadata, or cancel and refund it."}`;
  await tellOperator(`billing stray ${sub.id}`, text);
  return text;
}

/** Where everybody comes back to from Stripe. `from` tells the page to ask before it shows anything. */
const back = (workspaceId: string) => `${publicUrl()}/workspace/${workspaceId}?tab=plan&from=stripe`;

/** The plan that somebody chose in a browser, which can send anything, also a size that is not sold yet. */
function chosen(id: PlanId, interval: Interval): Plan {
  const plan = plans.find(plan => plan.id === id);
  if (!plan || (interval !== "month" && interval !== "year")) throw new Error("Choose one of the plans, by month or by year.");
  if (!billingReady() || !publicUrl()) throw new Error("Plans cannot be bought here yet.");
  return plan;
}
/** Somebody who is suspended can end a plan and see invoices, and nothing else. */
async function usable(workspaceId: string): Promise<Workspace> {
  const workspace = await workspaceById(workspaceId);
  if (!workspace) throw new Error("This workspace no longer exists.");
  if (workspace.suspended_at) throw new Error(`This workspace is suspended, so its plan stays as it is.${supportEmail() ? ` Write to ${supportEmail()} to sort it out.` : ""}`);
  return workspace;
}
/** The price at Stripe. When it is not what we say on every page, nobody pays it. */
async function priceOf(plan: Plan, interval: Interval): Promise<any> {
  const key = lookupKey(plan, interval), [price] = (await stripe.get("/v1/prices", { lookup_keys: [key], active: true })).data, wrong = price ? differences(price, plan, interval) : ["it is missing"];
  if (!wrong.length) return price;
  await tellOperator(`billing price ${key}`, `The price ${key} at Stripe is not what is sold here: ${wrong.join(", ")}. Nobody can buy it until you run \`billing setup\`.`);
  throw new Error(`The plan with ${count(plan.events)} events cannot be chosen right now. We have been told and look into it.${help()}`);
}
const unclear = () => new Error(`Stripe does not know the plan of this workspace. We have been told and look into it.${help()}`);

/** Ends a checkout that is still open, so nobody can pay in it any more. One that is paid shows at the next look. */
async function endCheckout(workspaceId: string): Promise<void> {
  const open = isUuid(workspaceId) ? (await one<BillingRow>("select checkout_id from frondsight.billing where workspace_id = $1", [workspaceId]))?.checkout_id : null;
  if (!open) return;
  try { await stripe.post(`/v1/checkout/sessions/${open}/expire`); }
  catch (error) {
    if (!(error instanceof StripeError) || (error.status !== 400 && error.status !== 404)) throw error;
    if ((await stripe.get(`/v1/checkout/sessions/${open}`).catch(nothing))?.status === "open") throw new Error("Somebody is paying for this workspace right now. Look at the plan again in a minute.");
  }
}

/** The address of a page where this plan can be paid. */
export async function startCheckout(workspaceId: string, planId: PlanId, interval: Interval, email: string): Promise<string> {
  const plan = chosen(planId, interval);
  return alone(workspaceId, async () => {
    const workspace = await usable(workspaceId);
    if (!limits.checkout.allow(workspaceId)) throw new Error("A lot of purchases were begun for this workspace today. Wait two hours, then try again.");
    // First nobody can pay any more, and then we look whether somebody has. The other way round, somebody could pay in between.
    await endCheckout(workspaceId);
    const found = await look(workspaceId);
    if (found?.unknown && lives(found.row)) throw unclear();
    if (runs(found?.counts)) throw new Error("This workspace has a plan already. Change that one, so that nobody pays twice.");
    if (owes(found?.counts)) throw new Error("A payment for the plan of this workspace is still open. Pay it, or end the plan first.");
    // Or somebody could pay for the plan before as well.
    if (found) await voidLeftovers(found);
    const price = await priceOf(plan, interval), first = firstPayment(workspace, plan);
    if (first === "never") throw new Error("This workspace has as much as this plan for free, so there is nothing to pay.");

    const customer = await customerFor(workspaceId, found?.row.customer_id, email);
    const checkout = await stripe.post("/v1/checkout/sessions", {
      mode: "subscription", customer, client_reference_id: workspaceId, metadata: { workspace: workspaceId }, line_items: [{ price: price.id, quantity: 1 }], success_url: back(workspaceId), cancel_url: back(workspaceId),
      subscription_data: { metadata: { workspace: workspaceId }, trial_end: first ? first.getTime() / 1000 : undefined },
      ...taxed(), ...(billingSettings().tax === "automatic" ? { customer_update: { name: "auto", address: "auto" } } : {}),
    });
    // Whoever is not in here cannot be ended by the next one, so nobody gets the address before it is stored.
    if (!(await sql("update frondsight.billing set checkout_id = $2 where workspace_id = $1 returning 1", [workspaceId, checkout.id])).length) throw new Error("This workspace no longer exists.");
    return checkout.url as string;
  });
}
/** Who looks after the taxes of a checkout: Stripe as the seller, Stripe's calculation for the operator, or nobody. */
export function taxed(): Params {
  const { tax } = billingSettings();
  return tax === "managed" ? { managed_payments: { enabled: true } } : tax === "automatic" ? { automatic_tax: { enabled: true }, tax_id_collection: { enabled: true }, billing_address_collection: "required" } : {};
}
/**
 * When somebody who buys this plan now pays for the first time: when the trial ends, or a gift that is as large as the plan.
 * Null is at once, also in the last two days before that, because Stripe takes no day that is so close. "never" is a gift
 * without an end, or for longer than the two years for which Stripe lets anybody wait.
 */
export function firstPayment(workspace: Pick<Workspace, "trial_ends_at" | "gift_plan" | "gift_until">, plan: Plan, now = new Date()): Date | null | "never" {
  const gift = planById(workspace.gift_plan), given = gift && gift.events >= plan.events ? workspace.gift_until?.getTime() ?? Infinity : 0;
  const free = Math.floor(Math.max(workspace.trial_ends_at?.getTime() ?? 0, given) / 1000) * 1000, wait = (free - now.getTime()) / 1000 / HOUR;
  return wait > 700 * 24 ? "never" : wait > 48.2 ? new Date(free) : null;
}
/** Receipts go to whoever buys. A customer who was deleted at Stripe cannot buy any more, so there has to be a new one. */
async function customerFor(workspaceId: string, known: string | null | undefined, email: string): Promise<string> {
  if (known && (await stripe.post(`/v1/customers/${known}`, { email }).catch(nothing))) return known;
  const { id } = await stripe.post("/v1/customers", { email, metadata: { workspace: workspaceId } });
  await sql("insert into frondsight.billing (workspace_id, customer_id) values ($1, $2) on conflict (workspace_id) do update set customer_id = excluded.customer_id, checkout_id = null", [workspaceId, id]);
  return id;
}

/** The address of Stripe's own page about invoices, the way of paying and cancelling. */
export async function openPortal(workspaceId: string): Promise<string> {
  notAgain(workspaceId);
  return inWords(async () => {
    const row = isUuid(workspaceId) ? await one<BillingRow>("select customer_id from frondsight.billing where workspace_id = $1 and customer_id is not null", [workspaceId]) : undefined;
    if (!row) throw new Error("Nothing was bought for this workspace yet, so there are no invoices.");
    const settings = (await stripe.all("/v1/billing_portal/configurations", { active: true })).find(isOurs);
    if (!settings) {
      await tellOperator("billing portal", "The settings of the customer portal are missing at Stripe, so nobody gets to their invoices. Run `billing setup`.");
      throw new Error(`The invoices cannot be opened right now. We have been told and look into it.${help()}`);
    }
    const session = await stripe.post("/v1/billing_portal/sessions", { customer: row.customer_id!, configuration: settings.id, return_url: back(workspaceId) }).catch(nothing);
    if (!session) throw new Error(`Stripe has no invoices of this workspace any more.${help()}`);
    return session.url;
  });
}
/** Our settings of the portal. The ones that the account has besides are none of our business. */
export const isOurs = (settings: any): boolean => settings.metadata?.frondsight === "portal";

/** What a change of plan costs, in cents, as Stripe works it out. */
export interface Change {
  /** Of all amounts in here, such as "EUR". */ currency: string;
  /** The price at Stripe that was seen. */ price: string;
  /** Charged now, with tax and after what is left of the old plan. Below zero it becomes credit for the next payments. */ due: number;
  /** What it costs from the next period on, with tax. */ then: number; /** The start of that period. */ from: Date | null; prorationDate: number;
  /** The tax in what is settled now, and in what every later period costs. */ dueTax: number; thenTax: number;
  /** Credit from before that is taken off now. */ credit: number;
  /** What this month has too much of for the new plan. */ warning?: string; /** For somebody who pays in a currency of their own. */ converted?: string;
}
/** The tax in an invoice, and the credit from before that pays for a part of it. */
export const taxIn = (invoice: any): number => invoice.total - (invoice.total_excluding_tax ?? invoice.total);
export const creditIn = (invoice: any): number => Math.max(0, Math.min(-(invoice.starting_balance ?? 0), invoice.total));
/** A change that waits for its payment holds credit, and a preview does not see it. It comes back when nobody pays, and when another change takes the place of that one. */
export function withHeld(invoice: any, waiting: any): any {
  const back = waiting?.status === "open" ? waiting.starting_balance - waiting.ending_balance : 0, starting_balance = invoice.starting_balance + back;
  return back ? { ...invoice, starting_balance, amount_due: Math.max(0, invoice.total + starting_balance) } : invoice;
}
/** With Stripe as the seller, buyers can pay in their own currency, and only Stripe knows the rate. Its invoices stay in ours. */
export function convertedAt(sub: any): string | undefined {
  const theirs = sub.presentment_details?.presentment_currency;
  return theirs && theirs !== sub.items.data[0].price.currency ? `You pay in ${theirs.toUpperCase()}, and Stripe converts the amount when it charges you.` : undefined;
}

/** The plan as Stripe has it right now, and the price that somebody wants instead. Throws why it cannot be changed. */
async function changing(workspaceId: string, plan: Plan, interval: Interval) {
  await usable(workspaceId);
  const found = await look(workspaceId), sub = found?.counts;
  if (found?.unknown && lives(found.row)) throw unclear();
  if (owes(sub)) throw new Error("A payment for this plan is still open. Pay it first, then you can change the plan.");
  if (!runs(sub)) throw new Error("This workspace has no plan to change. Choose one and buy it.");
  const item = sub.items.data[0];
  if (isCancelled(sub)) throw new Error(`This plan ends on ${date(timeOf(sub.cancel_at ?? item.current_period_end)!, "UTC")}. Keep it first, then you can change it.`);
  const price = await priceOf(plan, interval), trial = sub.status === "trialing", waiting = sub.pending_update ? await stripe.get(`/v1/invoices/${idOf(sub.latest_invoice)}`) : undefined;
  // In a trial Stripe moves no day of billing: it is the end of the trial.
  return { sub, item, price, trial, waiting, items: [{ id: item.id as string, price: price.id as string }], ...(!trial && price.recurring.interval !== item.price.recurring.interval ? { anchor: { billing_cycle_anchor: { type: "now" } } } : {}) };
}

export async function previewChange(workspaceId: string, planId: PlanId, interval: Interval): Promise<Change> {
  const plan = chosen(planId, interval);
  notAgain(workspaceId);
  return inWords(async () => {
    const { sub, item, price, trial, waiting, items, anchor } = await changing(workspaceId, plan, interval);
    if (price.id === item.price.id) throw new Error("That is the plan you have already.");
    const prorationDate = Math.min(Math.max(seconds(), item.current_period_start), item.current_period_end);
    const ask = (how: object) => stripe.post("/v1/invoices/create_preview", { customer: idOf(sub.customer), subscription: sub.id, subscription_details: { items, ...anchor, ...how } });
    // The second one leaves out what is settled between the two plans, and that is what every later period costs.
    const [now, later] = await Promise.all([trial ? undefined : ask({ proration_behavior: "always_invoice", proration_date: prorationDate }).then(invoice => withHeld(invoice, waiting)), ask({ proration_behavior: "none" })]);
    const ends = later.lines.data.map((line: any) => line.period.end);
    return {
      price: price.id, currency: later.currency.toUpperCase(), due: !now ? 0 : now.total < 0 ? now.total : now.amount_due, then: later.total, from: timeOf(anchor ? Math.max(...ends) : item.current_period_end), prorationDate,
      dueTax: now ? taxIn(now) : 0, thenTax: taxIn(later), credit: now ? creditIn(now) : 0, warning: await tooSmall(workspaceId, plan), converted: convertedAt(sub),
    };
  });
}
/** What happens to the month that is running now, when it has too much for the plan. */
async function tooSmall(workspaceId: string, plan: Plan): Promise<string | undefined> {
  const now = new Date(), [row, used] = await Promise.all([one<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [workspaceId]), usageOf(workspaceId, now)]);
  const month = row && monthOf(standingOf(row, { ...row, plan: plan.id, events: plan.events, status: "active" }, true, now), row, used);
  return month && (month.over || month.full || month.stopped) ? month.text : undefined;
}

/** Changes the plan to what was seen in the preview. Gives back an address when the payment needs something from the customer, and until it is paid nothing changes. */
export async function changePlan(workspaceId: string, planId: PlanId, interval: Interval, seen: Pick<Change, "price" | "prorationDate"> & Partial<Pick<Change, "due">>): Promise<string | undefined> {
  const plan = chosen(planId, interval), old = () => new Error("The amounts have changed since you looked at them. Look at the change once more.");
  return alone(workspaceId, async () => {
    const { sub, item, price, trial, waiting, items, anchor } = await changing(workspaceId, plan, interval);
    // Somebody pressed twice, or another admin was faster.
    if (price.id === item.price.id) return undefined;
    // What was seen counts to the second for an hour, and only inside the period: with an older date, somebody could have a month for nothing.
    if (price.id !== seen?.price || !Number.isInteger(seen.prorationDate) || Math.abs(seconds() - seen.prorationDate) > HOUR || seen.prorationDate < item.current_period_start || seen.prorationDate > item.current_period_end) throw old();
    const how = trial ? { proration_behavior: "none" } : { ...anchor, proration_behavior: "always_invoice", proration_date: seen.prorationDate };
    if (seen.due !== undefined && !trial) {
      const now = withHeld(await stripe.post("/v1/invoices/create_preview", { customer: idOf(sub.customer), subscription: sub.id, subscription_details: { items, ...how } }), waiting);
      if (seen.due !== (now.total < 0 ? now.total : now.amount_due)) throw old();
    }
    // One that waits goes first. Stripe would drop it too, but this way its credit is back for sure, and nobody pays it in between.
    if (waiting && (await voided(waiting.id)).paid) throw old();
    try {
      const changed = await stripe.post(`/v1/subscriptions/${sub.id}`, { items, ...how, ...(trial ? {} : { payment_behavior: "pending_if_incomplete" }), expand: ["latest_invoice"] });
      await settle(workspaceId);
      return changed.pending_update ? changed.latest_invoice?.hosted_invoice_url ?? (await openPortal(workspaceId)) : undefined;
    } catch (error) {
      if (!canPass(error)) throw error;
      // It can have been changed all the same.
      if ((await look(workspaceId))?.counts?.items.data[0].price.id === price.id) return undefined;
      throw error;
    }
  });
}

/**
 * Ends one at once. What is open for it is voided first, so that nobody pays for a plan that is over. False when somebody has
 * paid in the meantime: then it goes on. Whoever paid before the list of invoices was made is seen in the state, and whoever
 * paid after it when Stripe refuses to void.
 */
async function endNow(sub: any, whatever = false): Promise<boolean> {
  const open = await payable({ subscription: sub.id });
  if (!whatever && runs(await stripe.get(`/v1/subscriptions/${sub.id}`).catch(nothing))) return false;
  for (const invoice of open) if ((await voided(invoice.id)).paid && !whatever) return false;
  try { await stripe.delete(`/v1/subscriptions/${sub.id}`).catch(nothing); }
  catch (error) {
    // Without an open invoice Stripe counts it as paid from now on, so nobody would come back to it.
    if (open.length) await tellOperator(`billing end ${sub.id}`, `Subscription ${sub.id} of customer ${idOf(sub.customer)} should end, and what was open for it is void, but Stripe did not end it. If it still runs, end it there by hand.`);
    throw error;
  }
  return true;
}
/** Without a key nothing can be ended. That must not look as if it had been. */
async function toEnd(workspaceId: string): Promise<boolean> {
  const row = isUuid(workspaceId) ? await one<BillingRow>("select * from frondsight.billing where workspace_id = $1 and customer_id is not null", [workspaceId]) : undefined;
  if (row && billingSettings().key) return true;
  if (!lives(row)) return false;
  await tellOperator(`billing key ${workspaceId}`, `Subscription ${row!.subscription_id} of workspace ${workspaceId} should end, but BILLING_STRIPE_KEY is not set. End it at Stripe by hand, or set the key.`);
  throw new Error(`The plan of this workspace cannot be ended right now. We have been told and look into it.${help()}`);
}

/** At the end of the period that is paid. With an open payment nothing is paid, so it ends at once. Fine without a plan. */
export async function cancelPlan(workspaceId: string): Promise<void> {
  if (!(await toEnd(workspaceId))) return;
  await alone(workspaceId, async () => {
    const found = await look(workspaceId);
    if (found?.unknown && lives(found.row)) throw unclear();
    for (const sub of found?.all ?? []) if ((owes(sub) ? !(await endNow(sub)) : runs(sub)) && !isCancelled(sub)) await stripe.post(`/v1/subscriptions/${sub.id}`, { cancel_at_period_end: true });
    await settle(workspaceId);
  });
}

/** Takes a cancellation back. */
export async function keepPlan(workspaceId: string): Promise<void> {
  await alone(workspaceId, async () => {
    await usable(workspaceId);
    const found = await look(workspaceId);
    let sub = found?.counts;
    if (found?.unknown && lives(found.row)) throw unclear();
    if (!runs(sub)) throw new Error("This plan is over already. Choose one to go on.");
    // Stripe refuses both in one request.
    if (sub.cancel_at_period_end) sub = await stripe.post(`/v1/subscriptions/${sub.id}`, { cancel_at_period_end: false });
    if (sub.cancel_at) await stripe.post(`/v1/subscriptions/${sub.id}`, { cancel_at: "" });
    await settle(workspaceId);
  });
}

/**
 * At once, every subscription of this customer. Fine without one, and with one that is over or that Stripe does not know.
 * As long as the workspace is not closed, this is for a payment that never came: when it came after all, the plan goes on and
 * this throws. What is closed ends in any case.
 */
export async function endSubscription(workspaceId: string): Promise<void> {
  if (!(await toEnd(workspaceId))) return;
  await alone(workspaceId, async () => {
    const closed = !(await workspaceById(workspaceId));
    await endCheckout(workspaceId);
    const found = await look(workspaceId);
    if (found?.unknown && lives(found.row)) await tellOperator(`billing lost ${workspaceId}`, `Subscription ${found.row.subscription_id} of customer ${found.row.customer_id} should end, but Stripe does not know the customer. If it is in another account, end it there by hand.`);
    for (const sub of found?.all ?? []) if (!isOver(sub) && ((runs(sub) && !closed) || !(await endNow(sub, closed)))) { await settle(workspaceId); throw new Error(PAID); }
    await settle(workspaceId);
  });
}

/** Ends a checkout that is still open, then asks Stripe what the workspace has. */
export async function closeCheckout(workspaceId: string): Promise<void> {
  if (!(await toEnd(workspaceId))) return;
  await alone(workspaceId, async () => { await endCheckout(workspaceId); await refreshSubscription(workspaceId); });
}
