/**
 * Reads a whole Stripe account once, and from then on asks every half hour what is new. Everything is stored under the id that
 * Stripe gave it, so reading a thing twice changes nothing, and a read that was cut off goes on where it stopped.
 */
import { tellOnce } from "../ads/broken.ts";
import { gatherStatistics, one, sql, type Queryable } from "../core/db.ts";
import { hosted, numberEnv } from "../core/env.ts";
import { withLease } from "../core/lease.ts";
import { decrypt } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { touchAccount } from "../ingest/identity.ts";
import { cleanProps } from "../ingest/privacy.ts";
import { countSubscriptions } from "../money/counted.ts";
import { factsOf, saveFacts, saveSubscription, settled, subscriptionById, type Subscription } from "../ingest/subscriptions.ts";
import { supportEmail } from "../operator.ts";
import { settleSources } from "../payments/owner.ts";
import { toldAll } from "../payments/twice.ts";
import { grown, refusal, storing, tally, tallyRoom } from "../usage/meter.ts";
import { standing } from "../workspace/standing.ts";
import { billedBy, discountsOf, lastingDiscounts, listOf, monthsIn, soldIn, STATUS, timeOf, worthOf } from "./amounts.ts";
import { hide, lastId, RIGHTS, stripeClient, StripeProblem, type Params, type StripeClient } from "./client.ts";
import { idOf, ownerOf, viaOf } from "./owner.ts";
import { follow, judge } from "./reasons.ts";
import { currencyOf, dayOf, fullDays, invoiceMoney, saveCharge, saveCheckout, saveDispute, saveInvoice, saveRefunds, type Room } from "./record.ts";

/** The order matters: who somebody is comes first, and a payment of its own is what no invoice and no checkout knows about. */
export const STAGES = ["customers", "subscriptions", "checkouts", "invoices", "charges", "refunds", "disputes", "history"] as const;
export type Stage = (typeof STAGES)[number];
export interface Counts extends Partial<Record<Stage, number>> {
  /** Payments and refunds that found no room any more, by the list they stood in and the day they were made. */
  left?: Partial<Record<Stage | "news", Record<string, number>>>;
  /** While old bills are put together: when each plan was last changed, in seconds. */ changed?: Record<string, number>;
  /** How many turns in a row have failed, which message was sent about that, and on a hosted install that the news of the last turn were not finished. */ failed?: number; told?: string; more?: boolean;
  /** When all of it was begun to be read once more, and when a right that the key did not have was tried last. In milliseconds. */ again?: number; tried?: number;
}
export interface Connection {
  site_id: string; key_enc: string; key_end: string; test: boolean; connected_at: Date; asked_at: Date | null; ok_at: Date | null; error: string | null; without: string[];
  stage: Stage | null; after_id: string | null; since: Date | null; counts: Counts; heard_at: Date; heard: string[]; /** What the workspace could hold of the past when something was left out. */ full_at: number | null;
  /** When all of it is read once more, because the rules changed or because somebody asked for it. */ again_at: Date | null;
}

const MINUTE = 60_000, DAY = 86_400_000;
/** Stripe keeps events for 30 days. After a longer break, everything that can have changed is read again. */
const FORGOTTEN = 25 * DAY;
/** An invoice can be paid long after it was made, and lists only go by the day something was made. */
const REACH = 120 * DAY;
/** Events of the last minutes are asked for again, because one can turn up late. What was heard before is skipped by its id. */
const OVERLAP = 10 * MINUTE;
/** After a break, the events of a few hours are read at a time, and of fewer when there are more than so many, so memory never holds them all. */
const WINDOW = 6 * 60 * MINUTE + OVERLAP, MANY = 500;
/** So many of the things that the news speak of are written down at once. */
const HANDFUL = 25;
/** On a hosted install others wait for their turn. After the first of these times no page is begun any more, and after the second Stripe is not asked any more. */
const TURN = 20_000, END = 28_000;
const TYPES = ["customer.created", "customer.updated", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed", "checkout.session.completed",
  "checkout.session.async_payment_succeeded", "invoice.paid", "charge.succeeded", "charge.captured", "charge.refunded", "refund.created", "refund.updated", "refund.failed"];
/** Asked for only when the key may read disputes. Stripe takes twenty names at most. */
const DISPUTES = ["charge.dispute.closed", "charge.dispute.funds_reinstated"];
/** Whoever began so long before the subscription was made in Stripe has paid somewhere else before. A few days are how a contract is dated back. */
const MOVED = 31 * DAY;

/** The key was taken away or replaced while a read was going on. */
class Replaced extends Error {}
/** The workspace takes nothing in for now. The message says why, and the read keeps its place. */
class Stopped extends Error {}
const seconds = (date: Date) => String(Math.floor(date.getTime() / 1000));
/** An id that somebody chose in Stripe, such as that of an old plan, can hold anything. */
const at = (path: string, id: string) => `${path}/${encodeURIComponent(id.toWellFormed())}`;
/** Something that cannot be found any more is no reason to stop reading the rest. A detail that Stripe refuses to give is none either. */
const maybe = async <T>(work: Promise<T>, detail = false): Promise<T | null> => { try { return await work; } catch (error) { if (error instanceof StripeProblem && (error.status === 404 || (detail && error.status === 400))) return null; throw error; } };
const partsOf = (value: any): Record<string, any> => (value && typeof value === "object" ? value : {});

