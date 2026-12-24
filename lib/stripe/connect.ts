import { runSoon } from "../chores/soon.ts";
import { one, sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { forgetKept } from "../core/kept.ts";
import { withLease } from "../core/lease.ts";
import { decrypt, encrypt } from "../core/secret.ts";
import { forgetSite, siteById, type Site } from "../core/sites.ts";
import { dropEvents } from "../ingest/event.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { signals } from "../ingest/signals.ts";
import { dropSubscriptions } from "../ingest/subscriptions.ts";
import { NAMED } from "../payments/charge.ts";
import { knowsOne, lastPaid, paidSoFar, type Old, type Others } from "../payments/held.ts";
import { PAYMENTS } from "../payments/names.ts";
import { dropGuests, OURS } from "../payments/owner.ts";
import { choiceOf, newlySold, type Choice } from "../payments/sold.ts";
import { takenOut } from "../payments/twice.ts";
import type { Other } from "../payments/types.ts";
import { Wrong } from "../reports/wrong.ts";
import { readPayersAgain } from "../sync/again.ts";
import { refusal, sizeOf, storing, tallyRoom } from "../usage/meter.ts";
import { listOf } from "./amounts.ts";
import { RIGHTS, SPARE, stripeClient, StripeProblem, type StripeClient } from "./client.ts";
import { onOffer, STAGES, takeBack, type Connection, type Stage } from "./run.ts";

/** The names Stripe gives these permissions in the address of the page that makes a key, so they are ticked when it opens. */
export const keyPage = (test = false) => `https://dashboard.stripe.com/${test ? "test/" : ""}apikeys/create?name=FrondSight&${RIGHTS.map((right, index) => `permissions%5B${index}%5D=rak_${right.id}`).join("&")}`;

/** Why this is not the key that is needed, or null when it looks like one. */
export function notAReadingKey(key: string): string | null {
  if (/^rk_(live|test)_[A-Za-z0-9_]{10,250}$/.test(key)) return null;
  if (/^sk_/.test(key)) return "This key can do anything in your Stripe account, also move money. Make a restricted one that can only read, with the button above. It starts with rk_.";
  if (/^pk_/.test(key)) return "This is the publishable key, which only starts a checkout. The one that can read starts with rk_.";
  if (/^whsec_/.test(key)) return "This is the signing secret of a webhook. The key that can read starts with rk_.";
  return /^rk_/.test(key) ? "This key is not complete. Copy all of it, from rk_ to the end." : "This is not a key from Stripe. The one that is needed starts with rk_.";
}

/** Takes back what the key brought. Payments stay unless `all` is given, and subscriptions always go: nobody would say any more when one ends. */
async function forget(db: Queryable, siteId: string, all: boolean) {
  // Those that also stand in a database of yours count from there again, so all of its rows are looked at once more.
  await readPayersAgain(db, siteId);
  await dropEvents(db, `site_id = $1 and source = 'stripe'${all ? "" : " and starts_with(dedupe_key, 'st:sub_')"}`, [siteId]);
  const ids = (await db.query("select id from frondsight.subscriptions where site_id = $1 and source = 'stripe'", [siteId])).rows.map(row => row.id as string);
  for (let at = 0; at < ids.length; at += 1_000) await dropSubscriptions(db, siteId, ids.slice(at, at + 1_000));
  if (!all) return;
  const { rows } = await db.query(`delete from frondsight.stripe_customers where site_id = $1 and ${OURS} and customer_id !~ '^(polar:|paddle:|dodo:|creem:|wc_|shopify_)' returning customer_id, ${sizeOf("stripe_customers")} as bytes`, [siteId]);
  tallyRoom(db, -rows.reduce((sum, row) => sum + row.bytes, 0));
  await dropGuests(db, siteId, rows.map(row => row.customer_id));
  await takenOut(db, siteId);
}

/** On a hosted install, whoever comes second is told so at once, instead of waiting for the first with a connection to the database in hand. */
async function alone<T>(siteId: string, work: () => Promise<T>): Promise<T> {
  if (!hosted()) return work();
  const done = await withLease(`stripe-key:${siteId}`, async () => ({ said: await work() }));
  if (!done) throw new Error("This connection to Stripe is being changed right now. Try again in a moment.");
  return done.said;
}
/** How long somebody waits for the answer whether a key is good. */
const PATIENCE = 20_000;

/** Tries what the key can read, and keeps it. What it brings in is read afterwards, by readStripe. When the payments that are here belong to another account, nothing changes, and it gives back what to ask. `old` is the answer. With `dry` it stops before the first change. `by` is the member who did it, or whose key did. */
export async function connectStripe(siteId: string, given: string, client?: (key: string) => StripeClient, old?: Old, dry = false, by: string | null = null): Promise<Others | undefined> {
  const key = given.trim(), wrong = notAReadingKey(key), site = wrong ? undefined : await siteById(siteId, true);
  if (wrong) throw new Error(wrong);
  if (!site) throw new Error("This site no longer exists.");
  if (hosted()) {
    // A full month may still connect. The read says itself that it waits.
    const no = await refusal(site, "payments");
    if (no && no.reason !== "full") throw new Error(no.text);
    if (!limits.connect.allow(limitKey(site))) throw new Wrong("busy", "Too many tries. Wait a minute and try again.");
  }
  return alone(siteId, () => connect(site, key, (client ?? (key => stripeClient(key, undefined, hosted() ? performance.now() + PATIENCE : Infinity)))(key), old, dry, by));
}

/** What a person reads when Stripe could not say something about a key. */
const failed = (error: unknown) => (error instanceof Error ? new Error(hosted() && error instanceof StripeProblem && (!error.status || error.status === 429 || error.status >= 500) ? `${error.message} Try again in a moment.` : error.message) : error);
/** Whether the account of a key has a payment that is here already. */
async function knows(stripe: StripeClient, key: string): Promise<boolean> {
  const [id] = key.slice(3).split("/"), [path, params] = id.startsWith("in_") ? [`/v1/invoices/${id}`] : id.startsWith("cs_") ? [`/v1/checkout/sessions/${id}`] : id.startsWith("pi_") ? ["/v1/charges", { payment_intent: id, limit: "1" }] : [`/v1/charges/${id}`];
  try { const found = await stripe.get(path, params); return !params || listOf(found?.data).length > 0; }
  catch (error) { if (error instanceof StripeProblem && (error.status === 404 || error.reason === "resource_missing")) return false; throw failed(error); }
}

async function connect(site: Site, key: string, stripe: StripeClient, old: Old | undefined, dry: boolean, by: string | null): Promise<Others | undefined> {
  const siteId = site.id, test = key.startsWith("rk_test_");
  const before = await one<Connection>("select * from frondsight.stripe_connections where site_id = $1", [siteId]);
  if (test && !before?.test && (before || await one("select 1 from frondsight.events where site_id = $1 and source = 'stripe' limit 1", [siteId])))
    throw new Error("This key is for a sandbox, and this site already has real payments. Add another site for trying things out, and paste it there.");

  const missing: string[] = [];
  // What can be bought is asked for in full, because whoever connects one account to two sites chooses from it right away.
  const tries = await Promise.allSettled(RIGHTS.map(right => stripe.get(right.path, right.path === "/v1/products" ? { limit: "100", active: "true" } : { limit: "1" })));
  for (const [index, result] of tries.entries()) {
    if (result.status === "fulfilled") continue;
    const error = result.reason;
    if (error instanceof StripeProblem && error.status === 401) throw new Error("Stripe does not know this key. Check that you copied all of it.");
    if (!(error instanceof StripeProblem) || error.status !== 403 || !error.reason) throw failed(error);
    missing.push(RIGHTS[index].id);
  }
  // A customer only tells what your own system wrote on it. Without that, the subscription or the checkout has to say whose it is. And without disputes, lost ones stay in the revenue.
  const needed = RIGHTS.filter(right => missing.includes(right.id) && !SPARE.includes(right.id)).map(right => right.name);
  if (needed.length) throw new Error(`The key may not read ${new Intl.ListFormat("en-GB").format(needed)} yet. Open it in Stripe, set ${needed.length === 1 ? "that" : "those"} to Read, and connect again with the same key.`);

  const products = tries[RIGHTS.findIndex(right => right.id === "product_read")], sold = (products.status === "fulfilled" && newlySold({}, onOffer(listOf(products.value?.data), site.privacy_guard))) || {};
  // A new key for the same account goes on where the old one stopped. One for another account starts at the beginning, and a person says what becomes of the payments before that.
  // Stripe does not say whose a key is. A payment that is here gives it away, and where none is, a product: whoever chose some that nobody has bought yet does not lose that choice with the next key.
  const held = await lastPaid(siteId, "stripe"), ours = (!before || before.test === test) && (held.length ? await knowsOne(held, ({ key }) => knows(stripe, key)) : !!before && Object.keys(sold).some(id => id.startsWith("prod_") && Object.hasOwn(before.sold, id)));
  const same = !!before && ours, others = held.length > 0 && !ours && !test && !before?.test, drop = others && old === "drop";
  if (others && (!old || dry)) return { others: await paidSoFar(siteId, "stripe"), mixes: false };
  if (dry) return;
  // What it could not read before is read now, and with that comes everything after it.
  const more = same && before!.without.some(right => !missing.includes(right));
  await storing(site, async db => {
    // Whoever reads or stores a payment holds this row first, and everything else after it. In another order they would wait for each other.
    const now = (await db.query("select * from frondsight.stripe_connections where site_id = $1 for update", [siteId])).rows[0] as Connection | undefined;
    if (now && !same) takeBack(db, now);
    // Nobody would say any more when a subscription of the former account ends. What a sandbox brought goes as a whole.
    if (now ? !same : drop) await forget(db, siteId, !!now?.test || drop);
    // What Dodo took through this account counts there from now on, so its payments are looked at once more and leave.
    if (!now) await db.query("update frondsight.payment_connections set again_at = now(), asked_at = null, counts = counts - 'next' where site_id = $1 and provider = 'dodo'", [siteId]);
    await db.query(
      `insert into frondsight.stripe_connections as c (site_id, key_enc, key_end, test, without, stage, heard_at, again_at, sold, created_by) values ($1, $2, $3, $4, $5, $6, $7, null, $8, $9)
       on conflict (site_id) do update set key_enc = excluded.key_enc, key_end = excluded.key_end, test = excluded.test, without = excluded.without, created_by = excluded.created_by, connected_at = greatest(excluded.connected_at, c.connected_at + interval '1 millisecond'), asked_at = null, error = null
         ${same ? `, sold = c.sold || excluded.sold, counts = c.counts - '{failed,tried,told}'::text[]${more ? ", again_at = excluded.heard_at" : ""}` : ", stage = excluded.stage, after_id = null, since = null, counts = '{}', heard_at = excluded.heard_at, heard = '{}', ok_at = null, full_at = null, again_at = null, chosen = null, sold = excluded.sold"}`,
      [siteId, encrypt(key), key.slice(-4), test, missing, STAGES[0], new Date(stripe.now()), JSON.stringify(sold), by]);
  }, { slow: true, together: true });
  if (!same) forgetKept(siteId);
  if (!before) await runSoon(PAYMENTS, siteId);
}

/** Payments stay, except the ones from a sandbox. */
export async function disconnectStripe(siteId: string): Promise<void> {
  const site = await siteById(siteId, true);
  if (site) await alone(siteId, () => storing(site, async db => {
    const link = (await db.query("delete from frondsight.stripe_connections where site_id = $1 returning *", [siteId])).rows[0] as Connection | undefined;
    // What was left out counts as refused until the same payments are read again, and that needs a key.
    if (link) { takeBack(db, link); await forget(db, siteId, link.test); }
  }, { slow: true, together: true }));
  forgetKept(siteId);
}

/** Keeps the secret of the webhook, or takes it away. What was heard so far came from the former endpoint. */
export async function saveStripeSecret(siteId: string, secret: string | null): Promise<void> {
  if (secret && !secret.startsWith("whsec_")) throw new Error("The signing secret starts with whsec_. Copy it from the webhook in Stripe.");
  await sql("update frondsight.sites set stripe_secret_enc = $2 where id = $1", [siteId, secret ? encrypt(secret) : null]);
  await sql("delete from frondsight.signals where site_id = $1 and kind like 'stripe%'", [siteId]);
  forgetSite(siteId);
}

/** How the webhook is doing: the secret cannot be read any more, Stripe sends a format without amounts, payments arrive, only test payments do, or nothing has come in the last seven days. */
export interface StripeHook { state: "none" | "broken" | "thin" | "works" | "tested" | "silent"; at: Date | null; /** Test payments arrive too. They never count. */ tests: boolean }
export async function stripeHook({ id, stripe_secret_enc: saved }: Pick<Site, "id" | "stripe_secret_enc">): Promise<StripeHook> {
  if (!saved || !decrypt(saved)) return { state: saved ? "broken" : "none", at: null, tests: false };
  const [[live], [test], [thin]] = await Promise.all([signals(id, "stripe_live"), signals(id, "stripe_test"), signals(id, "stripe_thin")]), tests = !!test;
  if (thin && ![live, test].some(other => other && other.last_at > thin.last_at)) return { state: "thin", at: thin.last_at, tests };
  return { state: live ? "works" : test ? "tested" : "silent", at: (live ?? test)?.last_at ?? null, tests };
}

export interface StripeState {
  key: string; test: boolean; stage: Connection["stage"]; /** All of it was here before, and is only read once more. */ again: boolean; /** How many of each list are here so far. */ counts: Partial<Record<Stage, number>>; asked_at: Date | null; ok_at: Date | null; error: string | null; without: string[];
  payments: number; refunds: number; /** Payments that are orders of a shop and count there, by the shop. */ orders: Partial<Record<Other, number>>; /** The ones that run, and the ones that are over. */ subscriptions: number; ended: number; /** The one with the most payments first. */ currencies: string[];
  /** Only on a hosted install. `error` says why the workspace takes nothing in for now. Stripe is not to blame, and the read goes on where it stopped once there is room again. */ stopped: boolean; /** It is read as soon as its turn comes. */ waiting: boolean; /** Payments that found no room any more, so the sums have holes. */ left: number;
  /** Which products count here, as far as there is something to choose. */ choice: Choice | null; /** The member who gave the key, as far as it was kept. */ by: string | null;
}
/**
 * Which messages a webhook without a key does not send, although payments came in that belong to them. One that was set up
 * before anybody asked for these goes on, and still counts every invoice and every checkout.
 */
export async function missedEvents(siteId: string): Promise<string[]> {
  const { paid, loose, heard } = (await one<{ paid: boolean; loose: boolean; heard: string[] }>(
    `select bool_or(true) is true as paid, bool_or(e.name = 'invoice_paid' and (e.props ->> 'payment' is null or e.props ? 'guess')) is true as loose,
       array(select detail from frondsight.signals where site_id = $1 and kind = 'stripe_live' and last_at > now() - interval '7 days') as heard
     from frondsight.events e where e.site_id = $1 and e.source = 'stripe' and e.name in ('invoice_paid', 'checkout_paid') and e.ts between now() - interval '7 days' and now() - interval '10 minutes'`, [siteId]))!;
  // An older version of Stripe's interface names the payment on the invoice itself.
  return [...(paid ? ["payment_intent.succeeded"] : []), ...(loose ? ["invoice_payment.paid"] : [])].filter(type => !heard.includes(type));
}

export async function stripeState(siteId: string): Promise<StripeState | undefined> {
  const row = await one<Omit<StripeState, "counts" | "again" | "stopped" | "left" | "choice"> & Pick<Connection, "counts" | "sold" | "chosen" | "again_at">>(
    `select c.key_end as key, c.test, c.stage, c.counts, c.asked_at, c.asked_at is null as waiting, c.ok_at, c.error, c.without, c.sold, c.chosen, c.again_at, c.created_by as by, coalesce(p.n, 0)::int as payments, coalesce(p.currencies, '{}') as currencies,
       (select count(*)::int from frondsight.events e where e.site_id = c.site_id and e.source = 'stripe' and e.name = 'refund') as refunds,
       (select coalesce(jsonb_object_agg(o.source, o.n), '{}') from (select e.source, count(*)::int as n from frondsight.events e where e.site_id = c.site_id and e.props ->> 'charge' is not null and e.source in ('woocommerce', 'shopify') and e.revenue > 0 and ${NAMED} group by e.source) o) as orders,
       (select count(*)::int from frondsight.subscriptions s where s.site_id = c.site_id and s.source = 'stripe' and s.status <> 'ended') as subscriptions, (select count(*)::int from frondsight.subscriptions s where s.site_id = c.site_id and s.source = 'stripe' and s.status = 'ended') as ended
     from frondsight.stripe_connections c left join lateral (
       select sum(n) as n, array_agg(currency order by n desc, currency) as currencies from (
         select currency, count(*) as n from frondsight.events e where e.site_id = c.site_id and e.source = 'stripe' and e.revenue > 0 group by currency) x) p on true
     where c.site_id = $1`, [siteId]);
  if (!row) return undefined;
  const { sold, chosen, again_at, ...found } = row, { left, changed, failed, told, more, again, tried, chose, ...counts } = found.counts, site = hosted() ? await siteById(siteId) : undefined, no = site && await refusal(site, "payments");
  // Why nothing is taken in is asked anew, so nobody reads that a month is full when it no longer is. Only what failed counts as a failure.
  return { ...found, counts, again: !!again && !!found.stage, error: no?.text ?? (site && !failed ? null : found.error), stopped: !!no, left: Object.values(left ?? {}).flatMap(days => Object.values(days ?? {})).reduce((sum, count) => sum + count, 0), choice: choiceOf({ sold, chosen, again_at, counts: { chose } }, true) };
}
