/**
 * Reads a whole Stripe account once, and from then on asks every half hour what is new. Everything is stored under the id that
 * Stripe gave it, so reading a thing twice changes nothing, and a read that was cut off goes on where it stopped.
 */
import { gatherStatistics, one, sql, tx, type Queryable } from "../core/db.ts";
import { numberEnv } from "../core/env.ts";
import { withLease } from "../core/lease.ts";
import { decrypt } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { cleanProps } from "../ingest/privacy.ts";
import { factsOf, saveFacts, saveSubscription, settled, subscriptionById, type Subscription } from "../ingest/subscriptions.ts";
import { billedBy, discountsOf, lastingDiscounts, monthsIn, soldIn, STATUS, worthOf } from "./amounts.ts";
import { stripeClient, StripeProblem, type StripeClient } from "./client.ts";
import { idOf, ownerOf } from "./owner.ts";
import { saveCharge, saveCheckout, saveInvoice, saveRefunds, timeOf } from "./record.ts";

/** The order matters: who somebody is comes first, and a payment of its own is what no invoice and no checkout knows about. */
export const STAGES = ["customers", "subscriptions", "checkouts", "invoices", "charges", "refunds", "history"] as const;
export type Stage = (typeof STAGES)[number];
export interface Connection {
  site_id: string; key_enc: string; key_end: string; test: boolean; connected_at: Date; asked_at: Date | null; ok_at: Date | null; error: string | null; without: string[];
  stage: Stage | null; after_id: string | null; since: Date | null; counts: Partial<Record<Stage, number>>; heard_at: Date; heard: string[];
}

const MINUTE = 60_000, DAY = 86_400_000;
/** Stripe keeps events for 30 days. After a longer break, everything that can have changed is read again. */
const FORGOTTEN = 25 * DAY;
/** An invoice can be paid long after it was made, and lists only go by the day something was made. */
const REACH = 120 * DAY;
/** Events of the last minutes are asked for again, because one can turn up late. What was heard before is skipped by its id. */
const OVERLAP = 10 * MINUTE;
/** After a break, the events of a few hours are read at a time, so memory never holds them all. */
const WINDOW = 6 * 60 * MINUTE;
const TYPES = ["customer.created", "customer.updated", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed", "checkout.session.completed",
  "checkout.session.async_payment_succeeded", "invoice.paid", "charge.succeeded", "charge.captured", "charge.refunded", "refund.created", "refund.updated", "refund.failed"];

/** The key was taken away or replaced while a read was going on. */
class Replaced extends Error {}
const seconds = (date: Date) => String(Math.floor(date.getTime() / 1000));
/** Something that cannot be found any more is no reason to stop reading the rest. A detail that Stripe refuses to give is none either. */
const maybe = async <T>(work: Promise<T>, detail = false): Promise<T | null> => { try { return await work; } catch (error) { if (error instanceof StripeProblem && (error.status === 404 || (detail && error.status === 400))) return null; throw error; } };

class Reader {
  private readonly site: Site; private readonly link: Connection; private readonly stripe: StripeClient; private readonly until: number;
  private readonly prices = new Map<string, any>();
  private readonly products = new Map<string, string | null>();

  constructor(site: Site, link: Connection, stripe: StripeClient, until: number) { this.site = site; this.link = link; this.stripe = stripe; this.until = until; }

  /** Writes only as long as this key is the one that is connected. */
  private save(run: (db: Queryable) => Promise<unknown>) {
    return tx(async db => {
      const { rowCount } = await db.query("select 1 from frondsight.stripe_connections where site_id = $1 and connected_at = $2 for share", [this.site.id, this.link.connected_at]);
      if (!rowCount) throw new Replaced();
      await run(db);
    });
  }
  private async note(change: Partial<Connection>) {
    Object.assign(this.link, change);
    const names = Object.keys(change);
    const rows = await sql(`update frondsight.stripe_connections set ${names.map((name, index) => `${name} = $${index + 3}`).join(", ")} where site_id = $1 and connected_at = $2 returning 1`, [this.site.id, this.link.connected_at, ...Object.values(change)]);
    if (!rows.length) throw new Replaced();
  }

  /** The past, one list after the other. False when the time for this turn is over and there is more to read. */
  async past(): Promise<boolean> {
    for (let stage = this.link.stage; stage; stage = this.link.stage) {
      if (!(stage === "history" ? await this.history() : await this.list(stage))) return false;
      await this.note({ stage: STAGES[STAGES.indexOf(stage) + 1] ?? null, after_id: null });
    }
    await gatherStatistics(["events", "accounts", "subscriptions", "subscription_changes", "stripe_customers"]);
    return true;
  }

