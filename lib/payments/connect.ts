/** Connecting a company that takes payments, other than Stripe: the key is tried, kept encrypted, and what it brings is read in the background. */
import { isPublic } from "../checks.ts";
import { runSoon } from "../chores/soon.ts";
import { one, sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { forgetKept } from "../core/kept.ts";
import { onlyOutside } from "../core/outside.ts";
import { decrypt, encrypt, randomToken } from "../core/secret.ts";
import { siteById, type Site } from "../core/sites.ts";
import { dropEvents } from "../ingest/event.ts";
import { limitKey, limits } from "../ingest/ratelimit.ts";
import { dropSubscriptions } from "../ingest/subscriptions.ts";
import { refusal, sizeOf, storing, tallyRoom } from "../usage/meter.ts";
import { providerBy } from "./all.ts";
import { askAgain, holdStripe, NAMED, staysHere } from "./charge.ts";
import { customerOf, nameFor, numberOf } from "./common.ts";
import { knowsOne, lastPaid, paidSoFar, type Old, type Others } from "./held.ts";
import { fromProvider, PAYMENTS } from "./names.ts";
import { Wrong } from "../reports/wrong.ts";
import { readPayersAgain } from "../sync/again.ts";
import { dropGuests, OURS } from "./owner.ts";
import { choiceOf, newlySold, type Choice, type Chosen, type Sold } from "./sold.ts";
import { takenOut } from "./twice.ts";
import type { Link, Made, Other, PaymentProvider } from "./types.ts";
import { shopAt } from "./woocommerce.ts";

/** What is remembered beside the place: which shop it is, our web address over there, how it went, and what came in. */
export interface Counts { shop?: string; hook?: string; /** Refused or silent so many times in a row. */ failed?: number; /** Not before then. */ next?: string; /** How far the past of subscriptions is put together. */ settled?: string; messages?: number; left?: number; /** When everything was begun to be asked for once more, in milliseconds. */ again?: number; /** Where what is new goes on in the meantime, and when it was asked for last. */ news?: string; fresh?: number;
  /** When a round began that is not through yet, in milliseconds. It goes on with the next turn. */ more?: number; /** When the last one was through, in milliseconds. */ whole?: number; /** Somebody looks right now, so the newest payments are enough for this time. */ look?: boolean; /** Somebody chose which products count, and what came before is put right the next time that everything is read. */ chose?: boolean }
export interface Connection {
  id: string; site_id: string; provider: Other; name: string | null; key_enc: string | null; key_end: string | null; key_until: Date | null; secret_enc: string | null; settings: Record<string, string>; test: boolean;
  connected_at: Date; asked_at: Date | null; ok_at: Date | null; error: string | null; without: string[]; /** `past` while everything since the first day is read, `settle` while the past of subscriptions is put together, null after that. */ stage: "past" | "settle" | null;
  after_id: string | null; since: Date | null; counts: Counts; heard_at: Date; heard: string[]; /** When everything is asked for once more. */ again_at: Date | null; /** Which products count here. Null when all of them do. */ chosen: Chosen | null; sold: Sold; /** The member who gave the key. */ created_by: string | null;
}
export const connections = (siteId: string) => sql<Connection>("select * from frondsight.payment_connections where site_id = $1 order by connected_at", [siteId]);
export const connection = (siteId: string, provider: Other) => one<Connection>("select * from frondsight.payment_connections where site_id = $1 and provider = $2", [siteId, provider]);

/** The keys of a connection, open. Null when they cannot be read any more, because APP_SECRET is another one. */
export function linkOf({ key_enc, secret_enc, settings, test }: Pick<Connection, "key_enc" | "secret_enc" | "settings" | "test">): Link | null {
  const key = key_enc && decrypt(key_enc);
  return key ? { key, secret: secret_enc && decrypt(secret_enc), settings, test } : null;
}
/** Where a provider sends its messages. */
export const hookAddress = (origin: string, siteId: string, provider: Other) => `${origin}/api/payments/${encodeURIComponent(siteId)}/${provider}`;

/** Subscriptions go, because nobody would say any more when one ends. Payments stay, unless `all` is given: they were only for trying out, or somebody wants them out. */
async function forget(db: Queryable, siteId: string, provider: Other, all: boolean) {
  const ids = (await db.query("select id from frondsight.subscriptions where site_id = $1 and source = $2", [siteId, provider])).rows.map(row => row.id as string);
  for (let at = 0; at < ids.length; at += 1_000) await dropSubscriptions(db, siteId, ids.slice(at, at + 1_000));
  if (!all) return;
  // What a shop took through a Stripe account of its own made way at Stripe. Now it counts there again.
  if ((await db.query("select 1 from frondsight.events where site_id = $1 and source = $2 and props ->> 'charge' is not null limit 1", [siteId, provider])).rowCount) await askAgain(db, siteId);
  await dropEvents(db, "site_id = $1 and source = $2", [siteId, provider]);
  const { rows } = await db.query(`delete from frondsight.stripe_customers where site_id = $1 and ${OURS} and starts_with(customer_id, $2) returning customer_id, ${sizeOf("stripe_customers")} as bytes`, [siteId, customerOf(provider, "")]);
  tallyRoom(db, -rows.reduce((sum, row) => sum + row.bytes, 0));
  await dropGuests(db, siteId, rows.map(row => row.customer_id));
  await takenOut(db, siteId);
}
const known = (id: unknown): PaymentProvider => { const provider = providerBy(id); if (!provider) throw new Error("There is no payment provider by that name."); return provider; };
/** A shop of this kind alone stands where somebody says it does. All others are asked at the address of their company. Whoever may not name an address in the own network of an install is told so here. */
export async function staysOut(id: string, shop: unknown): Promise<void> {
  const at = id === "woocommerce" && typeof shop === "string" && shopAt(shop.slice(0, 500));
  if (at) await onlyOutside(new URL(at).hostname);
}
/** How long somebody waits for the answer whether a key is good. */
const PATIENCE = 20_000;

/** Takes our web address away over there. Whoever cannot be reached sends to an address that says no from now on. */
async function unhook(provider: PaymentProvider, row: Connection | undefined) {
  const link = row?.counts.hook && linkOf(row);
  if (link) await provider.hook.drop?.(link, row.counts.hook!).catch(() => {});
}

/**
 * Tries a key and keeps it. What it brings in is read afterwards, by `readProviders`. `origin` is the address of this install.
 * When the payments that are here belong to another account, nothing changes, and it gives back what to ask. `old` is the answer.
 * `by` is the member who did it, or whose key did. With `dry` it stops before the first change, and still says when
 * the payments belong to another account.
 */
export async function connectProvider(siteId: string, id: unknown, given: Record<string, unknown>, by: string | null, origin: string, old?: Old, dry = false): Promise<Others | undefined> {
  const provider = known(id), site = await siteById(siteId, true), typed = Object.fromEntries(provider.fields.map(({ name }) => [name, String(given[name] ?? "").trim().slice(0, 500)])), wrong = provider.wrong(typed);
  if (wrong) throw new Error(wrong);
  if (!site) throw new Error("This site no longer exists.");
  if (hosted()) {
    // A full month may still connect. The read says itself that it waits.
    const no = await refusal(site, "payments");
    if (no && no.reason !== "full") throw new Error(no.text);
    if (!limits.connect.allow(limitKey(site))) throw new Wrong("busy", "Too many tries. Wait a minute and try again.");
  }
  const end = AbortSignal.timeout(PATIENCE), late = (error: unknown): never => { throw end.aborted ? new Error(`${provider.name} did not answer in time. Try again in a moment.`) : error; }, checked = await provider.check(typed, { signal: end }).catch(late);
  const { link } = checked, before = await connection(site.id, provider.id);
  if (link.test && !before?.test && (before || await one("select 1 from frondsight.events where site_id = $1 and source = $2 limit 1", [site.id, provider.id])))
    throw new Error("This key is for a sandbox, and this site already has real payments. Add another site for trying things out, and paste it there.");
  // A new key for the same account goes on where the old one stopped. One for another account starts at the beginning, and a person says what becomes of the payments before that.
  const held = await lastPaid(site.id, provider.id), named = !!before && !!checked.shop && before.counts.shop === checked.shop, ours = (!before || before.test === link.test) && (named || (held.length > 0 && await knowsOne(held, ({ key, at }) => provider.knows(link, { id: numberOf(provider.id, key), at }, { signal: end })).catch(late)));
  const same = !!before && ours, others = held.length > 0 && !ours && !link.test && !before?.test, drop = others && old === "drop", out = isPublic(origin);
  if (others && old === "keep" && provider.mixes) throw new Error(`Every shop with ${provider.name} counts its orders from one, so the payments of two shops cannot stand side by side here. Take the old ones out, or add another site for this shop.`);
  if (others && (!old || dry)) return { others: await paidSoFar(site.id, provider.id), mixes: !!provider.mixes };
  if (dry) return;
  await unhook(provider, before);
  let made: Made | undefined;
  // Payments are read with the key as well, so a web address that could not be made is no reason to refuse it.
  if (provider.hook.make && (out || provider.hook.queue)) made = await provider.hook.make(link, out ? hookAddress(origin, site.id, provider.id) : null).catch(() => undefined);
  const secret = made?.secret ?? link.secret ?? (provider.hook.ours ? (before?.secret_enc && decrypt(before.secret_enc)) || randomToken() : null), shop = checked.shop ?? made?.shop, counts: Counts = { ...(shop ? { shop } : {}), ...(made ? { hook: made.id } : {}) };
  // What the old key could not read is missing here, back to the first day.
  const more = same && before.without.some(text => !checked.without.includes(text)), sold = (provider.names && newlySold({}, checked.brands.map(({ id, name }) => ({ id, name: nameFor(name, site.privacy_guard) })))) || {};
  await storing(site, async db => {
    // Whoever stores an order holds Stripe first, and the connection of the shop last.
    await holdStripe(db, site.id);
    const now = (await db.query("select * from frondsight.payment_connections where site_id = $1 and provider = $2 for update", [site.id, provider.id])).rows[0] as Connection | undefined;
    // A table of yours can say what it calls its subscriptions and customers. What that means changes with who is connected.
    if (!now || !same) await readPayersAgain(db, site.id);
    if (now ? !same : drop) await forget(db, site.id, provider.id, !!now?.test || drop);
    await db.query(
      `insert into frondsight.payment_connections as c (site_id, provider, name, key_enc, key_end, key_until, secret_enc, settings, test, without, stage, counts, created_by, connected_at, again_at, sold) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'past', $11, $12, date_trunc('milliseconds', now()), null, $13)
       on conflict (site_id, provider) do update set name = excluded.name, key_enc = excluded.key_enc, key_end = excluded.key_end, key_until = excluded.key_until, settings = excluded.settings, test = excluded.test, without = excluded.without, created_by = excluded.created_by,
         connected_at = greatest(date_trunc('milliseconds', now()), c.connected_at + interval '1 millisecond'), asked_at = null, error = null,
         ${same ? "secret_enc = coalesce(excluded.secret_enc, c.secret_enc), counts = (c.counts - 'failed' - 'next' - 'hook') || excluded.counts, sold = c.sold || excluded.sold" : "secret_enc = excluded.secret_enc, counts = excluded.counts, stage = 'past', after_id = null, since = null, ok_at = null, heard = '{}', again_at = null, chosen = null, sold = excluded.sold"}${more ? ", again_at = $14" : ""}`,
      [site.id, provider.id, checked.name, encrypt(link.key), link.key.slice(-4), checked.until, secret ? encrypt(secret) : null, JSON.stringify({ ...link.settings, ...made?.settings }), link.test, checked.without, JSON.stringify(counts), by, JSON.stringify(sold), ...(more ? [new Date()] : [])]);
  }, { slow: true, together: true });
  if (!same) forgetKept(site.id);
  await runSoon(PAYMENTS, site.id);
}

/** Payments stay, except the ones from a sandbox. */
export async function disconnectProvider(siteId: string, id: unknown): Promise<void> {
  const provider = known(id), site = await siteById(siteId, true);
  if (!site) return;
  await unhook(provider, await connection(site.id, provider.id));
  await storing(site, async db => {
    await holdStripe(db, site.id);
    const row = (await db.query("delete from frondsight.payment_connections where site_id = $1 and provider = $2 returning *", [site.id, provider.id])).rows[0] as Connection | undefined;
    // Those that also stand in a database of yours count from there again.
    if (row) { await readPayersAgain(db, site.id); await forget(db, site.id, provider.id, row.test); }
  }, { slow: true, together: true });
  forgetKept(site.id);
}

/** Has it asked as soon as somebody is free, also when it failed and should wait. */
export async function askProviderSoon(siteId: string, id: unknown): Promise<void> {
  const provider = known(id), site = await siteById(siteId, true), no = site && await refusal(site, "payments");
  if (no) throw new Error(no.text);
  if (!(await one("update frondsight.payment_connections set asked_at = null, counts = counts - 'next' - 'look' where site_id = $1 and provider = $2 returning 1", [siteId, provider.id]))) throw new Error(`${provider.name} is not connected any more.`);
  await runSoon(PAYMENTS, siteId);
}

/** What the messages are signed with, pasted by a person. Without one they are turned away. */
export async function saveHookSecret(siteId: string, id: unknown, given: string): Promise<void> {
  const provider = known(id), secret = given.trim();
  if (secret && (secret.length < 8 || secret.length > 300 || /\s/.test(secret))) throw new Error("This does not look like a signing secret. Copy all of it, without spaces.");
  if (provider.hook.ours) throw new Error(`${provider.name} takes the secret that stands here, and gives none of its own.`);
  if (!(await one("update frondsight.payment_connections set secret_enc = $3, heard = '{}', counts = counts - 'messages' where site_id = $1 and provider = $2 returning 1", [siteId, provider.id, secret ? encrypt(secret) : null]))) throw new Error(`${provider.name} is not connected any more.`);
}

export interface ProviderState {
  provider: Other; name: string | null; key: string | null; until: Date | null; test: boolean; /** Everything since the first day comes in for the first time. */ reading: boolean; /** All of it was here before, and is only read once more. */ again: boolean; /** It is asked as soon as its turn comes. */ waiting: boolean; error: string | null; /** The workspace takes nothing in for now, and `error` says why. The provider is not to blame. */ stopped: boolean;
  asked: Date | null; /** Until when everything is known. */ ok: Date | null; without: string[]; payments: number; refunds: number; /** Payments that Stripe tells of as well, since a Stripe account of the shop took the money. They count here. */ charged: number; subscriptions: number; ended: number;
  /** Whether messages can come in: to our own address that we made over there, only when we fetch them because nobody reaches us, with a secret, or not at all. */ hook: "made" | "waits" | "set" | "broken" | "none"; /** The secret to copy, where it is made here. */ secret: string | null; messages: number; heard: Date;
  /** What this account sells, and what of it counts here. Null where there is nothing to choose. */ choice: Choice | null; /** The member who gave the key, as far as they are still there. */ by: string | null;
}
export async function providerStates(site: Site): Promise<ProviderState[]> {
  const rows = await connections(site.id);
  if (!rows.length) return [];
  const [sums, subs, no, stripe] = await Promise.all([
    sql<{ source: Other; payments: number; refunds: number; charged: number }>(`select e.source, count(*) filter (where e.revenue > 0)::int as payments, count(*) filter (where e.name = 'refund')::int as refunds, count(*) filter (where e.revenue > 0 and ${NAMED})::int as charged
        from frondsight.events e where e.site_id = $1 and ${fromProvider("e")} group by e.source`, [site.id]),
    sql<{ source: Other; running: number; ended: number }>("select source, count(*) filter (where status <> 'ended')::int as running, count(*) filter (where status = 'ended')::int as ended from frondsight.subscriptions where site_id = $1 group by source", [site.id]),
    hosted() ? refusal(site, "payments") : undefined, sql("select 1 from frondsight.stripe_connections where site_id = $1", [site.id]).then(rows => ({ key: rows.length > 0, webhook: !!site.stripe_secret_enc })),
  ]);
  return rows.map(row => {
    const sum = sums.find(item => item.source === row.provider), sub = subs.find(item => item.source === row.provider), secret = row.secret_enc && decrypt(row.secret_enc);
    return {
      provider: row.provider, name: row.name, key: row.key_end, until: row.key_until, test: row.test, reading: row.stage !== null && row.counts.again === undefined, again: row.stage !== null && row.counts.again !== undefined, waiting: row.asked_at === null, error: no?.text ?? row.error, stopped: !!no, asked: row.asked_at, ok: row.ok_at, without: row.without,
      payments: sum?.payments ?? 0, refunds: sum?.refunds ?? 0, charged: (staysHere(row.provider, stripe) && sum?.charged) || 0, subscriptions: sub?.running ?? 0, ended: sub?.ended ?? 0,
      hook: row.secret_enc && !secret ? "broken" : row.settings.queue ? "waits" : row.counts.hook ? "made" : secret ? "set" : "none", secret: providerBy(row.provider)?.hook.ours ? secret : null, messages: row.counts.messages ?? 0, heard: row.heard_at,
      choice: providerBy(row.provider)?.names ? choiceOf(row, false) : null, by: row.created_by,
    };
  });
}
