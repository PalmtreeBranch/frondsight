/**
 * Writes down what a provider told, the way payments of Stripe are written down: an event for each payment and each refund, a
 * row with its history for each subscription, and an account for whoever pays. So no report can tell where a payment came from.
 *
 *   "invoice_paid"    money for a subscription         props: customer, payment, reason, subscription, plan
 *   "checkout_paid"   something that was bought once   props: customer, payment, product, and a reason where the provider has one
 *   "refund"          money that went back, below 0    props: those of its payment, and `dispute` when a bank took it back
 *
 * What a message says and what a reading finds both end up here, in any order, as often as they like and at the same moment,
 * and it stays one payment. A reading (`sure`) knows better: it puts right what is there. A message adds what is missing.
 *
 * Which payment of a subscription is the first one is decided here and nowhere else, because the providers have three ways to
 * say it and all of them call the first money after a trial a renewal. See `judge`.
 */
import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { dropEvents, insertEvent } from "../ingest/event.ts";
import { touchAccount } from "../ingest/identity.ts";
import type { Props } from "../ingest/privacy.ts";
import { countSubscriptions } from "../money/counted.ts";
import { dayOf } from "../money/rates.ts";
import { dropSubscriptions, factsOf, firstPaid, namePast, nowPaid, saveFacts, saveSubscription, settled, subscriptionById, type Subscription } from "../ingest/subscriptions.ts";
import { monthsIn } from "../stripe/amounts.ts";
import { grown, storing, tallyRoom } from "../usage/meter.ts";
import { goneAmong } from "../ingest/erase.ts";
import { askAgain, chargedFor, claimed, holdStripe, numbersIn, type Charged, type Row } from "./charge.ts";
import { freshCheckout } from "./checkouts.ts";
import { customerOf, keyOf, nameFor, round, whoIs } from "./common.ts";
import { DATABASE, dropAlone, dropBuyers, leaveOut, oneBuyer, Owners, standsIn, tieCustomer, type InTable, type Owner, type Paid } from "./owner.ts";
import { inTurn, nameInTable } from "./theirs.ts";
import type { Dispute, Link, Other, Page, Payment, PaymentProvider, Product, Reason, Refund, Subscribed, Told, Whose } from "./types.ts";
import type { Via } from "./without.ts";

const DAY = 86_400_000, MONTH = 30.4375 * DAY, /** More than any subscription is worth, and less than its column can hold. */ MOST = 1e11;

/** Which products count here, for an account that sells for several sites. */
export interface Only {
  /** Their ids, or their names where a provider has no ids for them. */
  products: readonly string[];
  /** Whether a payment counts of which nobody knows what it was for. */
  nameless: boolean;
}
/** Which days have no room for more on a hosted install, and what happens to the money of such a day. What is stored is put right all the same. */
export interface Room { full(at: Date): boolean; leave(item: { key: string; at: Date }): void }
export interface Keeping {
  /** It was read with the key. */
  sure?: boolean;
  /** Everything that came before is here or will be, because somebody reads with a key. Otherwise the first payment that is heard of can be any of them. As `sure`, when nothing is said. */
  whole?: boolean;
  /** The first round is not finished. What subscriptions were worth is put together after it, by `settlePage`. */
  past?: boolean;
  /** Everything is read once more, because some of it is counted in another way than before. So nothing is left as it is only because the provider says the same. */
  again?: boolean;
  /** When the question was asked that `told` answers. What came in after it is not missing there. */
  asked?: Date;
  /** The first moment that counts. */
  since?: Date | null;
  only?: Only | null;
  /** Payments with test cards count too, for a connection to a sandbox. */
  tests?: boolean;
  room?: Room;
  now?: Date;
}
/** What was new here, and what was left out and why. */
export interface Kept {
  payments: number; refunds: number; subscriptions: number;
  /** Of the new payments: those that name a visit, and those that only have the mark of DataFast. */
  visits: number; marks: number;
  /** Paid with a test card, taken by the shop's own Stripe that is connected here as well, from before `since`, for a product that does not count, erased or ignored, in a full month. */
  tests: number; through: number; early: number; others: number; gone: number; left: number;
  /** The payments, by their ids at the provider, that are not here although money went back from them. */
  lone: string[];
  /** What was sold, to choose from. A payment without a name is counted. */
  products: Product[]; nameless: number;
}

/** A payment or a refund, as it is stored and as it will be. */
interface Line { key: string; name: string; at: Date; account: string | null; user: string | null; amount: number; currency: string; props: Props; received: Date | null; /** How it stands in the table, or null for one that is new. */ was: string | null; /** The day by which it stands there. */ day?: string }
// An amount that was turned into the currency of the site is compared as the provider told it.
const LINE = "e.dedupe_key as key, e.name, e.ts as at, e.account_id as account, e.user_id as \"user\", coalesce(e.was, e.revenue) as amount, coalesce(e.was_currency, e.currency) as currency, e.props, e.received_at as received";
const look = ({ name, at, account, amount, currency, props }: Line) => JSON.stringify([name, at.getTime(), account, amount, currency, Object.entries(props).sort(([a], [b]) => (a < b ? -1 : 1))]);
const byTime = (a: Line, b: Line) => a.at.getTime() - b.at.getTime() || (a.key < b.key ? -1 : 1);
const total = (lines: Line[]) => round(lines.reduce((sum, line) => sum + line.amount, 0));
/** What a refund takes over from its payment. */
const SHARED = ["customer", "reason", "subscription", "plan", "product"] as const;

interface Stored { id: string; account_id: string | null; customer_id: string | null; plan: string | null; status: Subscription["status"]; currency: string; monthly: number; started_at: Date; trial_ends_at: Date | null; canceled_at: Date | null; ends_at: Date | null; ended_at: Date | null; props: Props; lasting: string[]; told_at: Date | null; /** The last thing that is known of its worth. */ last: Date | null }
const STORED = `s.id, s.account_id, s.customer_id, s.plan, s.status, coalesce(s.was_currency, s.currency) as currency, coalesce(s.was_monthly, s.monthly) as monthly, s.started_at, s.trial_ends_at, s.canceled_at, s.ends_at, s.ended_at, s.props, s.lasting, s.told_at,
  (select max(c.at) from frondsight.subscription_changes c where c.site_id = s.site_id and c.subscription_id = s.id and c.how <> 'planned') as last`;