/** Takes back what was counted as left out, because it is read again or belongs to nobody any more: all of it, or that of one list. */
export function takeBack(db: Queryable, link: Pick<Connection, "counts">, stage?: Stage): void {
  for (const [name, days] of Object.entries(link.counts.left ?? {})) if (!stage || name === stage) for (const [day, count] of Object.entries(days)) tally(db, new Date(day), { refused: count }, -1);
}

/** The newest change of each plan. Events come with the newest first. */
function changesIn(events: any[], known: Record<string, number> = {}): Record<string, number> {
  const found = new Map(Object.entries(known));
  for (const event of events) {
    const object = event.data?.object, id = idOf(object), before = partsOf(event.data?.previous_attributes);
    if (id && timeOf(event.created) && before.items && soldIn(before) !== soldIn(object) && !found.has(`st:${id}`) && found.size < 5_000) found.set(`st:${id}`, event.created);
  }
  return Object.fromEntries(found);
}

/** Something about which nothing is left to ask. `paid` is when money moved that may come with it, and `told` names the refunds that are heard of for the first time. */
interface Ready { paid?: Date[]; told?: Set<string>; write(db: Queryable, room: Room): Promise<unknown> }
type Ask<T> = (item: T) => Ready | null | Promise<Ready | null>;
/** What some events ask for. */
interface Job { events: string[]; ask(): Ready | null | Promise<Ready | null> }

/** What counts of a price. Whatever its owner wrote on it is not kept. */
const bare = ({ product, recurring, billing_scheme, tiers, tiers_mode, transform_quantity, unit_amount, unit_amount_decimal }: any) => ({ product, recurring, billing_scheme, tiers, tiers_mode, transform_quantity, unit_amount, unit_amount_decimal });
interface Learned { prices: Map<string, any>; products: Map<string, string | null>; /** For how long the news can be read at once. */ span: number }
/** What prices and products are, from one turn of a long read to the next. A turn that began by asking for them again might never get past them. */
const learned = new Map<string, Learned>();

class Reader {
  /** Something was written down or learned, so the next turn begins further on than this one did. */
  moved = false;
  private readonly site: Site; private readonly link: Connection; private readonly stripe: StripeClient; private readonly until: number;
  private readonly prices: Learned["prices"];
  private readonly products: Learned["products"];
  private span: number;
  private readonly again = new Set<Stage>();

  constructor(site: Site, link: Connection, stripe: StripeClient, until: number) {
    this.site = site; this.link = link; this.stripe = stripe; this.until = until;
    const known = learned.get(this.name());
    this.prices = known?.prices ?? new Map(); this.products = known?.products ?? new Map(); this.span = known?.span ?? WINDOW;
  }
  private name() { return `${this.site.id} ${this.link.connected_at.getTime()}`; }
  private over() { return performance.now() > this.until; }

  /** One turn. False when there is more to read. */
  async read(): Promise<boolean> {
    await this.open();
    await this.startOver();
    await this.tryAgain();
    // When all of it is only read once more, what is new does not wait for that.
    if (this.link.stage && this.link.counts.again && !(await this.news())) return false;
    return (await this.past()) && !(await this.startOver()) && this.news();
  }
  /** Keeps what this turn has learned for the next one, if there is one soon. */
  leave(more: boolean) {
    learned.delete(this.name());
    if (more) learned.set(this.name(), { prices: new Map([...this.prices].slice(-500)), products: new Map([...this.products].slice(-2_000)), span: this.span });
    if (learned.size > 50) learned.delete(learned.keys().next().value!);
  }

  /** Before every page. What is left out of a month that is still running would be missed, so then it waits instead. */
  private async open() {
    const no = await refusal(this.site, "payments");
    if (no) throw new Stopped(no.text);
  }

  /** Writes down what is ready together with where the read stands, so a page counts once however often it is read. It writes only as long as this key is the one that is connected. */
  private async save(stage: Stage | "news", ready: Ready[], change: Partial<Connection>, back?: Stage | "all") {
    const full = await fullDays(this.site, ready.flatMap(item => item.paid ?? []));
    // Either it is the running month after all, or a time that is over.
    if (full.size) await this.open();
    const past = full.size ? (await standing(this.site.workspace_id)).past : null;
    const stored = await storing(this.site, async db => {
      const { rowCount } = await db.query("select 1 from frondsight.stripe_connections where site_id = $1 and connected_at = $2 for update", [this.site.id, this.link.connected_at]);
      if (!rowCount) throw new Replaced();
      const left = new Map<string, number>(), next = { ...change };
      for (const { write, told } of ready) await write(db, { full: at => full.has(dayOf(at)), leave: item => {
        // An invoice or a checkout comes by once more as the payment that it names, and what is new comes by once more as news.
        if (item.payment && item.name !== "refund" && item.name !== "payment_received") return;
        if (stage === "news" ? item.name === "refund" && !told?.has(item.key) : item.at.getTime() >= this.link.heard_at.getTime() - OVERLAP) return;
        left.set(dayOf(item.at), (left.get(dayOf(item.at)) ?? 0) + 1); tally(db, item.at, { refused: 1 });
      } });
      if (back) takeBack(db, this.link, back === "all" ? undefined : back);
      if (left.size) {
        const counts = change.counts ?? this.link.counts, days = { ...counts.left?.[stage] };
        for (const [day, count] of left) days[day] = (days[day] ?? 0) + count;
        Object.assign(next, { counts: { ...counts, left: { ...counts.left, [stage]: days } }, full_at: past });
      }
      await db.query(`update frondsight.stripe_connections set ${Object.keys(next).map((name, index) => `${name} = $${index + 2}`).join(", ")} where site_id = $1`, [this.site.id, ...Object.values(next)]);
      return next;
    }, { together: true });
    Object.assign(this.link, stored);
    this.moved = true;
  }