  private async list(stage: Exclude<Stage, "history">): Promise<boolean> {
    const seesCustomers = !this.link.without.includes("customer_read");
    if (stage === "customers" && !seesCustomers) return true;
    // A plan and a customer from long ago can have changed yesterday, so those are always read in full.
    const made = this.link.since && { "created[gte]": seconds(new Date(this.link.since.getTime() - REACH)) };
    const [path, params, save] = {
      customers: ["/v1/customers", {}, (items: any[]) => this.customers(items)],
      subscriptions: ["/v1/subscriptions", { status: "all", "expand[]": ["data.discounts.source.coupon", "data.latest_invoice", ...(seesCustomers ? ["data.customer"] : [])] }, (items: any[]) => this.subscriptions(items.map(object => ({ object, at: new Date() })))],
      checkouts: ["/v1/checkout/sessions", { status: "complete", ...made }, async (items: any[]) => { for (const item of items) await this.save(db => saveCheckout(db, this.site, item)); }],
      invoices: ["/v1/invoices", { status: "paid", "expand[]": ["data.payments"], ...made }, (items: any[]) => this.invoices(items)],
      charges: ["/v1/charges", { ...made }, async (items: any[]) => { for (const item of items) await this.save(db => saveCharge(db, this.site, item)); }],
      refunds: ["/v1/refunds", { "expand[]": ["data.charge"], ...made }, (items: any[]) => this.refunds(items)],
    }[stage] as [string, Record<string, string | string[]>, (items: any[]) => Promise<void>];
    try {
      for await (const page of this.stripe.pages(path, params, this.link.after_id)) {
        await save(page);
        await this.note({ after_id: page[page.length - 1].id, counts: { ...this.link.counts, [stage]: (this.link.counts[stage] ?? 0) + page.length } });
        if (Date.now() > this.until) return false;
      }
    } catch (error) {
      // The last thing that was read has been deleted in the meantime, so there is nothing to go on from.
      if (!(error instanceof StripeProblem) || error.reason !== "resource_missing" || !this.link.after_id) throw error;
      await this.note({ after_id: null, counts: { ...this.link.counts, [stage]: 0 } });
      return this.list(stage);
    }
    return true;
  }

  /** Only what your own system wrote on a customer is looked at, to find the account. Names and addresses go no further than this line. */
  private async customers(items: any[]) {
    for (const item of items) { const id = idOf(item); if (id) await this.save(db => ownerOf(db, this.site, item, id, timeOf(item.created) ?? new Date())); }
  }

  /** What a list leaves out: all items of a long subscription, tiers, a price in another currency, and what a discount takes off. */
  private async complete(object: any) {
    if (object.items?.has_more) object.items = { data: await this.stripe.all("/v1/subscription_items", { subscription: object.id }) };
    for (const item of object.items?.data ?? []) {
      if (item.discounts?.some((discount: unknown) => typeof discount === "string")) item.discounts = (await maybe(this.stripe.get(`/v1/subscription_items/${item.id}`, { "expand[]": "discounts.source.coupon" }), true))?.discounts ?? [];
      if (item.price?.id) item.price = await this.price(item.price.id, item.price, object.currency);
    }
    const own = object.customer?.discount;
    if (own && typeof own.source?.coupon === "string" && !object.discounts?.length) object.customer.discount = (await maybe(this.stripe.get(`/v1/customers/${object.customer.id}`, { "expand[]": "discount.source.coupon" }), true))?.discount ?? null;
  }

  private async price(id: string, known?: any, currency?: string): Promise<any> {
    const other = Boolean(known && currency && known.currency !== currency), tiered = known?.billing_scheme === "tiered", key = other ? `${id} ${currency}` : id;
    if (this.prices.has(key)) return this.prices.get(key);
    let price = known;
    if (!known || other || tiered) {
      const full = await maybe(this.stripe.get(`/v1/prices/${id}`, { "expand[]": [...(tiered ? ["tiers"] : []), ...(other ? ["currency_options", ...(tiered ? [`currency_options.${currency}.tiers`] : [])] : [])] }), true);
      price = full ? { ...full, ...(other ? full.currency_options?.[currency!] : {}) } : known ?? null;
    }
    this.prices.set(key, price);
    return price;
  }