const later = (a: Date, b: Date | null | undefined) => (b && b > a ? b : a), unique = <T>(list: T[]) => [...new Set(list)];
const same = (a: Date | null | undefined, b: Date | null | undefined) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const partsOf = (line: Line) => (typeof line.props.subscription === "string" ? line.props.subscription.split(" ") : []);

class Keeper {
  private readonly db: Queryable; private readonly site: Site; private readonly provider: Other; private readonly told: Told; private readonly options: Keeping;
  private readonly sure: boolean; private readonly whole: boolean; private readonly since: Date | null; private readonly now: Date;
  private readonly lines = new Map<string, Line>(); private readonly dropped = new Set<string>(); private readonly asked = new Set<string>();
  private readonly subs = new Map<string, Stored>();
  /** WooCommerce: the subscriptions that began with an order, by its number. The order itself does not name them. */
  private readonly starts = new Map<string, Set<string>>();
  /** What the provider itself says about the payments of this page. */
  private readonly said = new Map<string, Payment>();
  private readonly accounts = new Set<string>();
  /** Payments that were left out just now. */
  private readonly out = new Set<string>();
  /** Those of them that were for something that does not count here, and who had paid them, by their numbers and their accounts. */
  private readonly others = { payments: new Set<string>(), customers: new Set<string>(), accounts: new Set<string>() };
  /** Subscriptions that are new or not as they were. */
  private readonly changed = new Set<string>();
  /** What Stripe told of the payments that went through an account of the shop itself, by their keys here. */
  private charged = new Map<string, Charged>();
  /** Subscriptions that stand here as a table of the shop's own told of them, by their key here. */
  private readonly inTables = new Map<string, InTable>();
  /** Something made way that should not have, so Stripe is read once more. */
  private missing = false;
  private owners!: Owners;
  private readonly whose = new Map<object, Paid>(); private readonly found = new Map<object, Owner | null>();
  readonly kept: Kept = { payments: 0, refunds: 0, subscriptions: 0, visits: 0, marks: 0, tests: 0, through: 0, early: 0, others: 0, gone: 0, left: 0, lone: [], products: [], nameless: 0 };

  constructor(db: Queryable, site: Site, provider: Other, told: Told, options: Keeping) {
    this.db = db; this.site = site; this.provider = provider; this.told = told; this.options = options;
    this.sure = options.sure ?? false; this.whole = options.whole ?? this.sure; this.since = options.since ?? null; this.now = options.now ?? new Date();
  }
  private key(id: string) { return keyOf(this.provider, id); }
  /** A guest of a shop has no number. The order stands for them, as the plugin for WordPress says it too. */
  private customer(who: Whose, order?: string): string | null { return who.customer ? customerOf(this.provider, who.customer) : this.provider === "woocommerce" && order ? customerOf(this.provider, `order_${order}`) : null; }
  private nameOf(products: Product[]): string | null { return nameFor(products[0]?.name, this.site.privacy_guard); }
  /** What stands for a product in `Only`: its id, or its name where there is none. */
  private markOf(product: Product | undefined): string | null { return product ? product.id ?? this.nameOf([product]) : null; }

  async run(): Promise<Kept> {
    // Stripe can be telling of the same money at this moment.
    if (this.told.payments.some(({ stripe, through }) => stripe || through === "stripe")) await holdStripe(this.db, this.site.id);
    // One after the other. Otherwise a message and a reading would not see what the other is just writing down, and both would count it.
    await inTurn(this.db, this.site.id, this.provider);
    const { told, kept } = this, tests = this.options.tests ?? false, real = <T extends { test: boolean }>(list: T[]) => list.filter(item => tests || !item.test);
    const news = real(told.payments), subscriptions = real(told.subscriptions).sort((a, b) => a.at.getTime() - b.at.getTime()), refunds = real(told.refunds).sort((a, b) => a.at.getTime() - b.at.getTime()), disputes = real(told.disputes);
    kept.tests = told.payments.length - news.length;
    await this.loadSubscriptions(news, subscriptions);
    const payments = await this.choose(news, subscriptions), mine = subscriptions.filter(item => this.counts(item.products, null)), keys = unique([...payments, ...refunds.map(refund => ({ id: refund.payment })), ...disputes.map(dispute => ({ id: dispute.payment }))].map(({ id }) => this.key(id)));
    disputes.push(...await this.loadCharges(payments));
    await this.findOwners(payments, news.filter(payment => payment.through === "stripe" && this.out.has(this.key(payment.id))), mine, keys);
    await this.leaveSubscriptions(subscriptions.filter(item => !mine.includes(item)));
    await this.keepSubscriptions(mine);

    await this.byKey([...keys, ...this.out, ...refunds.map(refund => this.key(refund.id)), ...disputes.map(dispute => this.disputed(dispute)), ...[...this.starts.keys()].map(order => this.key(order))]);
    // A refund can have been here before its payment.
    await this.by("payment", [...keys, ...this.out]);
    for (const key of this.out) if (this.sure) {
      const line = this.lines.get(key);
      // A person chose that this product of the shop does not count. The money is one of the payments at Stripe again, and those are read there.
      if (line?.props.charge && this.provider !== "dodo") this.missing = true;
      // A refund can have come in before its payment was looked at.
      for (const { key: gone, account, props } of [...(line ? [line] : []), ...this.backOf(key)]) { this.drop(gone); if (this.others.payments.has(key)) this.wasOf(props.customer, account); }
    }
    for (const payment of payments) await this.pay(payment);
    for (const refund of refunds) this.giveBack(refund);
    for (const dispute of disputes) this.takeBack(dispute);
    await this.judgeAll(mine);
    await this.followUp();
    await this.write();
    await this.bills();
    if (this.sure) await dropBuyers(this.db, this.site.id, this.provider, [...this.others.customers], [...this.others.accounts]);
    return kept;
  }

  // ---- What is there already ----