  /** Asks for what a page leaves out, one thing after the other, and writes all of it down at once. When Stripe stops answering in the middle, what is ready is kept, and the next turn goes on after it. */
  private async store<T>(stage: Stage | "news", items: T[], ask: Ask<T>, place: (done: T[]) => Partial<Connection>) {
    const ready: Ready[] = [];
    let done = 0, trouble: unknown;
    try { for (const item of items) { const found = await ask(item); if (found) ready.push(found); done++; } } catch (error) { trouble = error; }
    if (done) await this.save(stage, ready, place(items.slice(0, done)));
    if (trouble) throw trouble;
  }

  /** The past, one list after the other. False when the time for this turn is over and there is more to read. */
  private async past(): Promise<boolean> {
    const before = this.link.stage;
    this.back = true;
    for (let stage = this.link.stage; stage; stage = this.link.stage) {
      if (!(stage === "history" ? await this.history() : await this.list(stage))) return false;
      const { changed, ...counts } = this.link.counts;
      await this.save(stage, [], { stage: STAGES[STAGES.indexOf(stage) + 1] ?? null, after_id: null, counts });
    }
    if (before) { await settleSources(this.site.id); await toldAll(this.site.id); }
    // On a hosted install the tables hold the rows of everybody, and a few more change nothing.
    if (!hosted() || (before && STAGES.reduce((sum, stage) => sum + (this.link.counts[stage] ?? 0), 0) >= 5_000)) await gatherStatistics(["events", "accounts", "subscriptions", "subscription_changes", "stripe_customers"]);
    return true;
  }

  private async list(stage: Stage): Promise<boolean> {
    if ((stage === "customers" && this.link.without.includes("customer_read")) || (stage === "disputes" && this.link.without.includes("dispute_read"))) return true;
    // A plan and a customer from long ago can have changed yesterday, so those are always read in full.
    const made = this.link.since && { "created[gte]": seconds(new Date(this.link.since.getTime() - REACH)) };
    const [path, params, prepare] = {
      customers: ["/v1/customers", {}, () => (item: any) => this.customer(item)],
      subscriptions: ["/v1/subscriptions", { status: "all", ...this.plans() }, () => (item: any) => this.plan(item, new Date())],
      checkouts: ["/v1/checkout/sessions", { status: "complete", ...made }, () => (item: any) => this.checkout(item)],
      invoices: ["/v1/invoices", { status: "paid", "expand[]": ["data.payments"], ...made }, (items: any[]) => this.invoices(items)],
      charges: ["/v1/charges", { ...made }, () => (item: any) => this.charge(item)],
      refunds: ["/v1/refunds", { "expand[]": ["data.charge"], ...made }, (items: any[]) => this.refunds(items)],
      disputes: ["/v1/disputes", { ...made }, () => (item: any) => this.dispute(item)],
      history: ["/v1/events", { "types[]": ["customer.subscription.updated"], "created[gte]": seconds(new Date(Date.now() - 30 * DAY)) }, () => () => null],
    }[stage] as [string, Params, (items: any[]) => Ask<any> | Promise<Ask<any>>];
    const pages = this.stripe.pages(path, params, this.link.after_id);
    for (;;) {
      await this.open();
      let page: IteratorResult<any[]>;
      try { page = await pages.next(); }
      catch (error) {
        if (stage === "disputes" && await this.blind(error)) return true;
        // The last thing that was read has been deleted in the meantime, so there is nothing to go on from.
        if (!(error instanceof StripeProblem) || error.reason !== "resource_missing" || !this.link.after_id || this.again.has(stage)) throw error;
        this.again.add(stage);
        const { changed, left: { [stage]: _, ...left } = {}, ...counts } = this.link.counts;
        await this.save(stage, [], { after_id: null, counts: { ...counts, ...(Object.keys(left).length ? { left } : {}), [stage]: 0 } }, stage);
        return this.list(stage);
      }
      if (page.done) {
        // From here on its news are asked for as well, also when there was none so far.
        if (stage === "disputes" && this.link.counts.disputes === undefined) await this.save(stage, [], { counts: { ...this.link.counts, disputes: 0 } });
        return true;
      }
      await this.store(stage, page.value, await prepare(page.value), done => ({
        after_id: lastId(done) ?? this.link.after_id,
        counts: { ...this.link.counts, ...(stage === "history" ? { changed: changesIn(done, this.link.counts.changed) } : { [stage]: (this.link.counts[stage] ?? 0) + done.length }) },
      }));
      if (this.over()) return false;
    }
  }

