/**
 * Payments that somebody's own server sends: from PayPal, an invoice, an app store, or a provider that we do not read. The call
 * that was written for DataFast works as it is, with its names beside ours. Nobody has to be named, because the money came in all
 * the same, and whose it is follows the rules for every other payment, see owner.ts. So a guest from here and one from Stripe
 * are the same thing.
 *
 * One id counts once, also when `/api/v1/events` told of it before: both write "s:" and the id. A refund that goes by the id of
 * its payment, as DataFast's callers send it, stands beside it as "s:<id>:refund". So does a trial, as "s:<id>:trial", because
 * the first payment after it can have the same number.
 */
import type { Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { goneAmong, ofErased, unforget } from "../ingest/erase.ts";
import { dedupeId, inOrder, insertEvent, readTime } from "../ingest/event.ts";
import { touchAccount } from "../ingest/identity.ts";
import { cleanId, cleanProps, idsOf, type NamesIds, type Props } from "../ingest/privacy.ts";
import { skip } from "../ingest/skipped.ts";
import { visitKey } from "../ingest/visit.ts";
import { countSome, decimalsOf } from "../money/counted.ts";
import { countUsage, refusals, storing, tally } from "../usage/meter.ts";
import type { Provider } from "./names.ts";
import { ownPayments } from "./own.ts";
import { Owners, type Owner, type Paid } from "./owner.ts";
import { customersOf } from "./theirs.ts";
import type { Other, Whose } from "./types.ts";
import { named } from "./words.ts";

export interface PaymentInput extends NamesIds { [field: string]: unknown }
export interface Wrong { index: number; field: string; message: string }
export interface PaymentsResult {
  accepted: number; duplicates: number; erased: number; /** They named a visit that is not here. They count all the same. */ unknownVisits: number;
  /** Fields that were dropped before anybody looked at them. */ ignored: string[]; droppedProps: string[]; errors: Wrong[]; /** What would make it better. */ hint?: string; /** Only there when something had no room: why, and the way out. */ refused?: string;
}

/** Who bought is never stored, so these are thrown away unread. */
const PEOPLE = ["email", "customer_email", "customerEmail", "name", "customer_name", "customerName"];
/** What takes "s:<id>" out of the way of a refund that has no id of its own. */
const BACK = ":refund";
export const TRIED = ":trial";
/** A payment and the refunds that name it. Without the name of the event Postgres cannot use the index `events_own_refunds`. */
export const REFUNDS = "e.name = 'refund' and e.source = 'server'";
export const NO_ADDRESS = "Send an id of your own. How to make one from an address: /docs/payments#when-all-you-have-is-an-email-address";
export const HINTS = {
  visitor: "Send frondsight.visit as visit, and this payment has a source.",
  trial: "To see it under Trials, send it to /api/v1/subscriptions.",
  left: (providers: Provider[]) => `Payments from your server do not count here, because ${named(providers)} ${providers.length === 1 ? "tells" : "tell"} them.`,
};

export const given = (value: unknown): boolean => value !== undefined && value !== null && value !== "";
export const first = (...values: unknown[]): unknown => values.find(given);
const yes = (value: unknown): boolean | null => (!given(value) ? false : value === true || value === "true" ? true : value === false || value === "false" ? false : null);
/** An amount as people write it: a number, or the same as text. */
export function amountIn(value: unknown): number | string {
  if (typeof value !== "number" && !(typeof value === "string" && /^[+-]?\d{1,15}(\.\d+)?$/.test(value.trim()))) return "is not a number. Send 29.9 or \"29.90\", with a point and without a currency.";
  const amount = Number(value);
  return Number.isFinite(amount) && Math.abs(amount) < 1e12 ? amount : "is too large.";
}
/** Three letters, or the sentence that says so. */
export function currencyIn(value: unknown, site: Pick<Site, "currency">): { currency: string } | { error: string } {
  const currency = given(value) ? (typeof value === "string" ? value.trim().toUpperCase() : "") : site.currency;
  return /^[A-Z]{3}$/.test(currency) ? { currency } : { error: "must be a three letter code, such as EUR." };
}

/** Whom a payment or a subscription names, or what is wrong with that. */
export function whoIn(input: PaymentInput, site: Pick<Site, "privacy_guard">): { account: string | null; user: string | null; customer: string | null; /** "" when that is no name of a visit. */ visit: string | null } | { field: string; message: string } {
  const { account, user } = idsOf(input, site.privacy_guard), customer = cleanId(first(input.customer, input.customer_id, input.customerId), site.privacy_guard);
  for (const [field, { rejected }] of [["accountId", account], ["userId", user], ["customer", customer]] as const) if (rejected) {
    const value = field === "customer" ? first(input.customer, input.customer_id, input.customerId) : field === "accountId" ? input.accountId ?? input.account_id : input.userId ?? input.user_id;
    return { field, message: typeof value === "string" && value.includes("@") ? `${field} looks like an email address. ${NO_ADDRESS}` : `${field} looks like personal data or is too long. Send an id of your own.` };
  }
  return { account: account.id, user: user.id, customer: customer.id, visit: given(input.visit) ? visitKey(input.visit) ?? "" : null };
}

/** Under which number a customer stands here. One that looks like that of a connected provider is the same customer there. */
export const customerHere = (id: string, connected: ReadonlySet<Other>): string => customersOf(id, connected)[0] ?? `customer_${id}`;
/** Who tells of payments here, with a key or with messages. */
export async function connectedTo(db: Queryable, siteId: string): Promise<Provider[]> {
  return (await db.query("select 'stripe' as provider from frondsight.stripe_connections where site_id = $1 union select 'stripe' from frondsight.sites where id = $1 and stripe_secret_enc is not null union select provider from frondsight.payment_connections where site_id = $1 order by 1", [siteId])).rows.map(row => row.provider as Provider);
}
/** Whatever a server says about money of a site is written down one after the other, or two refunds at once would give back more than was paid. */
export const inServerTurn = (db: Queryable, siteId: string) => db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${siteId} server payments`]);
export const whoseIs = ({ account, user, customer, visit }: { account: string | null; user: string | null; customer: string | null; visit: string | null }): Whose => ({ customer, account, user, external: null, hints: [], visit: visit || null, datafast: null });

type Kind = "payment" | "refund" | "trial";
interface Checked { index: number; id: string; kind: Kind; /** The payment that a refund gives back, as it was called. */ of: string; named: boolean; amount: number | null; currency: string; /** Somebody said the currency. */ said: boolean; ts: Date; who: { account: string | null; user: string | null; customer: string | null; visit: string | null }; props: Props }
interface Line { key: string; name: string; account: string | null; user: string | null; amount: number | null; currency: string | null; props: Props }
/** What a refund takes over from its payment. */
const SHARED = ["customer", "reason", "plan", "product"] as const;
/** The key under which something from one's own server stands. */
export const keyFor = (id: string) => `s:${dedupeId(id)}`;

function read(site: Site, input: PaymentInput, index: number, now: Date, into: { ignored: Set<string>; dropped: Set<string>; hints: Set<string> }): Checked | Wrong {
  const wrong = (field: string, message: string): Wrong => ({ index, field, message });
  if (!input || typeof input !== "object" || Array.isArray(input)) return wrong("", "Each payment must be an object.");
  for (const field of PEOPLE) if (field in input) into.ignored.add(field);
  if (given(input.datafast_visitor_id)) { into.ignored.add("datafast_visitor_id"); if (!given(input.visit)) into.hints.add(HINTS.visitor); }
  const [field, raw] = (["id", "transaction_id", "transactionId"] as const).map(name => [name, input[name]] as const).find(([, value]) => given(value)) ?? ["id", undefined], id = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  if (!id) return wrong(field, `${field} is needed: the number of the payment where you took it, so that it counts once.`);
  if (id.length > 200) return wrong(field, `${field} can have 200 characters.`);
  const of = first(input.of), back = yes(input.refunded), renewal = yes(input.renewal), trial = yes(input.is_free_trial);
  for (const [name, value] of [["refunded", back], ["renewal", renewal], ["is_free_trial", trial]] as const) if (value === null) return wrong(name, `${name} must be true or false.`);
  if (of !== undefined && ((typeof of !== "string" && typeof of !== "number") || String(of).length > 200)) return wrong("of", "of must be the id of the payment that this gives back.");
  const amount = given(input.amount) ? amountIn(input.amount) : null, money = currencyIn(input.currency, site);
  if (typeof amount === "string") return wrong("amount", `amount ${amount}`);
  if ("error" in money) return wrong("currency", `currency ${money.error}`);
  const kind: Kind = back || (amount !== null && amount < 0) ? "refund" : trial || amount === 0 ? "trial" : "payment";
  if (amount === null && kind === "payment") return wrong("amount", "amount is needed: what the buyer paid, such as 29.9.");
  if (amount === 0 && kind === "refund") return wrong("amount", "amount is 0. Send what went back, or leave it out for all of it.");
  if (of !== undefined && kind !== "refund") return wrong("of", "of is for a refund. Send refunded: true with it.");
  const ts = given(input.timestamp) ? readTime(input.timestamp, now) : now;
  if (typeof ts === "string") return wrong("timestamp", `timestamp ${ts}.`);
  const who = whoIn(input, site);
  if ("field" in who) return wrong(who.field, who.message);
  if (given(input.plan) && typeof input.plan !== "string") return wrong("plan", "plan must be text.");
  if (given(input.props) && (typeof input.props !== "object" || Array.isArray(input.props))) return wrong("props", "props must be an object.");
  const { props, dropped } = cleanProps({ ...(given(input.plan) ? { plan: input.plan } : {}), ...(input.props as object | undefined) }, site.privacy_guard);
  for (const key of dropped) { into.dropped.add(key); skip(site.id, `property:${key}`, now); }
  // These say here which payment and which customer it is, so nobody else writes them.
  for (const name of ["customer", ...(kind === "refund" ? ["payment"] : [])]) delete props[name];
  if (kind === "trial") into.hints.add(HINTS.trial);
  return { index, id, kind, of: String(of ?? id).trim(), named: of !== undefined, amount: amount === null ? null : Math.abs(amount), currency: money.currency, said: given(input.currency), ts, who, props: { ...props, ...(renewal ? { reason: "renewal" } : {}) } };
}

export async function recordPayments(site: Site, inputs: PaymentInput[], now = new Date()): Promise<PaymentsResult> {
  const into = { ignored: new Set<string>(), dropped: new Set<string>(), hints: new Set<string>() }, all = inputs.map((input, index) => read(site, input, index, now, into));
  const errors = all.filter((item): item is Wrong => "field" in item), checked = all.filter((item): item is Checked => "id" in item);
  const result = (rest: Partial<PaymentsResult> = {}): PaymentsResult => ({ accepted: 0, duplicates: 0, erased: 0, unknownVisits: 0, ignored: [...into.ignored], droppedProps: [...into.dropped], errors, ...(into.hints.size ? { hint: [...into.hints].join(" ") } : {}), ...rest });
  const full = await refusals(site, "payments", checked, item => item.ts), stopped = [...full.values()].find(no => no.reason !== "full");
  if (stopped) { for (const item of checked) countUsage(site.workspace_id, item.ts, { refused: 1 }); return result({ refused: stopped.text }); }
  if (!checked.length) return result();
  // A refund needs its payment, which can stand after it in the same list.
  checked.sort((a, b) => Number(a.kind === "refund") - Number(b.kind === "refund") || a.index - b.index);
  const stored = await storing(site, async db => {
    await inServerTurn(db, site.id);
    const providers = await connectedTo(db, site.id), connected = new Set(providers.filter((name): name is Other => name !== "stripe")), leaves = (await ownPayments(db, site.id)).leaves;
    const whose = new Map(checked.map((item): [Checked, Paid] => { const customer = item.who.customer && customerHere(item.who.customer, connected); return [item, { who: whoseIs({ ...item.who, customer }), customer, at: item.ts }]; }));
    const keys = [...new Set(checked.flatMap(({ id, of }) => [keyFor(id), keyFor(id) + BACK, keyFor(id) + TRIED, keyFor(of), keyFor(of) + BACK]))];
    const here = new Map((await db.query("select e.dedupe_key as key, e.name, e.account_id as account, e.user_id as \"user\", coalesce(e.was, e.revenue)::float8 as amount, coalesce(e.was_currency, e.currency) as currency, e.props from frondsight.events e where e.site_id = $1 and e.dedupe_key = any($2) for update", [site.id, keys])).rows.map((row): [string, Line] => [row.key, row as unknown as Line]));
    const back = new Map((await db.query(`select e.props ->> 'payment' as payment, -sum(coalesce(e.was, e.revenue))::float8 as amount from frondsight.events e where e.site_id = $1 and ${REFUNDS} and e.props ->> 'payment' = any($2) group by 1`, [site.id, keys])).rows.map(row => [row.payment as string, row.amount as number]));
    const waiting = new Set(back.keys()), deleted = await goneAmong(db, site.id, { payment: [...keys, ...keys.map(ofErased)] }), again: string[] = [], recount: string[] = [];
    const owners = await Owners.of(db, site, [...whose.values()]);
    await owners.seat([...whose].sort(([a], [b]) => a.ts.getTime() - b.ts.getTime()).map(([, { who }]) => who));
    const found = new Map<Checked, Owner | null>(), took = { accepted: 0, duplicates: 0, erased: 0, unknownVisits: 0 }, wrong: Wrong[] = [], refused: Wrong[] = [], accounts = new Set<string>();
    const isHere = ({ id, kind }: Checked) => { const line = here.get(keyFor(id)); return kind === "refund" ? here.has(keyFor(id) + BACK) || (!!line && (line.amount ?? 0) < 0) : !!line || (kind === "trial" && here.has(keyFor(id) + TRIED)); };
    /** It was of somebody who is erased. Sent without their name, it would come back as that of nobody. */
    const erased = (id: string) => deleted("payment", ofErased(keyFor(id)));
    for (const [item, paid] of [...whose].sort(([a], [b]) => a.ts.getTime() - b.ts.getTime())) if (!isHere(item)) found.set(item, await owners.find(paid, null, { only: item.kind === "refund" }));
    await owners.save();
    for (const item of checked) {
      const { index, id, kind, props } = item, paidKey = keyFor(item.of), payment = kind === "refund" ? here.get(paidKey) : undefined, fail = (field: string, message: string) => { wrong.push({ index, field, message }); };
      if (isHere(item)) { took.duplicates++; continue; }
      const owner = found.get(item), no = full.get(item);
      if (!owner || erased(id) || (kind === "refund" && !payment && (deleted("payment", paidKey) || erased(item.of)))) { took.erased++; continue; }
      if (item.who.visit !== null && !owner.visit) took.unknownVisits++;
      if (no) { tally(db, item.ts, { refused: 1 }); refused.push({ index, field: "", message: no.text }); continue; }
      let { amount, currency } = item, account = owner.account;
      if (kind === "refund") {
        const paid = payment?.amount && payment.amount > 0 && payment.currency ? { amount: payment.amount, currency: payment.currency } : null;
        if (item.named && payment && !paid) { fail("of", `${item.of} is not a payment.`); continue; }
        if (paid) {
          if (item.said && currency !== paid.currency) { fail("currency", `Payment ${item.of} was in ${paid.currency}. Send the refund in the same currency.`); continue; }
          currency = paid.currency;
          const left = paid.amount - (back.get(paidKey) ?? 0), digits = decimalsOf(currency);
          if (left < .0005) { fail("amount", `Nothing of payment ${item.of} is left.`); continue; }
          if (amount !== null && amount > left + .0005) { fail("amount", `Only ${left.toFixed(digits)} of payment ${item.of} are left.`); continue; }
          amount ??= Math.round(left * 1000) / 1000; account = payment!.account ?? account;
          Object.assign(props, Object.fromEntries(SHARED.flatMap(name => (payment!.props[name] === undefined ? [] : [[name, payment!.props[name]]]))));
        }
        if (amount === null) { fail("amount", `Payment ${item.of} is not here yet, so amount is needed.`); continue; }
        props.payment = paidKey;
        back.set(paidKey, (back.get(paidKey) ?? 0) + amount);
        // Its payment comes later in the same list only when that one was not taken.
        waiting.add(paidKey);
      }
      const customer = whose.get(item)!.customer;
      if (customer) props.customer ??= customer;
      const key = kind === "refund" && (!item.named || item.of === id || here.has(keyFor(id))) ? keyFor(id) + BACK : kind === "trial" ? keyFor(id) + TRIED : keyFor(id), money = kind === "trial" ? { revenue: null, currency: null } : { revenue: kind === "refund" ? -amount! : amount, currency };
      const name = kind === "trial" ? "trial_started" : kind === "refund" ? "refund" : "payment_received", { visit } = owner, user = owner.user ?? payment?.user ?? null;
      if (!(await insertEvent(db, { siteId: site.id, ts: item.ts, name, source: "server", accountId: account, userId: user, props, ...money, dedupe: key, sessionId: visit?.sessionId, visitorId: visit?.visitorId, country: visit?.country, device: visit?.device, hostname: visit?.hostname }))) { took.duplicates++; continue; }
      took.accepted++;
      here.set(key, { key, name, account, user, amount: money.revenue, currency: money.currency, props });
      if (account) accounts.add(account);
      if (deleted("payment", key)) again.push(key);
      if (kind === "payment" && waiting.has(key)) recount.push(...await follow(db, site.id, here.get(key)!));
      if (leaves && kind !== "trial") into.hints.add(HINTS.left(providers));
    }
    // Somebody took it out here, and now their server says that it counts.
    await unforget(db, site.id, "payment", again);
    for (const id of [...accounts].sort()) await touchAccount(db, site.id, { id, trusted: true, user: owners.isUser(id) });
    await countSome(db, site.id, recount);
    return { ...took, errors: inOrder(errors, wrong, refused), ...(refused.length ? { refused: refused[0].message } : {}) };
  });
  if (stored.unknownVisits) skip(site.id, "property:visit", now, stored.unknownVisits);
  return result(stored);
}

/** Refunds that were here before their payment belong to the same account, and are counted by the rate of its day. */
async function follow(db: Queryable, siteId: string, { key, account, user, props }: Line): Promise<string[]> {
  return (await db.query(`update frondsight.events e set account_id = coalesce($3, e.account_id), user_id = coalesce(e.user_id, $4), props = e.props || $5::jsonb where e.site_id = $1 and ${REFUNDS} and e.props ->> 'payment' = $2 returning e.id::text`,
    [siteId, key, account, user, JSON.stringify(Object.fromEntries(SHARED.flatMap(name => (props[name] === undefined ? [] : [[name, props[name]]]))))])).rows.map(row => row.id as string);
}