  /** What was dropped in this turn is still in the table until all is written, and nothing goes by it any more. */
  private take(rows: any[]) { for (const row of rows) if (!this.lines.has(row.key) && !this.dropped.has(row.key)) { const line: Line = { ...row, was: null, day: dayOf(row.at) }; line.was = look(line); this.lines.set(line.key, line); } }
  private async byKey(keys: string[]) {
    if (keys.length) this.take((await this.db.query(`select ${LINE} from frondsight.events e where e.site_id = $1 and e.dedupe_key = any($2) and e.revenue is not null`, [this.site.id, unique(keys)])).rows);
  }
  /** Looked up one after the other, each through the index for payments, which `offset 0` holds Postgres to. With all of them in one condition it reads the whole table. The names stand in our code. */
  private async by(prop: "payment" | "customer", values: string[], more = "") {
    const news = unique(values).filter(value => !this.asked.has(`${prop} ${value}`));
    for (const value of news) this.asked.add(`${prop} ${value}`);
    if (news.length) this.take((await this.db.query(`select f.* from unnest($2::text[]) as n (value) cross join lateral (select ${LINE} from frondsight.events e where e.site_id = $1 and e.props ->> '${prop}' = n.value and e.source = '${this.provider}' and e.revenue is not null ${more} offset 0) f`, [this.site.id, news])).rows);
  }
  private async loadSubscriptions(payments: Payment[], subscriptions: Subscribed[]) {
    const load = async (where: string, values: string[]) => { if (values.length) for (const row of (await this.db.query(`select ${STORED} from frondsight.subscriptions s where s.site_id = $1 and s.source = $3 and ${where} for update`, [this.site.id, unique(values), this.provider])).rows) this.subs.set(row.id, row); };
    const keys = unique([...subscriptions.map(({ id }) => id), ...payments.flatMap(({ subscription, others = [] }) => [subscription ?? [], others].flat()), ...this.told.bills.map(({ subscription }) => subscription)].map(id => this.key(id)));
    await load("s.id = any($2)", keys);
    // A table can have told of it before. What stands there leaves with `saveSubscription`, and only whose it is stays.
    const tables = new Map(keys.map(key => [nameInTable(key), key]));
    if (keys.length) for (const { id, ...told } of (await this.db.query(`select id, account_id as account, ${DATABASE} as database from frondsight.subscriptions where site_id = $1 and id = any($2) and source = 'sync'`, [this.site.id, [...tables.keys()]])).rows) this.inTables.set(tables.get(id)!, told);
    if (this.provider !== "woocommerce") return;
    await load("s.props ->> 'began' = any($2)", payments.map(({ id }) => id));
    for (const [order, id] of [...[...this.subs.values()].map(sub => [sub.props.began, sub.id]), ...subscriptions.map(sub => [sub.began, this.key(sub.id)])]) if (typeof order === "string" && id) this.starts.set(order, (this.starts.get(order) ?? new Set()).add(id as string));
  }

  // ---- What counts ----

  /** Whether something is one of the products that count here. A payment that names none follows its subscription. */
  private counts(products: Product[], subscription: string | null): boolean {
    const { only } = this.options, sold = products.flatMap(product => this.markOf(product) ?? []);
    if (!only) return true;
    if (sold.length) return sold.some(mark => only.products.includes(mark));
    return subscription ? only.products.includes(subscription) : only.nameless;
  }
  private async choose(payments: Payment[], subscriptions: Subscribed[]): Promise<Payment[]> {
    const { kept } = this, plans = new Map(subscriptions.map(({ id, products }) => [this.key(id), this.markOf(products[0])])), products = new Map<string, Product>();
    const plan = (subscription: string | null) => { const id = subscription && this.key(subscription); return id ? plans.get(id) ?? (this.subs.get(id)?.props.product as string | undefined) ?? null : null; };
    for (const product of [...payments, ...subscriptions].flatMap(item => item.products)) { const mark = this.markOf(product); if (mark) products.set(mark, { id: product.id, name: this.nameOf([product]) ?? products.get(mark)?.name ?? null }); }
    kept.products = [...products.values()];
    kept.nameless = payments.filter(payment => !payment.products.some(product => this.markOf(product)) && !plan(payment.subscription)).length;
    const stripe = payments.some(({ through }) => through === "stripe") && !!(await this.db.query("select 1 from frondsight.stripe_connections where site_id = $1", [this.site.id])).rowCount;
    // Messages alone do not bring everything that is at Stripe. So it counts here then, and whatever Stripe tells of it makes way.
    if (!stripe) for (const payment of payments) if (payment.through === "stripe") payment.stripe ??= { ids: [] };
    return payments.filter(payment => {
      const why = payment.through === "stripe" && stripe ? "through" : this.since && payment.at < this.since ? "early" : !this.counts(payment.products, plan(payment.subscription)) ? "others" : null;
      if (why) { kept[why]++; if (why !== "early") this.out.add(this.key(payment.id)); if (why === "others") this.others.payments.add(this.key(payment.id)); }
      return !why;
    });
  }

  /** Finds what Stripe told of these payments. What a bank took back is only told there, so that is given back to be taken off here. */
  private async loadCharges(payments: Payment[]): Promise<Dispute[]> {
    const mine = payments.filter(({ stripe }) => stripe).sort((a, b) => a.at.getTime() - b.at.getTime());
    if (!mine.length) return [];
    await this.byKey(mine.map(({ id }) => this.key(id)));
    const others = await claimed(this.db, this.site.id, unique(mine.flatMap(({ stripe }) => stripe!.ids))), gone = await goneAmong(this.db, this.site.id, { payment: mine.map(({ id }) => this.key(id)) });
    this.charged = await chargedFor(this.db, this.site.id, mine.map(({ id, at, amount, currency, stripe }) => {
      const key = this.key(id), { charge, guess } = this.lines.get(key)?.props ?? {}, told = numbersIn(...stripe!.ids.filter(number => (others.get(number) ?? key) === key)), wrong = !!guess && !!told[0]?.startsWith("pi_") && told[0] !== charge;
      for (const number of told) others.set(number, key);
      // It was taken for the money of another sale, and now the shop says which one it is. That other one is only at Stripe any more.
      if (wrong) this.missing = true;
      // One that was erased or ignored takes nothing with it but its own money.
      return { key, ids: numbersIn(...told, wrong ? null : charge), at, held: stripe!.held, amount: round(amount), currency, sure: gone("payment", key) };
    }));
    for (const { id, stripe } of mine) { const charged = this.charged.get(this.key(id))!, before = this.lines.get(this.key(id))?.props; if (before?.guess && before.charge === charged.id && !stripe!.ids.includes(charged.id)) charged.guess = true; }
    return mine.flatMap(({ id }) => this.charged.get(this.key(id))!.rows.flatMap((row): Dispute[] => (row.props.dispute ? [{ id: row.key.slice(3), at: row.at, amount: -row.amount, currency: row.currency, payment: id, customer: null, state: "lost", test: false }] : [])));
  }
  /** The payment itself among what Stripe told, when it is certain that it is this one. */
  private certain(payment: Payment): Row | undefined { const charged = this.charged.get(this.key(payment.id)); return charged?.guess ? undefined : charged?.rows.find(row => row.name !== "refund"); }