  /** Only what your own system wrote on a customer is looked at, to find the account. Names and addresses go no further than this line. */
  private customer(item: any): Ready | null {
    const id = idOf(item);
    return id ? { write: db => ownerOf(db, this.site, item, { customer: id, at: timeOf(item.created) ?? new Date(), pays: false }) } : null;
  }
  /** A key from before anybody asked for this right, or one from which it was taken, goes on without it. */
  private async blind(error: unknown): Promise<boolean> {
    if (!(error instanceof StripeProblem) || error.reason !== "dispute_read") return false;
    if (!this.link.without.includes("dispute_read")) await this.save("news", [], { without: [...this.link.without, "dispute_read"], counts: { ...this.link.counts, tried: Date.now() } });
    return true;
  }
  /** Whether the past is being read, from the newest to the oldest. */
  private back = false;
  /** Whether everything from before is here, so that the first payment of a subscription is really the first. */
  private get whole() { return !this.link.stage && !this.link.again_at && !this.link.counts.left; }
  private checkout(item: any, when = timeOf(item.created) ?? new Date()): Ready { return { paid: [when], write: (db, room) => saveCheckout(db, this.site, item, when, { room, past: this.back }) }; }
  private charge(item: any): Ready { return { paid: [timeOf(item.created) ?? new Date()], write: (db, room) => saveCharge(db, this.site, item, { room, past: this.back }) }; }
  private invoice(item: any): Ready { return { paid: invoiceMoney(item, "", timeOf(item.created) ?? new Date()).map(money => money.at), write: (db, room) => saveInvoice(db, this.site, item, { room, past: this.back, whole: this.whole }) }; }
  private refund(items: any[], told?: Set<string>): Ready { return { paid: items.map(item => timeOf(item.created) ?? new Date()), told, write: (db, room) => saveRefunds(db, this.site, items, { room, past: this.back }) }; }
  private dispute(item: any): Ready { return { paid: [timeOf(item.created) ?? new Date()], told: new Set([idOf(item) ?? ""]), write: (db, room) => saveDispute(db, this.site, item, { room, past: this.back }) }; }

  private plans(): Params { return { "expand[]": ["data.discounts.source.coupon", "data.latest_invoice", ...(this.link.without.includes("customer_read") ? [] : ["data.customer"])] }; }
  /** What a list leaves out: all items of a long subscription, tiers, a price in another currency, and what a discount takes off. */
  private async complete(object: any) {
    if (object.items?.has_more) object.items = { data: await this.stripe.all("/v1/subscription_items", { subscription: object.id }) };
    for (const item of listOf(object.items?.data)) {
      if (listOf(item.discounts).some(discount => typeof discount === "string")) item.discounts = (await maybe(this.stripe.get(at("/v1/subscription_items", String(item.id)), { "expand[]": "discounts.source.coupon" }), true))?.discounts ?? [];
      if (typeof item.price?.id === "string") item.price = await this.price(item.price.id, item.price, object.currency);
    }
    const own = object.customer?.discount;
    if (own && typeof own.source?.coupon === "string" && !listOf(object.discounts).length) object.customer.discount = (await maybe(this.stripe.get(at("/v1/customers", String(object.customer.id)), { "expand[]": "discount.source.coupon" }), true))?.discount ?? null;
  }

  private async price(id: string, known?: any, currency?: string): Promise<any> {
    const other = Boolean(known && currency && known.currency !== currency), tiered = known?.billing_scheme === "tiered", key = other ? `${id} ${currency}` : id;
    if (this.prices.has(key)) return this.prices.get(key);
    let price = known;
    if (!known || other || tiered) {
      const full = await maybe(this.stripe.get(at("/v1/prices", id), { "expand[]": [...(tiered ? ["tiers"] : []), ...(other ? ["currency_options", ...(tiered ? [`currency_options.${currency}.tiers`] : [])] : [])] }), true);
      price = full ? { ...full, ...(other ? full.currency_options?.[currency!] : {}) } : known ?? null;
      this.moved = true;
    }
    this.prices.set(key, price && bare(price));
    return this.prices.get(key);
  }

  private async product(id: string | null): Promise<string | null> {
    if (typeof id !== "string" || !id) return null;
    if (!this.products.has(id)) {
      const { plan } = cleanProps({ plan: (await maybe(this.stripe.get(at("/v1/products", id)), true))?.name }, this.site.privacy_guard).props;
      this.products.set(id, typeof plan === "string" ? plan : null); this.moved = true;
    }
    return this.products.get(id)!;
  }

  private async plan(object: any, at: Date): Promise<Ready | null> {
    const id = idOf(object), status = STATUS.get(object.status), startedAt = timeOf(object.start_date ?? object.created), customerId = idOf(object.customer), currency = currencyOf(object);
    if (!id || !status || !startedAt || !currency) return null;
    await this.complete(object);
    const worth = worthOf(object, at.getTime()), made = timeOf(object.created), ends = Math.max(0, ...listOf(object.items?.data).map(item => Number(item.current_period_end) || 0));
    const sub: Subscription = {
      id: `st:${id}`, source: "stripe", accountId: null, customerId, plan: await this.product(worth.product), status, currency, monthly: Math.min(worth.monthly, 1e11), startedAt,
      trialEndsAt: timeOf(object.trial_end), canceledAt: timeOf(object.canceled_at), endsAt: timeOf(object.cancel_at) ?? (object.cancel_at_period_end ? timeOf(ends) : null), endedAt: timeOf(object.ended_at),
      props: { ...(worth.interval ? { interval: worth.interval } : {}), ...(worth.quantity && worth.quantity > 1 ? { quantity: worth.quantity } : {}), ...(made && made.getTime() - startedAt.getTime() > MOVED ? { moved: true } : {}), ...(viaOf(object) ? { via: viaOf(object)! } : {}) }, lasting: lastingDiscounts(discountsOf(object)).flatMap(discount => idOf(discount) ?? []),
    };
    return { write: async db => {
      const owner = await ownerOf(db, this.site, object, { customer: customerId, at: startedAt, pays: true, keys: [sub.id], past: this.back });
      if (!owner) return;
      await saveSubscription(db, this.site.id, { ...sub, accountId: owner.accountId }, at);
      if (owner.accountId) await touchAccount(db, this.site.id, { id: owner.accountId, trusted: true, user: owner.user });
    } };
  }

