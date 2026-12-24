/** Rows of your own table of subscriptions, as recurring revenue. */
import { quoteIdent as q, sql, type Queryable } from "../core/db.ts";
import { goneAmong } from "../ingest/erase.ts";
import { touchAccount } from "../ingest/identity.ts";
import { saveSubscription, subscriptionById, type Subscription } from "../ingest/subscriptions.ts";
import { storing } from "../usage/meter.ts";
import type { Read } from "./connection.ts";
import { lineKey, type Line } from "./mapping.ts";
import { subscriptionReader, type SubscriptionRow } from "./readers.ts";
import { hold, linkPayers, markOf, turn, type Reading, type Source } from "./reading.ts";
import { columnTypes, condition, idOf, relationOf, short } from "./rows.ts";

/** One that is in Stripe too goes by its name there, so that it can never count twice. */
const keyOf = (line: string, row: { id: string; stripe: string | null }) => (row.stripe ? `st:${row.stripe}` : line + row.id);

interface Stored { id: string; source: Subscription["source"]; account: string | null; customer: string | null; status: Subscription["status"]; started: Date; trial: Date | null; ended: Date | null; line: string | null; told: string | null; /** The last thing that is known to have happened to it. */ last: Date | null }
const storedAmong = async (db: Queryable, siteId: string, ids: string[]) => new Map((await db.query(
  `select id, source, account_id as account, customer_id as customer, status, started_at as started, trial_ends_at as trial, ended_at as ended, line, told, (select max(c.at) from frondsight.subscription_changes c where c.site_id = s.site_id and c.subscription_id = s.id and c.how <> 'planned') as last
   from frondsight.subscriptions s where site_id = $1 and id = any($2) order by id for update`, [siteId, ids])).rows.map((row: Stored) => [row.id, row]));

const runs = (row: SubscriptionRow) => !!row.sub && row.sub.status !== "ended";
/** Some tables have a row for every period, or for every try. The one that runs says how it is, and after that the newest. */
const newer = (a: SubscriptionRow, b: SubscriptionRow) => (runs(a) !== runs(b) ? runs(a) : (a.sub?.startedAt.getTime() ?? 0) > (b.sub?.startedAt.getTime() ?? 0));

/** What a row said, when it was last changed, and which row it was. */
const tellOf = (row: SubscriptionRow) => `${markOf(row.id).slice(0, 12)}|${row.touched?.toISOString() ?? ""}|${markOf([row.account, row.customer, row.sub])}`;
const partsOf = (told: string | null) => { const [row = null, touched = null] = told?.split("|") ?? []; return { row, touched }; };

export async function syncSubscriptions(reading: Reading, line: Line<"subscriptions">) {
  const { reader, site, source, warnings } = reading, { stream } = line, types = await columnTypes(reader, stream.table), { select, read } = subscriptionReader(site, stream, types, warnings), prefix = lineKey(source.id, stream.name);
  for await (const page of turn(reading, line, types, select)) {
    const now = new Date(), unique = new Map<string, SubscriptionRow>();
    let several = false;
    for (const raw of page.rows) {
      const row = read(raw, now);
      if (!row) continue;
      const key = keyOf(prefix, row), other = unique.get(key);
      if (other) several = true;
      if (!other || newer(row, other)) unique.set(key, row);
    }
    reading.news.subscriptions += await page.store(async db => {
      const ids = [...unique.keys()].sort(), found = [...unique.values()], gone = await goneAmong(db, site.id, { account: found.map(row => row.account), customer: found.map(row => row.customer) }), stored = await storedAmong(db, site.id, ids), pairs: [string, string][] = [];
      let saved = 0;
      for (const id of ids) {
        const row = unique.get(id)!, old = stored.get(id), customer = row.customer ?? (old?.source === "stripe" ? old.customer : null);
        if (gone("account", row.account) || gone("customer", customer)) continue;
        if (customer && row.account) pairs.push([customer, row.account]);
        // Stripe tells it better. Your table only says whose it is.
        if (old?.source === "stripe") { if (row.account && !old.account && !customer) await give(db, site.id, id, row.account); continue; }
        const told = tellOf(row), before = partsOf(old?.told ?? null);
        if (old?.told === told) continue;
        if (before.row && before.row !== partsOf(told).row && !beats(row, old!)) { several = true; continue; }
        if (await save(db, reading, id, row, old, before.touched, now)) { await db.query("update frondsight.subscriptions set line = $3, told = $4 where site_id = $1 and id = $2", [site.id, id, prefix, told]); saved++; }
        else if (row.sub) warnings.add(`${stream.name}: some subscriptions are over, and nothing says since when. They are left out.`);
      }
      await linkPayers(db, reading, line, pairs);
      return saved;
    });
    if (several) warnings.add(`${stream.name}: several rows name the same subscription in Stripe. The one that runs counts, or else the newest.`);
  }
  await endGone(reading, line);
}

const beats = (row: SubscriptionRow, old: Stored) => (runs(row) !== (old.status !== "ended") ? runs(row) : !!row.sub && row.sub.startedAt > old.started);
const give = (db: Queryable, siteId: string, id: string, account: string) => db.query("with s as (update frondsight.subscriptions set account_id = $3 where site_id = $1 and id = $2) update frondsight.events set account_id = $3 where site_id = $1 and starts_with(dedupe_key, $2 || '@') and account_id is null", [siteId, id, account]);