  // ---- Whose it is ----

  private async findOwners(payments: Payment[], through: Payment[], subscriptions: Subscribed[], keys: string[]) {
    const { whose, now } = this, people = this.told.people.filter(person => !this.since || person.at >= this.since);
    for (const payment of [...payments, ...through]) whose.set(payment, { who: payment, customer: this.customer(payment, payment.id), checkout: freshCheckout(payment.checkout, payment.at, now), at: payment.at });
    for (const item of [...subscriptions, ...people]) whose.set(item, { who: item, customer: this.customer(item), checkout: freshCheckout(item.checkout, (item as Partial<Subscribed>).startedAt ?? item.at, now), at: item.at });
    const theirs = new Map(payments.flatMap(payment => { const row = this.certain(payment); return row ? [[payment as object, row]] : []; }));
    this.owners = await Owners.of(this.db, this.site, [...whose.values()], keys, [...theirs.values()].flatMap(({ props }) => (typeof props.customer === "string" ? [props.customer] : [])));
    await this.owners.seat([...whose].filter(([item]) => !this.owners.gone("payment", this.key((item as { id?: string }).id ?? ""))).sort(([, a], [, b]) => a.at.getTime() - b.at.getTime()).map(([, { who }]) => who));
    const known = new Map((await this.db.query("select dedupe_key as key, account_id as account from frondsight.events where site_id = $1 and dedupe_key = any($2)", [this.site.id, payments.map(({ id }) => this.key(id))])).rows.map(row => [row.key as string, row.account as string | null]));
    const inTable = new Map([...payments.map((item): [object, string | null] => [item, item.subscription]), ...subscriptions.map((item): [object, string | null] => [item, item.id])].flatMap(([item, id]) => { const told = id ? this.inTables.get(this.key(id)) : undefined; return told ? [[item, told] as const] : []; }));
    await this.owners.hear([...inTable].map(([item, told]) => ({ ...told, customer: whose.get(item)!.customer })));
    // What is here already goes along when something of this page says whose it is.
    const here = new Map([...whose].flatMap(([item, { customer }]) => {
      const { id } = item as { id?: string }, account = id ? known.get(this.key(id)) ?? this.subs.get(this.key(id))?.account_id ?? inTable.get(item)?.account : null;
      return account ? [[item, this.owners.hold({ account }, customer)] as const] : [];
    }));
    for (const row of theirs.values()) this.owners.hold(row, (row.props.customer as string | undefined) ?? null);
    // Whoever pays or has a subscription gets an account. Somebody who took something for nothing, or paid elsewhere, gets none from that alone.
    const maybe = new Set<object>([...through, ...people]);
    // The older ones first, so that the newest word about a customer is the last.
    for (const [item, entry] of [...whose].sort(([, a], [, b]) => a.at.getTime() - b.at.getTime())) {
      const stored = here.get(item)?.account ?? null, row = theirs.get(item), customer = (row?.props.customer as string | undefined) ?? null, account = row ? this.owners.tied(customer) ?? row.account : null;
      // Stripe can know the account where the shop has nothing but a number.
      const better = account && !standsIn(account, customer) && !whoIs(account) && standsIn(stored, entry.customer) && standsIn(this.owners.tied(entry.customer), entry.customer);
      this.found.set(item, await this.owners.find(entry, better ? account : stored, { only: maybe.has(item), past: this.options.past }));
    }
    await this.owners.save();
    for (const [item, { account, props }] of theirs) if (this.found.get(item) && !this.owners.gone("payment", this.key((item as Payment).id))) {
      const went = await oneBuyer(this.db, this.site.id, { customer: whose.get(item)!.customer, account: this.accountOf(item) }, { customer: (props.customer as string | undefined) ?? null, account });
      if (went) this.owners.rename(...went);
    }
    for (const item of whose.keys()) this.use(this.accountOf(item));
  }
  private use(account: string | null) { if (account) this.accounts.add(account); return account; }
  /** The account that something belongs to, now that all of the page has been looked at. */
  private accountOf(item: object): string | null { return this.found.get(item)?.account ?? null; }

  // ---- Subscriptions ----