  private async product(id: string | null): Promise<string | null> {
    if (!id) return null;
    if (!this.products.has(id)) this.products.set(id, (cleanProps({ plan: (await maybe(this.stripe.get(`/v1/products/${id}`), true))?.name }, this.site.privacy_guard).props.plan as string | undefined) ?? null);
    return this.products.get(id)!;
  }

  private async subscriptions(items: { object: any; at: Date }[]) {
    for (const { object, at } of items) {
      const id = idOf(object), status = STATUS[object?.status], startedAt = timeOf(object?.start_date ?? object?.created), customerId = idOf(object?.customer);
      if (!id || !status || !startedAt || typeof object.currency !== "string") continue;
      await this.complete(object);
      const worth = worthOf(object, at.getTime()), ends = Math.max(0, ...(object.items?.data ?? []).map((item: any) => item.current_period_end ?? 0));
      const sub: Subscription = {
        id: `st:${id}`, source: "stripe", accountId: null, customerId, plan: await this.product(worth.product), status, currency: object.currency.toUpperCase(), monthly: Math.min(worth.monthly, 1e11), startedAt,
        trialEndsAt: timeOf(object.trial_end), canceledAt: timeOf(object.canceled_at), endsAt: timeOf(object.cancel_at) ?? (object.cancel_at_period_end ? timeOf(ends) : null), endedAt: timeOf(object.ended_at),
        props: { ...(worth.interval ? { interval: worth.interval } : {}), ...(worth.quantity && worth.quantity > 1 ? { quantity: worth.quantity } : {}) }, lasting: lastingDiscounts(discountsOf(object)).map(discount => discount.id),
      };
      await this.save(async db => {
        const owner = await ownerOf(db, this.site, object, customerId, startedAt);
        if (owner) await saveSubscription(db, this.site.id, { ...sub, accountId: owner.accountId }, at);
      });
    }
  }

  private async invoices(items: any[]) {
    const lasting = new Map((await sql("select id, lasting from frondsight.subscriptions where site_id = $1 and id = any($2)", [this.site.id, [...new Set(items.flatMap(item => (item.lines?.data ?? []).map((line: any) => `st:${(line.parent?.subscription_item_details ?? line.parent?.invoice_item_details)?.subscription}`)))]])).map(row => [row.id as string, row.lasting as string[]]));
    for (const item of items) {
      const lines = item.lines?.has_more ? await this.stripe.all(`/v1/invoices/${item.id}/lines`) : item.lines?.data ?? [];
      // Whether a line is for usage stands on its price. A shop that makes a new price for every sale would otherwise cost thousands of questions.
      for (const line of lines) { const id = line.pricing?.price_details?.price; if (typeof id === "string" && !this.prices.has(id) && this.prices.size < 300 && line.parent?.subscription_item_details) await this.price(id); }
      const bills = billedBy(item, lines, id => this.prices.get(id), id => lasting.get(`st:${id}`) ?? []).filter(bill => lasting.has(`st:${bill.subscription}`));
      const plans = await Promise.all(bills.map(bill => this.product(bill.product)));
      await this.save(async db => {
        await saveInvoice(db, this.site, item);
        for (const [index, bill] of bills.entries()) await db.query(
          `insert into frondsight.subscription_changes as c (site_id, subscription_id, at, monthly, plan, how) select $1, $2, $3, $4, $5, 'bill' where exists (select 1 from frondsight.subscriptions where site_id = $1 and id = $2)
           on conflict (site_id, subscription_id, at) do update set monthly = coalesce(excluded.monthly, c.monthly), plan = excluded.plan, how = 'bill' where c.how in ('start', 'bill')`, [this.site.id, `st:${bill.subscription}`, bill.at, bill.monthly === null ? null : Math.min(bill.monthly, 1e11), plans[index]]);
      });
    }
  }

  private async refunds(items: any[]) {
    const byPayment = Map.groupBy(items, item => idOf(item.payment_intent) ?? idOf(item.charge) ?? "");
    // Where a webhook has counted refunds of a payment before, all of them are needed to replace what it wrote.
    const heard = new Set((await sql("select distinct props ->> 'payment' as payment from frondsight.events where site_id = $1 and source = 'stripe' and name = 'refund' and props ->> 'payment' = any($2) and dedupe_key like 'st:evt\\_%'", [this.site.id, [...byPayment.keys()]])).map(row => row.payment as string));
    for (const [payment, list] of byPayment) {
      const charge = idOf(list[0].charge), all = heard.has(payment) && charge ? await this.stripe.all("/v1/refunds", { charge, "expand[]": ["data.charge"] }) : list;
      await this.save(db => saveRefunds(db, this.site, all));
    }
  }