/** Stores what a row says. False when it says nothing that can be stored. */
async function save(db: Queryable, { site, source, people }: Reading, id: string, row: SubscriptionRow, old: Stored | undefined, touchedBefore: string | null, now: Date): Promise<boolean> {
  const touched = row.touched && row.touched <= now && row.touched.toISOString() !== touchedBefore ? row.touched : null;
  if (!row.sub) return !!old && old.status !== "ended" ? end(db, site.id, id, touched ?? now, now) : false;
  let { endedAt, trialEndsAt } = row.sub;
  if (row.sub.status === "ended" && row.guessed) {
    // The last change of the row is the best guess, but only until it is known to be over. After that the row can change for any reason.
    if (old?.status === "ended") endedAt = old.ended; else if (old) endedAt = touched ?? now;
    if (!endedAt) return false;
    if (row.unpaid && (!trialEndsAt || trialEndsAt < endedAt)) trialEndsAt = endedAt;
  }
  const { status, startedAt } = row.sub, running = status === "active" || status === "late";
  // A trial that nobody gave an end was over when it was first seen to be paid for, and that day has to stay.
  trialEndsAt ??= old?.trial ?? (old?.status === "trial" && running ? touched ?? now : null);
  const paid = trialEndsAt && trialEndsAt > startedAt ? trialEndsAt : startedAt;
  // It became like this when the row was changed. A price that was changed in the mapping counts from today, and nothing happens before what is known already.
  const at = Math.min(now.getTime(), Math.max((touched ?? (old ? now : startedAt)).getTime(), old?.last?.getTime() ?? 0, startedAt.getTime(), running ? paid.getTime() : 0));
  if (row.account) await touchAccount(db, site.id, { id: row.account, trusted: true, database: source.id, user: people || undefined });
  await saveSubscription(db, site.id, { ...row.sub, id, source: "sync", accountId: row.account, customerId: row.customer, endedAt, trialEndsAt }, new Date(at), now);
  return true;
}

async function end(db: Queryable, siteId: string, id: string, at: Date, now: Date): Promise<boolean> {
  const sub = await subscriptionById(db, siteId, id);
  if (!sub || sub.status === "ended") return false;
  await saveSubscription(db, siteId, { ...sub, status: "ended", endedAt: at > sub.startedAt ? at : sub.startedAt }, at, now);
  return true;
}

/** What JavaScript takes off both ends of a text, around the name of a subscription in Stripe. Said like this, Postgres and `stripeIn` find the same ones. */
const BLANK = "[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]*", IN_STRIPE = `^${BLANK}(sub_[A-Za-z0-9]{1,100})${BLANK}$`;
/** The ones among these that no row speaks of. The database is asked for exactly them, so it goes through the table once, and next to nothing has to be sent. */
async function missingAmong(read: Read, { stream }: Line<"subscriptions">, prefix: string, ids: string[]): Promise<string[]> {
  const nameOf = (id: string) => (id.startsWith("st:") ? id : `id:${id.slice(prefix.length)}`), own = idOf(stream);
  const without = async (names: string[], id: string): Promise<string[]> => {
    const params: unknown[] = [names, IN_STRIPE], where = (stream.where ?? []).map(item => condition(item, params));
    const known = [...(stream.stripe_subscription ? [short(q(stream.stripe_subscription))] : []), own].map(text => `'st:' || substring(${text} from $2::text)`);
    return (await read<{ name: string }>(`with asked as (select unnest($1::text[]) as name) select name from asked except select r.name from (select coalesce(${known.join(", ")}, 'id:' || ${id}) as name from ${relationOf(stream.table).sql} ${where.length ? `where ${where.join(" and ")}` : ""}) r join asked a on a.name = r.name`, params)).map(row => row.name);
  };
  let missing = await without(ids.map(nameOf), own);
  // An id that is long or looks personal is only kept as a hash.
  const hashed = missing.filter(name => /^id:[0-9a-f]{64}$/.test(name));
  if (hashed.length) { const still = new Set(await without(hashed, `encode(sha256(convert_to(${own}, 'UTF8')), 'hex')`)); missing = missing.filter(name => !hashed.includes(name) || still.has(name)); }
  const names = new Set(missing);
  return ids.filter(id => names.has(nameOf(id)));
}

const MANY = 2_000, SOME = 5;
/** Nobody tells when a row was deleted, or no longer fits the conditions. So those that ran are looked for, and the missing ones have ended. */
async function endGone(reading: Reading, line: Line<"subscriptions">) {
  const { reader, site, source, warnings } = reading, { stream } = line, prefix = lineKey(source.id, stream.name);
  const running = (await sql<{ id: string }>("select id from frondsight.subscriptions where site_id = $1 and line = $2 and status <> 'ended' order by id", [site.id, prefix])).map(row => row.id);
  // Whoever has thousands of them can wait some hours, because every row has to be looked at for this. A table without a cursor is read whole anyway.
  if (!running.length || (stream.cursor && running.length > MANY && !(await checkedLongAgo(source, stream.name)))) return;
  const missing = await missingAmong(reader.read, line, prefix, running);
  await sql("update frondsight.source_cursors set checked_at = now() where source_id = $1 and stream = $2", [source.id, stream.name]);
  if (missing.length === running.length && running.length > SOME) { warnings.add(`${stream.name}: none of its ${running.length} subscriptions is there any more. They are kept as they were, because more often than not a right to read or a policy was changed.`); return; }
  for (let i = 0; i < missing.length; i += 500) reading.news.subscriptions += await storing(site, async db => {
    await hold(db, source);
    const now = new Date();
    let over = 0;
    // Without what the row said, so that it counts again if it comes back.
    for (const id of missing.slice(i, i + 500)) if (await end(db, site.id, id, now, now)) { await db.query("update frondsight.subscriptions set told = null where site_id = $1 and id = $2", [site.id, id]); over++; }
    return over;
  }, { together: true });
}
const checkedLongAgo = async (source: Source, stream: string) => !(await sql("select 1 from frondsight.source_cursors where source_id = $1 and stream = $2 and checked_at > now() - interval '6 hours'", [source.id, stream])).length;