  private wasOf(customer: unknown, account: string | null) { if (typeof customer === "string") this.others.customers.add(customer); if (account) this.others.accounts.add(account); }
  /** Those of products that do not count here. A message leaves what is there for the reading, which knows better. */
  private async leaveSubscriptions(subscriptions: Subscribed[]) {
    const here = this.sure ? subscriptions.flatMap(({ id }) => this.subs.get(this.key(id)) ?? []) : [];
    for (const { id, customer_id, account_id } of here) { this.wasOf(customer_id, account_id); this.subs.delete(id); }
    this.kept.others += subscriptions.length;
    if (here.length) await dropSubscriptions(this.db, this.site.id, here.map(({ id }) => id));
  }
  private async keepSubscriptions(subscriptions: Subscribed[]) {
    const { db, site, kept } = this, seen = new Map<string, Date>();
    for (const item of subscriptions) {
      const id = this.key(item.id), old = this.subs.get(id);
      if (!this.found.get(item)) { kept.gone++; continue; }
      // Over before the first moment that counts, or older than what is known.
      if ((this.since && item.endedAt && item.endedAt < this.since) || (old?.told_at && item.at < old.told_at)) continue;
      const next = this.shape(item, id, old), row: Stored = { id, account_id: next.accountId ?? old?.account_id ?? null, customer_id: next.customerId ?? null, plan: next.plan, status: next.status, currency: next.currency, monthly: next.monthly, started_at: next.startedAt, trial_ends_at: next.trialEndsAt ?? null, canceled_at: next.canceledAt ?? null, ends_at: next.endsAt ?? null, ended_at: next.endedAt ?? null, props: next.props ?? {}, lasting: next.lasting ?? [], told_at: item.at, last: old?.last ?? null };
      seen.set(id, item.at); this.subs.set(id, row);
      if (old && !this.options.again && !this.inTables.has(id) && facts(old) === facts(row)) continue;
      this.changed.add(id);
      if (!old) kept.subscriptions++;
      // An amount in another currency cannot be compared with the one before it, so it begins anew.
      if (old && old.currency !== row.currency) await dropSubscriptions(db, site.id, [id]);
      else if (old && !old.plan && row.plan) await namePast(db, site.id, id, row.plan, old.monthly);
      // What a bill told of a later day stays known.
      await saveSubscription(db, site.id, next, later(item.at, old?.currency === row.currency ? old.last : null), this.now);
      if (item.before) await this.join(item, next);
    }
    if (seen.size) await db.query("update frondsight.subscriptions s set told_at = t.at from unnest($2::text[], $3::timestamptz[]) as t (id, at) where s.site_id = $1 and s.id = t.id and s.told_at is distinct from t.at", [site.id, [...seen.keys()], [...seen.values()]]);
  }
  /** What the provider says, with what only we know from before. */
  private shape(item: Subscribed, id: string, old: Stored | undefined): Subscription {
    const plan = this.nameOf(item.products), product = this.markOf(item.products[0]), quantity = item.quantity && item.quantity > 1 ? item.quantity : null, monthly = Math.min(round(item.monthly, 4), MOST), began = item.began ?? null;
    const alike = old && old.currency === item.currency && old.props.product === (product ?? undefined) && old.props.quantity === (quantity ?? undefined) && old.props.interval === (item.interval ?? undefined);
    const rough = item.rough ? !alike || old.props.rough === true : false;
    // Some never say when it was called off or ended, only that it is. Then the first time that this was seen stays.
    const since = (at: Date | null, before: Date | null | undefined) => (at && before && same(at, item.at) ? before : at);
    // Nor do all of them say afterwards that there was a trial. One that was cut short ended when it was first seen without, whatever its dates say.
    const trial = item.trialEndsAt ?? old?.trial_ends_at ?? null, over = old && old.status !== "trial" ? old.trial_ends_at : null;
    const trialEndsAt = !trial || item.byDates || item.status === "trial" || item.status === "ended" ? trial : over && over < trial ? over : trial > item.at ? item.at : trial;
    return {
      id, source: this.provider as "stripe", accountId: this.accountOf(item), customerId: this.customer(item) ?? old?.customer_id ?? null, plan: plan ?? (alike ? old.plan : null), status: item.status, currency: item.currency, monthly: item.rough && alike ? old.monthly : monthly,
      startedAt: later(item.startedAt, item.before?.at), trialEndsAt, canceledAt: since(item.canceledAt, old?.canceled_at), endsAt: item.endsAt, endedAt: since(item.endedAt, old?.ended_at), pausedAt: item.pausedAt, byDates: item.byDates, lasting: item.lasting,
      props: { ...(item.interval ? { interval: item.interval } : {}), ...(quantity ? { quantity } : {}), ...(product ? { product } : {}), ...(item.why ? { cancel_reason: item.why } : {}), ...(began ? { began } : {}), ...(item.before ? { moved: item.before.id ?? true } : {}), ...(rough ? { rough: true } : {}) },
    };
  }
  /** It moved here from another provider that is connected as well. Both are of one customer, whoever of the two knows the account. */
  private async join(item: Subscribed, sub: Subscription) {
    const id = item.before?.id, mine = sub.customerId;
    if (!id || !mine) return;
    const old = (await this.db.query("select account_id, customer_id from frondsight.subscriptions where site_id = $1 and id = any($2) and id <> $3 and account_id is not null limit 1", [this.site.id, [`st:${id}`, ...(["polar", "paddle", "dodo", "creem"] as const).map(name => keyOf(name, id))], sub.id])).rows[0];
    if (!old || old.account_id === sub.accountId) return;
    if (sub.accountId === mine) await this.owners.tie(mine, old.account_id);
    else if (old.customer_id && old.customer_id === old.account_id) await tieCustomer(this.db, this.site.id, old.customer_id, sub.accountId!, false, this.owners.isUser(sub.accountId!));
    else return;
    this.use(this.owners.tied(mine)); this.subs.get(sub.id)!.account_id = this.owners.tied(mine);
  }

  // ---- Payments, and what went back from them ----

  private drop(key: string) { this.lines.delete(key); this.dropped.add(key); }
  private backOf(payment: string): Line[] { return [...this.lines.values()].filter(line => line.name === "refund" && line.props.payment === payment && line.key !== payment); }
  private disputed(dispute: Dispute) { return `${this.key(dispute.id)}:dispute`; }

  private async pay(payment: Payment) {
    const { kept } = this, key = this.key(payment.id), owner = this.found.get(payment), paid = this.whose.get(payment)!, charged = this.charged.get(key);
    if (!owner || this.owners.gone("payment", key)) {
      kept.gone++; this.out.add(key);
      // Nor does it come back as the payment that it was at Stripe.
      if (charged && !charged.guess) { await leaveOut(this.db, this.site.id, unique([...numbersIn(...payment.stripe!.ids, charged.id), ...charged.rows.map(row => row.props.payment as string)]).map(id => `st:${id}`)); for (const row of charged.rows) this.drop(row.key); }
      return;
    }
    const turned = !!charged?.rows.length && await this.takeOver(payment, charged), line = this.lines.get(key);
    const count = () => { kept.payments++; if (payment.visit || owner.visit) kept.visits++; else if (payment.datafast) kept.marks++; };
    const parts = payment.subscription ? unique([payment.subscription, ...(payment.others ?? [])].map(id => this.key(id))).slice(0, 10) : [...this.starts.get(payment.id) ?? []], name = this.nameOf(payment.products), account = this.accountOf(payment);
    const props: Props = { ...(paid.customer ? { customer: paid.customer } : {}), payment: key, ...(parts.length ? { subscription: parts.join(" ") } : {}), ...(name ? { [parts.length ? "plan" : "product"]: name } : {}), ...(payment.period ? { until: payment.period.to.toISOString() } : {}), ...(payment.reason && !parts.length ? { reason: payment.reason } : {}), ...(charged ? { charge: charged.id, ...(charged.guess ? { guess: true } : {}) } : {}), ...(payment.visit ? { via: "visit" satisfies Via } : payment.datafast && !owner.visit ? { via: "datafast" satisfies Via } : {}) };
    this.said.set(key, payment);
    if (line) {
      if (this.sure) Object.assign(line, { at: payment.at, amount: round(payment.amount), currency: payment.currency });
      // Who took the money is known better each time, also from a message.
      if (charged) { const { charge, guess, ...rest } = line.props; line.props = rest; }
      line.props = this.sure ? { ...line.props, ...props } : { ...props, ...line.props };
      line.account = account ?? line.account; line.user ??= owner.user;
      if (turned) count();
      return;
    }
    if (this.options.room?.full(payment.at)) { this.options.room.leave({ key, at: payment.at }); kept.left++; this.out.add(key); return; }
    this.lines.set(key, { key, name: "checkout_paid", at: payment.at, account, user: owner.user, amount: round(payment.amount), currency: payment.currency, props, received: null, was: null });
    count();
  }

