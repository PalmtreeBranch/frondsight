import { one, tx, type Queryable } from "../core/db.ts";
import { encrypt } from "../core/secret.ts";
import { RIGHTS, stripeClient, StripeProblem, type StripeClient } from "./client.ts";
import { STAGES, type Connection } from "./run.ts";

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
  await db.query(`delete from frondsight.events where site_id = $1 and source = 'stripe'${all ? "" : " and starts_with(dedupe_key, 'st:sub_')"}`, [siteId]);
  await db.query("delete from frondsight.subscriptions where site_id = $1 and source = 'stripe'", [siteId]);
  // Those that also stand in a database of yours count from there again, so all of its rows are looked at once more.
  await db.query("update frondsight.source_cursors c set cursor_ts = null from frondsight.sources s where s.id = c.source_id and s.site_id = $1 and c.stream in (select name #>> '{}' from jsonb_path_query(s.mapping, '$.subscriptions[*].name') name)", [siteId]);
  if (all) await db.query("delete from frondsight.stripe_customers where site_id = $1 and made_by is null", [siteId]);
}

/** Tries what the key can read, and keeps it. What it brings in is read afterwards, by readStripe. */
export async function connectStripe(siteId: string, given: string, client: (key: string) => StripeClient = stripeClient): Promise<void> {
  const key = given.trim(), wrong = notAReadingKey(key), test = key.startsWith("rk_test_");
  if (wrong) throw new Error(wrong);
  const before = await one<Connection>("select * from frondsight.stripe_connections where site_id = $1", [siteId]);
  if (test && !before?.test && (before || await one("select 1 from frondsight.events where site_id = $1 and source = 'stripe' limit 1", [siteId])))
    throw new Error("This key is for a sandbox, and this site already has real payments. Add another site for trying things out, and paste it there.");

  const stripe = client(key), missing: string[] = [];
  const tries = await Promise.allSettled(RIGHTS.map(right => stripe.get(right.path, { limit: "1" })));
  for (const [index, result] of tries.entries()) {
    if (result.status === "fulfilled") continue;
    const error = result.reason;
    if (error instanceof StripeProblem && error.status === 401) throw new Error("Stripe does not know this key. Check that you copied all of it.");
    if (!(error instanceof StripeProblem) || error.status !== 403 || !error.reason) throw error instanceof Error ? new Error(error.message) : error;
    missing.push(RIGHTS[index].id);
  }
  // A customer only tells what your own system wrote on it. Without that, the subscription or the checkout has to say whose it is.
  const needed = RIGHTS.filter(right => missing.includes(right.id) && right.id !== "customer_read").map(right => right.name);
  if (needed.length) throw new Error(`The key may not read ${new Intl.ListFormat("en").format(needed)} yet. Open it in Stripe, set ${needed.length === 1 ? "that" : "those"} to Read, and connect again with the same key.`);

  // A new key for the same account goes on where the old one stopped. One for another account starts at the beginning.
  const seen = before && !before.stage && before.test === test ? await one<{ key: string }>("select dedupe_key as key from frondsight.events where site_id = $1 and source = 'stripe' and starts_with(dedupe_key, 'st:in_') and dedupe_key not like '%/%' order by ts desc limit 1", [siteId]) : undefined;
  const same = seen ? await stripe.get(`/v1/invoices/${seen.key.slice(3)}`).then(() => true, () => false) : false;
  await tx(async db => {
    if (before?.test && !test) await forget(db, siteId, true);
    await db.query(
      `insert into frondsight.stripe_connections as c (site_id, key_enc, key_end, test, without, stage, heard_at) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (site_id) do update set key_enc = excluded.key_enc, key_end = excluded.key_end, test = excluded.test, without = excluded.without, connected_at = greatest(excluded.connected_at, c.connected_at + interval '1 millisecond'), asked_at = null, error = null
         ${same ? "" : ", stage = excluded.stage, after_id = null, since = null, counts = '{}', heard_at = excluded.heard_at, heard = '{}', ok_at = null"}`,
      [siteId, encrypt(key), key.slice(-4), test, missing, STAGES[0], new Date(stripe.now())]);
  }, { slow: true });
}

/** Payments stay, except the ones from a sandbox. */
export async function disconnectStripe(siteId: string): Promise<void> {
  await tx(async db => {
    const link = (await db.query("delete from frondsight.stripe_connections where site_id = $1 returning test", [siteId])).rows[0];
    if (link) await forget(db, siteId, link.test);
  }, { slow: true });
}

export interface StripeState {
  key: string; test: boolean; stage: Connection["stage"]; counts: Connection["counts"]; asked_at: Date | null; ok_at: Date | null; error: string | null; without: string[];
  payments: number; refunds: number; /** Payments of which nobody knows whose they are. */ alone: number; /** The ones that run, and the ones that are over. */ subscriptions: number; ended: number; /** The one with the most payments first. */ currencies: string[];
}
export async function stripeState(siteId: string): Promise<StripeState | undefined> {
  return one<StripeState>(
    `select c.key_end as key, c.test, c.stage, c.counts, c.asked_at, c.ok_at, c.error, c.without, coalesce(p.n, 0)::int as payments, coalesce(p.alone, 0)::int as alone, coalesce(p.currencies, '{}') as currencies,
       (select count(*)::int from frondsight.events e where e.site_id = c.site_id and e.source = 'stripe' and e.name = 'refund') as refunds,
       (select count(*)::int from frondsight.subscriptions s where s.site_id = c.site_id and s.source = 'stripe' and s.status <> 'ended') as subscriptions, (select count(*)::int from frondsight.subscriptions s where s.site_id = c.site_id and s.source = 'stripe' and s.status = 'ended') as ended
     from frondsight.stripe_connections c left join lateral (
       select sum(n) as n, sum(alone) as alone, array_agg(currency order by n desc) as currencies from (
         select currency, count(*) as n, count(*) filter (where account_id is null) as alone from frondsight.events e where e.site_id = c.site_id and e.source = 'stripe' and e.revenue > 0 group by currency) x) p on true
     where c.site_id = $1`, [siteId]);
}