  private async invoices(items: any[]): Promise<Ask<any>> {
    const subscriptions = items.flatMap(item => listOf(item.lines?.data).flatMap(line => idOf((line.parent?.subscription_item_details ?? line.parent?.invoice_item_details)?.subscription) ?? []));
    const lasting = new Map((await sql("select id, lasting from frondsight.subscriptions where site_id = $1 and id = any($2)", [this.site.id, [...new Set(subscriptions.map(id => `st:${id}`))]])).map(row => [row.id as string, row.lasting as string[]]));
    return async item => {
      const lines = item.lines?.has_more ? await this.stripe.all(`${at("/v1/invoices", String(item.id))}/lines`) : listOf(item.lines?.data);
      // Whether a line is for usage stands on its price. A shop that makes a new price for every sale would otherwise cost thousands of questions.
      for (const line of lines) { const id = line.pricing?.price_details?.price; if (typeof id === "string" && !this.prices.has(id) && this.prices.size < 300 && line.parent?.subscription_item_details) await this.price(id); }
      const bills = billedBy(item, lines, id => this.prices.get(id), id => lasting.get(`st:${id}`) ?? []).filter(bill => lasting.has(`st:${bill.subscription}`)), plans: (string | null)[] = [];
      for (const bill of bills) plans.push(await this.product(bill.product));
      const invoice = this.invoice(item);
      return { ...invoice, write: async (db, room) => {
        await invoice.write(db, room);
        for (const [index, bill] of bills.entries()) {
          const { rows } = await db.query(
            `insert into frondsight.subscription_changes as c (site_id, subscription_id, at, monthly, plan, how) select $1, $2, $3, $4, $5, 'bill' where exists (select 1 from frondsight.subscriptions where site_id = $1 and id = $2)
             on conflict (site_id, subscription_id, at) do update set monthly = coalesce(excluded.monthly, c.monthly), was_monthly = case when excluded.monthly is null then c.was_monthly end, was_currency = case when excluded.monthly is null then c.was_currency end, plan = excluded.plan, how = 'bill' where c.how in ('start', 'bill')
             returning ${grown("subscription_changes", "c", "before.subscription_id = c.subscription_id and before.at = c.at")}`, [this.site.id, `st:${bill.subscription}`, bill.at, bill.monthly === null ? null : Math.min(bill.monthly, 1e11), plans[index]]);
          tallyRoom(db, rows.reduce((sum, row) => sum + row.grown, 0));
        }
        if (this.site.convert) await countSubscriptions(db, this.site.id, bills.map(bill => `st:${bill.subscription}`));
      } };
    };
  }

  private async refunds(items: any[]): Promise<Ask<any>> {
    const paymentOf = (item: any) => idOf(item.payment_intent) ?? idOf(item.charge) ?? "";
    // Where a webhook has counted refunds of a payment before, all of them are needed to replace what it wrote.
    // One look for each payment: Postgres knows nothing about how rare one is, and with "any" it reads the whole table.
    const heard = new Set((await sql(`select p.payment from unnest($2::text[]) p(payment) cross join lateral (select 1 from frondsight.events e
      where e.site_id = $1 and e.source = 'stripe' and e.name = 'refund' and e.props ->> 'payment' = p.payment and e.dedupe_key like 'st:evt\\_%' limit 1) known`, [this.site.id, [...new Set(items.map(paymentOf))]])).map(row => row.payment as string));
    return async item => {
      const charge = idOf(item.charge), all = charge && heard.has(paymentOf(item)) ? await this.stripe.all("/v1/refunds", { charge, "expand[]": ["data.charge"] }) : [];
      heard.delete(paymentOf(item));
      return this.refund(all.length ? all : [item]);
    };
  }