  /** What Stripe told of a payment makes way for the order. The money itself turns into it: whoever was told of it is not told again, and it needs no more room. */
  private async takeOver(payment: Payment, { rows, guess }: Charged): Promise<boolean> {
    const key = this.key(payment.id), money = this.lines.has(key) ? undefined : rows.find(row => row.name !== "refund");
    for (const row of rows) if (row !== money) this.drop(row.key);
    if (!money) return false;
    // Where it only looks like the same money, nobody knows whether the same person paid it.
    const { account, user } = (await this.db.query("update frondsight.events set dedupe_key = $3, source = $4, account_id = case when $5 then null else account_id end, user_id = case when $5 then null else user_id end where site_id = $1 and id = $2 returning account_id as account, user_id as \"user\"", [this.site.id, money.id, key, this.provider, guess])).rows[0];
    this.lines.set(key, { key, name: "checkout_paid", at: payment.at, account, user, amount: round(payment.amount), currency: payment.currency, props: {}, received: money.received, was: "" });
    return true;
  }

  /** A line for money that went back. Without its payment it can only wait here for that one where nobody reads with a key. Otherwise the payment was left out, and there is nothing to take off. */
  private back(key: string, paid: string, item: Refund | Dispute, amount: number, dispute: boolean) {
    const line = this.lines.get(paid), there = this.lines.get(key), currency = item.currency ?? line?.currency, customer = item.customer ? customerOf(this.provider, item.customer) : null;
    // A message can have told of it while the payments were still being read, and then it waits for its own. A list of nothing but what
    // went back is read after all of them. So whatever has no payment there belongs to one that does not count.
    if (!line && (!there || (this.sure && !this.told.payments.length)) && (this.whole || this.since || this.out.has(paid))) {
      if (there) this.drop(key);
      this.kept.lone.push(item.payment); return;
    }
    if (!currency || amount <= 0) { if (there && this.sure && amount <= 0) this.drop(key); return; }
    if (there) {
      if (!item.rough) there.at = item.at;
      if (this.sure) Object.assign(there, { amount: -amount, currency });
    } else if (this.options.room?.full(item.at)) { this.options.room.leave({ key, at: item.at }); this.kept.left++; }
    else {
      this.lines.set(key, { key, name: "refund", at: item.at, account: line?.account ?? this.use(this.owners.tied(customer)), user: line?.user ?? null, amount: -amount, currency, props: { ...(customer ? { customer } : {}), payment: paid, ...(dispute ? { dispute: true } : {}) }, received: null, was: null });
      this.kept.refunds++;
    }
  }
  private giveBack(refund: Refund) {
    const paid = this.key(refund.payment), key = this.key(refund.id);
    if (refund.state === "open" || this.owners.gone("payment", paid)) return;
    if (refund.state === "off") { this.drop(key); return; }
    // A provider that only knows what has gone back in all: what is new is the difference to what is here. A step that is here stays as it was.
    const there = refund.sum ? this.lines.get(key) : undefined, before = refund.sum ? -total(this.backOf(paid).filter(line => !line.props.dispute)) : 0;
    this.back(key, paid, refund, there ? -there.amount : round(refund.amount - before), false);
  }
  private takeBack(dispute: Dispute) {
    const paid = this.key(dispute.payment), key = this.disputed(dispute), line = this.lines.get(paid);
    if (dispute.state === "open" || this.owners.gone("payment", paid)) return;
    if (dispute.state === "won") { for (const item of this.backOf(paid)) if (item.props.dispute && (item.key === key || item.at <= dispute.at)) this.drop(item.key); return; }
    // The bank takes no more than what is left of the payment.
    const left = line && (dispute.currency ?? line.currency) === line.currency ? round(line.amount + total(this.backOf(paid).filter(item => item.key !== key))) : Infinity;
    this.back(key, paid, dispute, Math.min(round(dispute.amount), left), true);
  }

  // ---- Which payment is which ----

  private async judgeAll(subscriptions: Subscribed[]) {
    const news = [...this.said.keys()].flatMap(key => { const line = this.lines.get(key); return line ? [line] : []; });
    // An order that a subscription began with is here already, and only now somebody says so.
    for (const [order, ids] of this.starts) { const line = this.lines.get(this.key(order)); if (line && line.name !== "refund") { line.props = { ...line.props, subscription: unique([...partsOf(line), ...ids]).join(" ") }; news.push(line); } }
    const touched = new Set([...news.flatMap(partsOf), ...this.changed, ...(this.borrows() ? subscriptions.map(({ id }) => this.key(id)).filter(id => this.subs.has(id)) : [])]);
    await this.by("customer", unique([...news.filter(line => partsOf(line).length).map(line => line.props.customer), ...[...touched].map(id => this.subs.get(id)?.customer_id)]).filter((id): id is string => typeof id === "string"), "and e.revenue > 0 and e.props ->> 'subscription' is not null");
    for (const id of touched) this.judge(id, [...this.lines.values()].filter(line => line.name !== "refund" && partsOf(line).includes(id)).sort(byTime));
    for (const line of this.lines.values()) if (line.name !== "refund") {
      line.name = line.props.subscription ? "invoice_paid" : "checkout_paid";
      if (line.props.subscription && line.props.product) { const { product, ...props } = line.props; line.props = { plan: product, ...props }; }
    }
  }
  /** Whether payments of a subscription come without the name of what they are for. */
  private borrows() { return this.provider === "dodo" || this.provider === "creem"; }