  /** Old bills say what each subscription was worth and when. Together with what it is worth now, that makes its whole story. */
  private async history(): Promise<boolean> {
    const now = new Date(), changed = new Map<string, Date>();
    for await (const page of this.stripe.pages("/v1/events", { "types[]": ["customer.subscription.updated"], "created[gte]": seconds(new Date(now.getTime() - 30 * DAY)) }))
      for (const event of page) { const object = event.data?.object, before = event.data?.previous_attributes, at = timeOf(event.created); if (at && before?.items && soldIn(before) !== soldIn(object) && !changed.has(`st:${object.id}`)) changed.set(`st:${object.id}`, at); }
    for (;;) {
      const ids = (await sql("select distinct subscription_id as id from frondsight.subscription_changes where site_id = $1 and how = 'bill' and subscription_id > $2 order by 1 limit 200", [this.site.id, this.link.after_id ?? ""])).map(row => row.id as string);
      if (!ids.length) return true;
      for (const id of ids) await this.save(async db => {
        const sub = await subscriptionById(db, this.site.id, id), facts = await factsOf(db, this.site.id, id);
        if (!sub) return;
        // Nobody said when it stopped being paid. It was after the last period that was.
        const paid = facts.findLast(fact => fact.how === "bill" && fact.monthly);
        if (sub.status === "paused" && paid) sub.pausedAt = new Date(Math.min(now.getTime(), paid.at.getTime() + monthsIn(sub.props?.interval) * 30.4375 * DAY));
        await saveFacts(db, this.site.id, sub, facts, settled(facts, sub, now, changed.get(id)), now);
      });
      await this.note({ after_id: ids[ids.length - 1], counts: { ...this.link.counts, history: (this.link.counts.history ?? 0) + ids.length } });
      if (Date.now() > this.until) return false;
    }
  }

  /** What happened since the last time, a few hours of it at once. */
  async news(): Promise<void> {
    for (;;) {
      const from = new Date(this.link.heard_at.getTime() - OVERLAP), reach = this.link.heard_at.getTime() + WINDOW, asked = Date.now(), open = reach >= this.stripe.now();
      const events = (await this.stripe.all("/v1/events", { "types[]": TYPES, "created[gte]": seconds(from), ...(open ? {} : { "created[lt]": seconds(new Date(reach)) }) })).reverse(), heard = new Set(this.link.heard);
      // What time it is for Stripe is only known once it has answered. By a clock that runs ahead, everything until then would be skipped.
      const now = asked + this.stripe.now() - Date.now(), last = open || reach >= now, end = new Date(last ? Math.max(now, this.link.heard_at.getTime()) : reach);
      await this.hear(events.filter(event => !heard.has(event.id)));
      await this.note({ heard_at: end, heard: events.filter(event => event.created * 1000 >= end.getTime() - OVERLAP - MINUTE).map(event => event.id) });
      if (last) return;
    }
  }