  /** Old bills say what each subscription was worth and when. Together with what it is worth now, that makes its whole story. And only now, with all payments here, can somebody say which of them were new. */
  private async history(): Promise<boolean> {
    // First when each plan was last changed, as far back as Stripe remembers.
    if (!/^(?:st|cu):/.test(this.link.after_id ?? "")) {
      if (!(await this.list("history"))) return false;
      await this.save("history", [], { after_id: "st:" });
    }
    if (this.link.after_id!.startsWith("st:")) { if (!(await this.worths())) return false; await this.save("history", [], { after_id: "cu:" }); }
    for (;;) {
      const customers = (await sql("select distinct props ->> 'customer' as id from frondsight.events where site_id = $1 and source = 'stripe' and name = 'invoice_paid' and props ->> 'customer' > $2 order by 1 limit 200", [this.site.id, this.link.after_id!.slice(3)])).map(row => row.id as string);
      if (!customers.length) return true;
      await this.open();
      await this.save("history", [{ write: async db => follow(db, this.site.id, await judge(db, this.site.id, customers, !this.link.counts.left)) }], { after_id: `cu:${customers.at(-1)}` });
      if (this.over()) return false;
    }
  }
  private async worths(): Promise<boolean> {
    for (const now = new Date(); ;) {
      const ids = (await sql("select distinct subscription_id as id from frondsight.subscription_changes where site_id = $1 and how = 'bill' and subscription_id > $2 order by 1 limit 200", [this.site.id, this.link.after_id])).map(row => row.id as string);
      if (!ids.length) return true;
      await this.open();
      await this.store("history", ids, id => ({ write: async db => {
        const sub = await subscriptionById(db, this.site.id, id), facts = await factsOf(db, this.site.id, id);
        if (!sub) return;
        // Nobody said when it stopped being paid. It was after the last period that was.
        const paid = facts.findLast(fact => fact.how === "bill" && fact.monthly);
        if (sub.status === "paused" && paid) sub.pausedAt = new Date(Math.min(now.getTime(), paid.at.getTime() + monthsIn(sub.props?.interval) * 30.4375 * DAY));
        await saveFacts(db, this.site.id, sub, facts, settled(facts, sub, now, timeOf(this.link.counts.changed?.[id]) ?? undefined), now);
        if (this.site.convert) await countSubscriptions(db, this.site.id, [id], now);
      } }), done => ({ after_id: done.at(-1), counts: { ...this.link.counts, history: (this.link.counts.history ?? 0) + done.length } }));
      if (this.over()) return false;
    }
  }

  /** What happened since the last time, a few hours of it at once. On a hosted install it is false when the time for this turn is over and there is more to hear. */
  private async news(): Promise<boolean> {
    this.back = false;
    const types = [...TYPES, ...(this.link.counts.disputes === undefined || this.link.without.includes("dispute_read") ? [] : DISPUTES)];
    for (;;) {
      await this.open();
      // All that happened before `from` is written down. Of what came after it, only what `heard` names is.
      const from = this.link.heard_at.getTime() - OVERLAP, to = from + this.span, asked = Date.now(), heard = new Set(this.link.heard), events: any[] = [], fresh = () => events.filter(event => !heard.has(event.id));
      // So far nothing turns up late any more. A stretch ends before that and is never asked for again, or it goes up to now.
      const safe = () => this.stripe.now() - OVERLAP - from, open = this.span > safe();
      let cut = false;
      for await (const page of this.stripe.pages("/v1/events", { "types[]": types, "created[gte]": seconds(new Date(from)), ...(open ? {} : { "created[lt]": seconds(new Date(to)) }) })) {
        events.push(...page);
        if ((cut = (open ? hosted() || safe() > MINUTE : this.span > MINUTE) && fresh().length > MANY)) break;
      }
      // What time it is for Stripe is only known once it has answered. By a clock that runs ahead, everything until then would be skipped.
      const now = asked + this.stripe.now() - Date.now(), last = open || to >= now;
      if (cut) {
        // So many in the last minutes alone are heard the next time.
        if (safe() < MINUTE) return true;
        // The newest come first, and what is older has to be written down before them, so a shorter stretch is read instead: half the time from which these are.
        this.span = Math.min(safe(), Math.max(MINUTE, ((last ? now : to) - (timeOf(events.at(-1)?.created)?.getTime() ?? from)) / 2));
        continue;
      }
      if (!last && this.span - MINUTE > safe()) continue;
      const jobs = this.jobs(fresh().reverse());
      for (let from = 0; from < jobs.length; from += HANDFUL) {
        if (from) { if (hosted() && this.over()) return false; await this.open(); }
        await this.store("news", jobs.slice(from, from + HANDFUL), job => job.ask(), done => ({ heard: [...this.link.heard, ...done.flatMap(job => job.events)] }));
      }
      const end = last ? Math.max(now, this.link.heard_at.getTime()) : to + OVERLAP, here = new Set(events.map(event => event.id));
      // A turn that was cut can have heard something from beyond a stretch that is shorter now, and nothing is told twice.
      await this.save("news", [], { heard_at: new Date(end), heard: last ? events.filter(event => event.created * 1000 >= end - OVERLAP - MINUTE).flatMap(event => idOf(event) ?? []) : this.link.heard.filter(id => !here.has(id)) });
      if (last) return true;
      if (hosted() && this.over()) return false;
      this.span = Math.min(WINDOW, this.span * 2);
    }
  }