  /**
   * The first payment of a subscription with money in it is `new`, also after a trial or a free month. It is a renewal when the
   * subscription brought money before, somewhere else. All others keep the provider's own word.
   *
   * Pages come in any order, and with `since` or with messages alone the real first one may never come. So a payment that its
   * provider calls something else counts as the first one only when it can be: when everything before it is here, or when it was
   * made in the first period after the beginning. One that has to give way later gets its own word back.
   */
  private judge(id: string, lines: Line[]) {
    const sub = this.subs.get(id), began = sub && later(sub.started_at, sub.trial_ends_at), change = { at: -1 };
    const moved = !!sub?.props.moved && !(sub.trial_ends_at && sub.trial_ends_at > sub.started_at), length = monthsIn(sub?.props.interval as string | undefined) * MONTH;
    const first = (line: Line) => (this.since && (!began || began < this.since) ? false : this.whole ? true : !!began && line.at.getTime() - began.getTime() < .9 * length + DAY);
    let until = -Infinity;
    lines.forEach((line, index) => {
      // Creem never says which it is, so what stands there was worked out here. A payment for a period that begins before the last one is over was made for a change.
      const said = this.said.get(line.key), word = (said ? said.reason : line.props.until ? null : line.props.reason) as Reason | null | undefined ?? null;
      const from = said?.period?.from ?? line.at, again: Reason = word && word !== "new" ? word : from.getTime() < until - DAY ? "change" : "renewal";
      const reason = index === 0 && !moved && !said?.goesOn && (word === "new" || first(line)) ? "new" : again;
      if (partsOf(line)[0] === id) line.props = { ...line.props, reason };
      if (reason === "change") change.at = index;
      until = Math.max(until, typeof line.props.until === "string" ? Date.parse(line.props.until) : -Infinity);
    });
    // The plan is the one that the subscription had when somebody last told about it. Before the last change it was another one, and nobody says which.
    if (sub?.plan) for (const line of lines.slice(Math.max(0, change.at))) if (!line.props.plan && (!this.borrows() || (sub.told_at && sub.told_at.getTime() > line.at.getTime() - 60_000))) line.props = { ...line.props, plan: sub.plan };
  }

  /** What went back follows its payment: the same account, reason, subscription and plan. */
  private async followUp() {
    const paid = [...this.lines.values()].filter(line => line.name !== "refund");
    await this.by("payment", paid.filter(line => line.was !== null && look(line) !== line.was).map(line => line.key));
    for (const payment of paid) {
      const back = this.backOf(payment.key), said = this.said.get(payment.key)?.back;
      // The payment names all of its refunds, so one that it does not name was deleted. What came in while somebody asked is newer than the answer.
      if (said && this.sure && this.options.asked) { const named = new Set(said.map(id => this.key(id))); for (const line of back) if (!named.has(line.key) && !line.props.dispute && line.received && line.received < this.options.asked) this.drop(line.key); }
      let left = payment.amount + total(back.filter(line => !line.props.dispute && !this.dropped.has(line.key)));
      for (const line of back) {
        if (this.dropped.has(line.key)) continue;
        if (line.props.dispute && line.currency === payment.currency) { line.amount = -round(Math.max(0, Math.min(-line.amount, left))); left += line.amount; if (!line.amount) { this.drop(line.key); continue; } }
        line.account = payment.account ?? line.account;
        // It is counted by the rate of the day on which it was paid, and that day is only known now, or was another one.
        if (line.was !== null && payment.day !== dayOf(payment.at)) line.was = "";
        line.props = { ...Object.fromEntries(SHARED.flatMap(name => (payment.props[name] === undefined ? [] : [[name, payment.props[name]]]))), payment: payment.key, ...(line.props.dispute ? { dispute: true } : {}) };
      }
    }
  }

  private async write() {
    const { db, site } = this, changed = [...this.lines.values()].filter(line => look(line) !== line.was);
    // A refund takes the rate of its payment, so that has to be there first.
    changed.sort((a, b) => Number(a.amount < 0) - Number(b.amount < 0));
    if (this.dropped.size) await dropEvents(db, "site_id = $1 and dedupe_key = any($2)", [site.id, [...this.dropped]]);
    for (const line of changed) {
      await insertEvent(db, { siteId: site.id, ts: line.at, name: line.name, source: this.provider as "stripe", accountId: line.account, userId: line.user, revenue: line.amount, currency: line.currency, props: line.props, dedupe: line.key }, true);
      this.use(line.account);
    }
    // The plugin of a shop may have sent the same order before, also one whose amount was left out, which looks like a new one here. From here on it is one of the provider, so that everything about it is found.
    const old = changed.filter(line => line.was !== null || this.provider === "woocommerce");
    if (old.length) await db.query(`update frondsight.events e set source = $3, user_id = coalesce(e.user_id, t.person) from unnest($2::text[], $4::text[]) as t (key, person)
      where e.site_id = $1 and e.dedupe_key = t.key and (e.source <> $3 or (e.user_id is null and t.person is not null))`, [site.id, old.map(line => line.key), this.provider, old.map(line => line.user)]);
    for (const id of [...this.accounts].sort()) await touchAccount(db, site.id, { id, trusted: true, user: this.owners.isUser(id) });
    // Where two payments only look like the same one, nobody knows who paid. So whoever is left with nothing goes.
    const left = [...this.charged.values()].flatMap(({ guess, rows }) => (guess ? rows : [])), standing = (row: Row) => (row.account && standsIn(row.account, (row.props.customer as string | undefined) ?? null) ? [row.account] : []);
    if (this.missing) await askAgain(db, site.id);
    if (left.length) await dropAlone(db, site.id, unique(left.flatMap(row => (typeof row.props.customer === "string" ? [row.props.customer] : []))), unique(left.flatMap(standing)));
  }

  // ---- What subscriptions were worth ----