  private async hear(events: any[]) {
    const customers: any[] = [], checkouts: [any, Date][] = [], charges: any[] = [], plans = new Map<string, { at: Date; sure: boolean }>(), invoices = new Set<string>(), refunded = new Set<string>();
    for (const { type, created, data } of events) {
      const object = data?.object, id = idOf(object), before = data?.previous_attributes ?? {}, at = timeOf(created) ?? new Date();
      if (!id) continue;
      if (type.startsWith("customer.subscription.")) {
        // At every renewal Stripe says that a subscription changed, but only its dates did.
        const sold = Boolean(before.items) && soldIn(before) !== soldIn(object), told = sold || type !== "customer.subscription.updated" || Object.keys(before).some(key => !["items", "latest_invoice", "current_period_start", "current_period_end", "next_pending_invoice_item_invoice", "default_payment_method"].includes(key));
        const known = plans.get(id), sure = sold || "status" in before || type !== "customer.subscription.updated";
        if (told && (sure || !known?.sure)) plans.set(id, { at, sure });
      } else if (type.startsWith("customer.")) {
        customers.push(object);
        // A discount on the customer changes what all of their plans are worth.
        if ("discount" in before) for (const plan of await this.stripe.all("/v1/subscriptions", { customer: id })) plans.set(plan.id, { at, sure: true });
      } else if (type.startsWith("checkout.")) checkouts.push([object, at]);
      else if (type === "invoice.paid") invoices.add(id);
      else if (type === "charge.succeeded" || type === "charge.captured") charges.push(object);
      else { const charge = type === "charge.refunded" ? id : idOf(object.charge); if (charge) refunded.add(charge); }
    }
    await this.customers(customers);
    for (const [id, { at }] of plans) {
      const object = await maybe(this.stripe.get(`/v1/subscriptions/${id}`, { "expand[]": ["discounts.source.coupon", "latest_invoice", ...(this.link.without.includes("customer_read") ? [] : ["customer.discount.source.coupon"])] }));
      if (object) await this.subscriptions([{ object, at }]);
    }
    for (const [session, at] of checkouts) await this.save(db => saveCheckout(db, this.site, session, at));
    for (const id of invoices) { const invoice = await maybe(this.stripe.get(`/v1/invoices/${id}`, { "expand[]": ["payments"] })); if (invoice) await this.save(db => saveInvoice(db, this.site, invoice)); }
    for (const charge of charges) await this.save(db => saveCharge(db, this.site, charge));
    for (const charge of refunded) { const list = await this.stripe.all("/v1/refunds", { charge, "expand[]": ["data.charge"] }); await this.save(db => saveRefunds(db, this.site, list)); }
  }

  /** Off for so long that Stripe has forgotten what happened. */
  async startOver() {
    if (this.link.stage || Date.now() - this.link.heard_at.getTime() <= FORGOTTEN) return;
    await this.stripe.get("/v1/events", { limit: "1" });
    await this.note({ stage: STAGES[0], after_id: null, since: this.link.heard_at, counts: {}, heard_at: new Date(this.stripe.now()), heard: [] });
  }
}

export interface Round { /** Someone else is reading, or nothing is connected. */ skipped?: boolean; /** There is more to read. */ more?: boolean; error?: string }

/** One turn of reading. `forMs` ends a long first read early, and the next turn goes on from there. */
export async function readStripe(siteId: string, options: { forMs?: number; client?: (key: string) => StripeClient } = {}): Promise<Round> {
  return (await withLease(`stripe:${siteId}`, async (): Promise<Round> => {
    const site = await siteById(siteId, true), link = await one<Connection>("update frondsight.stripe_connections set asked_at = now() where site_id = $1 returning *", [siteId]);
    if (!site || !link) return { skipped: true };
    const say = (error: string | null) => sql(`update frondsight.stripe_connections set error = $3${error ? "" : ", ok_at = now()"} where site_id = $1 and connected_at = $2`, [siteId, link.connected_at, error]);
    try {
      const key = decrypt(link.key_enc);
      if (!key) throw new StripeProblem("The key cannot be read any more, because APP_SECRET is another one now. Paste it again.", 0);
      const reader = new Reader(site, link, (options.client ?? stripeClient)(key), Date.now() + (options.forMs ?? Infinity));
      await reader.startOver();
      const done = await reader.past();
      if (done) await reader.news();
      await say(null);
      return { more: !done };
    } catch (error) {
      if (error instanceof Replaced) return { skipped: true };
      const message = error instanceof StripeProblem ? error.message : "Something went wrong here while reading from Stripe. The log of the server says more.";
      if (!(error instanceof StripeProblem)) console.error(`[frondsight] ${siteId}: reading from Stripe failed:`, error);
      await say(message);
      return { error: message };
    }
  })) ?? { skipped: true };
}

/** Reads at once after a key was connected. A read that still runs with the former key stops by itself, and this one takes over. */
export async function readStripeSoon(siteId: string): Promise<void> {
  for (let i = 0; i < 90; i++) {
    if (!(await one("select 1 from frondsight.stripe_connections where site_id = $1", [siteId])) || !(await readStripe(siteId)).skipped) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

export const stripeMinutes = () => numberEnv("STRIPE_EVERY_MINUTES", 30, 1, 1440);
/** Whether it is this site's turn: after half an hour, or at once while the past is still being read. */
export async function stripeDue(siteId: string): Promise<boolean> {
  return !!(await one("select 1 from frondsight.stripe_connections where site_id = $1 and (stage is not null or asked_at is null or asked_at < now() - $2::int * interval '1 minute' + interval '1 minute')", [siteId, stripeMinutes()]));
}