  /** What these events ask for, the oldest first. Who somebody is comes before what they paid, and each thing once, however many events speak of it. */
  private jobs(events: any[]): Job[] {
    const customers: Job[] = [], checkouts: Job[] = [], charges: Job[] = [], disputes = new Map<string, string[]>(), plans = new Map<string, { events: string[]; at: Date; sure: boolean }>(), invoices = new Map<string, string[]>(), refunded = new Map<string, { events: string[]; told: Set<string> }>();
    for (const event of events) {
      const { type, created, data } = event, object = data?.object, id = idOf(object), before = partsOf(data?.previous_attributes), when = timeOf(created) ?? new Date(), own = [idOf(event)].filter(id => id !== null);
      if (!id || typeof type !== "string") continue;
      if (type.startsWith("customer.subscription.")) {
        // At every renewal Stripe says that a subscription changed, but only its dates did.
        const sold = Boolean(before.items) && soldIn(before) !== soldIn(object), told = sold || type !== "customer.subscription.updated" || Object.keys(before).some(key => !["items", "latest_invoice", "current_period_start", "current_period_end", "next_pending_invoice_item_invoice", "default_payment_method"].includes(key));
        const known = plans.get(id), sure = sold || "status" in before || type !== "customer.subscription.updated";
        if (told && (sure || !known?.sure)) plans.set(id, { events: [...(known?.events ?? []), ...own], at: when, sure });
      } else if (type.startsWith("customer.")) customers.push({ events: own, ask: async () => {
        const customer = this.customer(object), changed: Ready[] = [];
        // A discount on the customer changes what all of their plans are worth. One that is spoken of later on is read then.
        if ("discount" in before) for (const plan of await this.stripe.all("/v1/subscriptions", { customer: id, ...this.plans() })) { const later = plans.get(idOf(plan) ?? ""), ready = later && later.at >= when ? null : await this.plan(plan, when); if (ready) changed.push(ready); }
        return { write: async (db, room) => { for (const ready of [customer, ...changed]) await ready?.write(db, room); } };
      } });
      else if (type.startsWith("checkout.")) checkouts.push({ events: own, ask: () => this.checkout(object, when) });
      else if (type === "invoice.paid") invoices.set(id, [...(invoices.get(id) ?? []), ...own]);
      else if (type === "charge.succeeded" || type === "charge.captured") charges.push({ events: own, ask: () => this.charge(object) });
      else if (type.startsWith("charge.dispute.")) disputes.set(id, [...(disputes.get(id) ?? []), ...own]);
      else {
        const charge = type === "charge.refunded" ? id : idOf(object.charge), known = charge ? refunded.get(charge) : undefined;
        if (charge) refunded.set(charge, { events: [...(known?.events ?? []), ...own], told: new Set([...(known?.told ?? []), ...(type === "refund.created" ? [id] : [])]) });
      }
    }
    const single: Params = { "expand[]": ["discounts.source.coupon", "latest_invoice", ...(this.link.without.includes("customer_read") ? [] : ["customer.discount.source.coupon"])] };
    return [
      ...customers,
      ...[...plans].map(([id, { events, at: when }]): Job => ({ events, ask: async () => { const object = await maybe(this.stripe.get(at("/v1/subscriptions", id), single)); return object && this.plan(object, when); } })),
      ...checkouts,
      ...[...invoices].map(([id, events]): Job => ({ events, ask: async () => { const invoice = await maybe(this.stripe.get(at("/v1/invoices", id), { "expand[]": ["payments"] })); return invoice && this.invoice(invoice); } })),
      ...charges,
      ...[...refunded].map(([charge, { events, told }]): Job => ({ events, ask: async () => { const list = await this.stripe.all("/v1/refunds", { charge, "expand[]": ["data.charge"] }); return list.length ? this.refund(list, told) : null; } })),
      ...[...disputes].map(([id, events]): Job => ({ events, ask: async () => { const dispute = await maybe(this.stripe.get(at("/v1/disputes", id))).catch(async error => { if (await this.blind(error)) return null; throw error; }); return dispute && this.dispute(dispute); } })),
    ];
  }

  /** Once a day it is tried whether the key may read by now what it could not read before. Then that is read, and everything that comes after it. */
  private async tryAgain(): Promise<void> {
    const { stage, without, counts: { tried = 0, ...counts } } = this.link, still: string[] = [];
    if (stage || !without.length || Date.now() - tried < DAY) return;
    for (const { id, path } of RIGHTS) if (without.includes(id)) await this.stripe.get(path, { limit: "1" }).catch(error => { if (!(error instanceof StripeProblem) || error.status !== 403) throw error; still.push(id); });
    await this.save("news", [], still.length === without.length ? { counts: { ...counts, tried: Date.now() } }
      : { stage: without.includes("customer_read") && !still.includes("customer_read") ? STAGES[0] : "disputes", after_id: null, since: null, without: still, counts: { ...counts, ...(still.length ? { tried: Date.now() } : {}), again: Date.now() } });
  }

  /** Reads all of it once more: after a break so long that Stripe has forgotten what happened, once there is more room than there was when payments were left out, or because it is time for that. */
  private async startOver(): Promise<boolean> {
    const { stage, heard_at, full_at, counts, again_at } = this.link, forgotten = !stage && Date.now() - heard_at.getTime() > FORGOTTEN, past = full_at === null ? null : (await standing(this.site.workspace_id)).past, asked = !stage && !!again_at && again_at.getTime() <= Date.now();
    if (!forgotten && !asked && (full_at === null || (past !== null && past <= full_at))) return false;
    if (forgotten) await this.stripe.get("/v1/events", { limit: "1" });
    // What was left out can be of any age. After a break the news come from here on, and otherwise they go on where they were.
    await this.save(STAGES[0], [], { stage: STAGES[0], after_id: null, since: counts.left || asked ? null : forgotten ? heard_at : null, counts: forgotten ? {} : { again: Date.now(), ...(counts.disputes === undefined ? {} : { disputes: 0 }) }, full_at: null, ...(asked ? { again_at: null } : {}), ...(forgotten ? { heard: [], heard_at: new Date(this.stripe.now()) } : {}) }, "all");
    return true;
  }
}