  /** Bills are written down as they are. `settle` puts them together with what is known today. Where a provider tells none, the first payment after a trial says that it was paid for. */
  private async bills() {
    const touched = new Set<string>();
    for (const bill of this.told.bills) {
      const id = this.key(bill.subscription), sub = this.subs.get(id);
      if (!sub || sub.currency !== bill.currency || bill.at.getTime() < sub.started_at.getTime() - DAY) continue;
      let { monthly } = bill;
      if (bill.cut && monthly !== null && sub.lasting.includes(bill.cut.discount)) monthly = Math.max(0, monthly - bill.cut.monthly);
      // For the rest of a period an amount says nothing about a month.
      if (bill.of) { const { months, payment } = bill.of, usual = monthsIn(sub.props.interval as string | undefined); if (this.lines.get(this.key(payment))?.props.reason === "change" || !((Number.isInteger(months) && months > 0) || Math.abs(months - usual) <= .1 * usual)) monthly = null; }
      // A bill that names no plan is about the same one as before, as long as the amount is.
      const { rows } = await this.db.query(`insert into frondsight.subscription_changes as c (site_id, subscription_id, at, monthly, plan, how)
          select $1, $2, $3, $4::numeric, coalesce($5, (select case when abs(coalesce(p.was_monthly, p.monthly) - $4::numeric) <= .01 * greatest(coalesce(p.was_monthly, p.monthly), $4::numeric) then p.plan end from frondsight.subscription_changes p where p.site_id = $1 and p.subscription_id = $2 and p.at <= $3 order by p.at desc limit 1)), 'bill'
          where exists (select 1 from frondsight.subscriptions where site_id = $1 and id = $2)
        on conflict (site_id, subscription_id, at) do update set monthly = coalesce(excluded.monthly, c.monthly), was_monthly = case when excluded.monthly is null then c.was_monthly end, was_currency = case when excluded.monthly is null then c.was_currency end, plan = coalesce(excluded.plan, c.plan), how = 'bill' where c.how in ('start', 'bill')
        returning ${grown("subscription_changes", "c", "before.subscription_id = c.subscription_id and before.at = c.at")}`,
        [this.site.id, id, bill.at, monthly === null ? null : Math.min(round(monthly, 4), MOST), bill.plan && this.nameOf([{ id: null, name: bill.plan }])]);
      tallyRoom(this.db, rows.reduce((sum, row) => sum + row.grown, 0));
      touched.add(id);
    }
    if (this.options.past) return;
    await settle(this.db, this.site.id, [...touched], this.now);
    await nowPaid(this.db, this.site.id, unique([...this.said.keys()].flatMap(key => { const line = this.lines.get(key); return line ? partsOf(line) : []; })), this.now);
  }
}
/** What a row says, to tell whether anything changed. */
const facts = ({ told_at, last, props, ...row }: Stored) => JSON.stringify([Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)), Object.entries(props).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** Writes down what was told, inside of a transaction. See `save` for one of its own. */
export const keep = (db: Queryable, site: Site, provider: Other, told: Told, options: Keeping = {}): Promise<Kept> => new Keeper(db, site, provider, told, options).run();

/** Puts together what bills told of these subscriptions and what is known of them today. */
export async function settle(db: Queryable, siteId: string, ids: string[], now = new Date()) {
  for (const id of ids) {
    const sub = await subscriptionById(db, siteId, id), known = sub ? await factsOf(db, siteId, id) : [], paid = known.findLast(fact => fact.how === "bill" && fact.monthly);
    if (!sub || !known.some(fact => fact.how === "bill")) continue;
    const { rough, ...props } = sub.props ?? {};
    // Its price alone did not tell what it is worth. The last bill did.
    if (rough && paid) {
      Object.assign(sub, { monthly: paid.monthly, props });
      const { rows } = await db.query(`update frondsight.subscriptions s set monthly = $3, currency = $4, was_monthly = null, was_currency = null, props = props - 'rough' where site_id = $1 and id = $2 returning ${grown("subscriptions", "s", "before.id = s.id")}`, [siteId, id, paid.monthly, sub.currency]);
      tallyRoom(db, rows.reduce((sum, row) => sum + row.grown, 0));
    }
    // Nobody says when an old one was paused. It was paid for until the end of its last period.
    if (sub.status === "paused" && paid) sub.pausedAt = new Date(Math.min(now.getTime(), paid.at.getTime() + monthsIn(sub.props?.interval as string | undefined) * MONTH));
    await saveFacts(db, siteId, sub, known, settled(known, sub, now, undefined, await firstPaid(db, siteId, sub)), now);
  }
  // Bills were written down in the currency that they are paid in.
  await countSubscriptions(db, siteId, ids, now);
}

type Also<T> = (db: Queryable, result: T) => Promise<unknown>;
/** `keep` in a transaction of its own. What `also` writes goes with it or not at all, such as the place that a reading has come to. */
export const save = (site: Site, provider: Other, told: Told, options: Keeping = {}, also?: Also<Kept>): Promise<Kept> => storing(site, async db => { const kept = await keep(db, site, provider, told, options); await also?.(db, kept); return kept; });

/** Two hundred at a time, after the past was read. Gives back where to go on, or null when all are done. Begin with "". */
export const settlePage = (site: Site, provider: Other, after: string, now = new Date()): Promise<string | null> => storing(site, async db => {
  await inTurn(db, site.id, provider);
  const ids = (await db.query("select id from frondsight.subscriptions s where s.site_id = $1 and s.source = $2 and s.id > $3 and (s.trial_ends_at > s.started_at or exists (select 1 from frondsight.subscription_changes c where c.site_id = s.site_id and c.subscription_id = s.id and c.how = 'bill')) order by s.id limit 200", [site.id, provider, after])).rows.map(row => row.id as string);
  await settle(db, site.id, ids, now);
  await nowPaid(db, site.id, ids, now);
  return ids.length < 200 ? null : ids.at(-1)!;
});

/**
 * One page: asks for it, writes it down together with the place where the next one goes on, and lets the provider forget it.
 * `also` writes that place. A reading that breaks off anywhere in here begins the page again, and counts nothing twice.
 */
export async function turn(site: Site, provider: PaymentProvider, link: Link, place: string | null, options: Omit<Keeping, "sure" | "past" | "asked"> & { signal?: AbortSignal } = {}, also?: Also<{ page: Page; kept: Kept }>): Promise<{ page: Page; kept: Kept }> {
  const { signal, ...keeping } = options, asked = new Date(), page = await provider.list(link, place, { since: options.since, now: options.now, signal });
  const kept = await save(site, provider.id, page.told, { tests: link.test, ...keeping, sure: true, past: page.past, asked }, async (db, kept) => also?.(db, { page, kept }));
  await page.stored?.();
  return { page, kept };
}
/** The newest payments alone, from `from` on, for a provider that can be asked for them with one question. */
export async function glance(site: Site, provider: PaymentProvider, link: Link, place: string | null, from: Date, { signal, ...keeping }: Pick<Keeping, "since" | "only"> & { signal?: AbortSignal } = {}, also?: Also<Kept>): Promise<void> {
  const asked = new Date(), { told, stored } = await provider.newest!(link, place, { since: from, signal });
  await save(site, provider.id, told, { tests: link.test, ...keeping, sure: true, asked }, also);
  await stored?.();
}