export interface Round { /** Someone else is reading, or nothing is connected. */ skipped?: boolean; /** There is more to read. */ more?: boolean; error?: string; /** Nothing failed: the workspace takes nothing in for now, and `error` says why. */ stopped?: boolean }
export interface TurnOptions { /** Ends a long first read early, and the next turn goes on from there. A hosted install never goes on for longer than half a minute. */ forMs?: number; client?: (key: string, until: number) => StripeClient }

/** One turn of reading. */
export async function readStripe(siteId: string, options: TurnOptions = {}): Promise<Round> {
  return (await withLease(`stripe:${siteId}`, () => turn(siteId, options))) ?? { skipped: true };
}

async function turn(siteId: string, { forMs = Infinity, client = (key, until) => stripeClient(key, undefined, until) }: TurnOptions): Promise<Round> {
  const began = performance.now(), site = await siteById(siteId, true), link = site && await one<Connection>("update frondsight.stripe_connections set asked_at = now() where site_id = $1 returning *", [siteId]);
  if (!site || !link) return { skipped: true };
  // As long as there is more to hear, nobody can say that the payments are known up to now.
  const say = (error: string | null, counts: string, more = false) => sql(`update frondsight.stripe_connections set error = $3, counts = ${counts}${error ? "" : more ? ", ok_at = case when stage is null then ok_at else now() end" : ", ok_at = now()"} where site_id = $1 and connected_at = $2`, [siteId, link.connected_at, error]);
  let reader: Reader | undefined;
  const finish = async (more: boolean): Promise<Round> => {
    reader?.leave(more);
    await say(null, `(counts - '{failed,more,told}'::text[])${more ? ` || case when stage is null then '{"more": true}'::jsonb else '{}' end` : ""}`, more);
    return { more };
  };
  try {
    const key = decrypt(link.key_enc);
    if (!key) throw new StripeProblem(hosted() ? "The stored key cannot be read any more. Paste it again." : "The key cannot be read any more, because APP_SECRET is another one now. Paste it again.", 0, "unreadable");
    reader = new Reader(site, link, client(key, hosted() ? began + END : Infinity), began + Math.min(forMs, hosted() ? TURN : Infinity));
    return await finish(!(await reader.read()));
  } catch (error) {
    if (error instanceof Replaced) return { skipped: true };
    if (error instanceof Stopped) { reader?.leave(true); await say(error.message, "counts - 'failed'"); return { error: error.message, stopped: true }; }
    const known = error instanceof StripeProblem;
    if (known && error.late && reader?.moved) return finish(true);
    reader?.leave(true);
    const help = supportEmail(), message = known ? error.message : hosted() ? `Something went wrong here while reading from Stripe, and not with your key.${help ? ` If it stays like this, write to ${help}.` : ""}` : "Something went wrong here while reading from Stripe. The log of the server says more.";
    if (!known) console.error(`[frondsight] ${siteId}: reading from Stripe failed:`, hosted() ? hide(error instanceof Error ? error.stack ?? error.message : String(error)) : error);
    const failed = reader?.moved ? 1 : (link.counts.failed ?? 0) + 1, { told: before } = link.counts;
    await say(message, `counts || '{"failed": ${failed}}'`);
    // Once can be a slip over there. From the second time on somebody has to hear that nothing comes in, because nobody looks at the settings every day.
    if (known && error.lasting && failed > 1) {
      const { told } = await tellOnce(site, before, { key: `broken ${link.connected_at.getTime()}`, subject: "Stripe can no longer be read", text: error.status === 401 ? "Stripe does not take this key any more. Nothing new comes in until you paste another one." : `Payments and subscriptions from Stripe no longer come in. ${message}`, go: "settings?tab=payments&open=stripe", label: "Open the settings" });
      if (told !== before) await sql("update frondsight.stripe_connections set counts = counts || jsonb_build_object('told', $3::text) where site_id = $1 and connected_at = $2", [siteId, link.connected_at, told]);
    }
    return { error: message };
  }
}

/** Reads at once after a key was connected. A read that still runs with the former key stops by itself, and this one takes over. On a hosted install the scheduler does that. */
export async function readStripeSoon(siteId: string): Promise<void> {
  if (hosted()) return;
  for (let i = 0; i < 90; i++) {
    if (!(await one("select 1 from frondsight.stripe_connections where site_id = $1", [siteId])) || !(await readStripe(siteId)).skipped) return;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

/** For the button. On a hosted install, where no page reads anything itself, the turn of this site comes as soon as there is a place. What the key could not read before is tried again as well. */
export async function askStripeSoon(siteId: string): Promise<void> {
  const site = await siteById(siteId, true), no = site && await refusal(site, "payments");
  if (no) throw new Error(no.text);
  await sql("update frondsight.stripe_connections set asked_at = null, counts = counts - 'tried' where site_id = $1", [siteId]);
}

/** How often every provider of payments is asked what is new. The second name is from when there was only Stripe. */
export const stripeMinutes = () => numberEnv("PAYMENTS_EVERY_MINUTES", numberEnv("STRIPE_EVERY_MINUTES", 30, 1, 1440), 1, 1440);
/** Whether it is this site's turn: after half an hour, or at once while the past is still being read. */
export async function stripeDue(siteId: string): Promise<boolean> {
  return !!(await one("select 1 from frondsight.stripe_connections where site_id = $1 and (stage is not null or asked_at is null or asked_at < now() - $2::int * interval '1 minute' + interval '1 minute')", [siteId, stripeMinutes()]));
}
