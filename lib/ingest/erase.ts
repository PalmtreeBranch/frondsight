import { sha256 } from "../core/secret.ts";
import { tx, type Queryable } from "../core/db.ts";
import { forgetKept } from "../core/kept.ts";
import { forgetMessages, tellErased } from "../alerts/forget.ts";

export type Kind = "account" | "user" | "customer" | "lead" | "payment" | "visitor";
/** What is left of an erased id: enough to recognise it when it is sent again, and nothing that says whose it was. */
export const mark = (siteId: string, kind: Kind, id: string) => sha256(`${siteId}:${kind}:${id}`);

export type Gone = (kind: Kind, id: string | null | undefined) => boolean;

/** Your database keeps sending rows, and an open tab keeps sending events. What was erased must not come back that way. */
export async function goneAmong(db: Queryable, siteId: string, ids: Partial<Record<Kind, Iterable<string | null | undefined>>>): Promise<Gone> {
  const marks = new Set<string>();
  for (const [kind, list] of Object.entries(ids) as [Kind, Iterable<string | null | undefined>][]) for (const id of list) if (id) marks.add(mark(siteId, kind, id));
  if (!marks.size) return () => false;
  const found = new Set((await db.query("select hash from frondsight.erased where site_id = $1 and hash = any($2)", [siteId, [...marks]])).rows.map(row => row.hash as string));
  return found.size ? (kind, id) => !!id && found.has(mark(siteId, kind, id)) : () => false;
}

export async function forget(db: Queryable, siteId: string, kind: Kind, ids: string[]) {
  if (ids.length) await db.query("insert into frondsight.erased (site_id, kind, hash) select $1, $2, unnest($3::text[]) on conflict do nothing", [siteId, kind, ids.map(id => mark(siteId, kind, id))]);
}

/** Somebody took it back: it counts again. */
export async function unforget(db: Queryable, siteId: string, kind: Kind, ids: string[]) {
  if (ids.length) await db.query("delete from frondsight.erased where site_id = $1 and hash = any($2)", [siteId, ids.map(id => mark(siteId, kind, id))]);
}

/** Their leads go as well. Those that your server or your database sent are remembered, because they would be sent again without the account. */
async function dropLeads(db: Queryable, siteId: string, where: string, values: unknown[]) {
  const { rows } = await db.query(`delete from frondsight.leads where site_id = $1 and ${where} returning id, source`, [siteId, ...values]);
  await forget(db, siteId, "lead", rows.filter(lead => lead.source !== "browser").map(lead => lead.id));
}

/** What your own server sent goes under another mark, because "payment" alone says that somebody took it out by hand, and then it may be sent again. */
export const ofErased = (key: string) => `erased ${key}`;
/**
 * What a provider told of their payments. Many buyers have no number there, so it would bring the same payment again, as that of
 * nobody. One can be told of under several keys: its own, that of the payment behind an invoice, and that at Stripe behind an
 * order of a shop. One of your own server can still be given back there, and a refund names nothing but its payment. `where` is
 * about its event.
 */
async function forgetPayments(db: Queryable, siteId: string, where: string, values: unknown[]) {
  const { rows } = await db.query(`select dedupe_key as key, source, props ->> 'payment' as payment, props ->> 'charge' as charge from frondsight.events where site_id = $1 and ${where} and (revenue is not null and source not in ('browser', 'sync') or source = 'server' and was is not null)`, [siteId, ...values]);
  await forget(db, siteId, "payment", [...new Set(rows.flatMap(({ key, source, payment, charge }) => source === "server" ? [key && ofErased(key)] : [key, payment && source === "stripe" ? `st:${payment}` : payment, charge?.includes("_") ? `st:${charge}` : null]).filter(Boolean))] as string[]);
}

/** Which payment a visit came back from is only kept for days, and goes with the visit or with whoever paid. `named` is about them as `c`, and `seen` about the page view as `e`. */
const dropCheckouts = (db: Queryable, siteId: string, named: string, seen: string, values: unknown[]) => db.query(`delete from frondsight.checkouts c where c.site_id = $1 and (${named} or exists (select 1 from frondsight.events e where e.site_id = $1 and e.dedupe_key = 'b:' || c.visit and (${seen})))`, [siteId, ...values]);

/** Answers that are kept for some minutes, such as who reached a step of a funnel, still name whoever was in them. */
const erasing = async <T>(siteId: string, work: (db: Queryable) => Promise<T>): Promise<T> => { const done = await tx(work, { slow: true }); forgetKept(siteId); return done; };

export interface Erased { /** False when nothing was stored under this id. Then nothing is blocked either, so a typo does no harm. */ found: boolean; events: number }
const NOTHING: Erased = { found: false, events: 0 };
const holds = async (db: Queryable, siteId: string, table: "accounts" | "users", column: "account_id" | "user_id", id: string) =>
  !!(await db.query(`select 1 where exists (select 1 from frondsight.${table} where site_id = $1 and id = $2) or exists (select 1 from frondsight.events where site_id = $1 and ${column} = $2)${table === "accounts" ? " or exists (select 1 from frondsight.stripe_customers where site_id = $1 and account_id = $2)" : ""}`, [siteId, id])).rowCount;

/**
 * Removes their visits, and what was seen in them and names nobody, such as a page that does not say who is signed in. Says how
 * many events that were. `whose` is about the visit.
 */
async function dropVisits(db: Queryable, siteId: string, whose: string, values: unknown[]): Promise<number> {
  const unnamed = `account_id is null and user_id is null and session_id in (select id from frondsight.sessions where site_id = $1 and ${whose})`;
  await dropCheckouts(db, siteId, "false", unnamed, values);
  await forgetPayments(db, siteId, unnamed, values);
  await dropLeads(db, siteId, unnamed, values);
  const events = await db.query(`delete from frondsight.events where site_id = $1 and ${unnamed}`, [siteId, ...values]);
  await db.query(`delete from frondsight.sessions where site_id = $1 and ${whose}`, [siteId, ...values]);
  return events.rowCount ?? 0;
}

/** Removes an account with all that is under it, and gives back how many events that were. */
async function dropAccount(db: Queryable, siteId: string, accountId: string, people: string[]): Promise<number> {
  const customers = (await db.query("select customer_id from frondsight.stripe_customers where site_id = $1 and account_id = $2", [siteId, accountId])).rows.map(row => row.customer_id as string);
  // The marks go in first, so an event that arrives while the rest is being removed is already refused.
  await forget(db, siteId, "account", [accountId]);
  await forget(db, siteId, "user", people);
  await forget(db, siteId, "customer", customers);
  await dropCheckouts(db, siteId, "c.customer_id = any($2) or c.user_id = any($3)", "e.account_id = $4 or (e.account_id is null and e.user_id = any($3))", [customers, people, accountId]);
  await forgetPayments(db, siteId, "(account_id = $2 or (account_id is null and user_id = any($3)))", [accountId, people]);
  const events = await db.query("delete from frondsight.events where site_id = $1 and (account_id = $2 or (account_id is null and user_id = any($3)))", [siteId, accountId, people]);
  const unnamed = await dropVisits(db, siteId, "(account_id = $2 or (account_id is null and user_id = any($3)))", [accountId, people]);
  await dropLeads(db, siteId, "(account_id = $2 or (account_id is null and user_id = any($3)))", [accountId, people]);
  for (const table of ["users", "alert_firings", "sent", "stripe_customers", "subscriptions"]) await db.query(`delete from frondsight.${table} where site_id = $1 and account_id = $2`, [siteId, accountId]);
  // Until somebody signed up, a message can have named them by their number at the payment company.
  await forgetMessages(db, siteId, [accountId, ...customers], people);
  await db.query("delete from frondsight.accounts where site_id = $1 and id = $2", [siteId, accountId]);
  await tellErased(db, siteId, accountId);
  return (events.rowCount ?? 0) + unnamed;
}

/** Everything known about one account and the people in it, removed for good. */
export async function eraseAccount(siteId: string, accountId: string): Promise<Erased> {
  return erasing(siteId, async db => {
    if (!(await holds(db, siteId, "accounts", "account_id", accountId))) return NOTHING;
    const people = (await db.query("select id from frondsight.users where site_id = $1 and account_id = $2 union select id from frondsight.accounts where site_id = $1 and id = $2 and is_user", [siteId, accountId])).rows.map(row => row.id as string);
    return { found: true, events: await dropAccount(db, siteId, accountId, people) };
  });
}

export async function eraseUser(siteId: string, userId: string): Promise<Erased> {
  return erasing(siteId, async db => {
    // Who is an account by themself goes with all that is under it, such as payments.
    const alone = !!(await db.query("select 1 from frondsight.accounts where site_id = $1 and id = $2 and is_user", [siteId, userId])).rowCount;
    if (!alone && !(await holds(db, siteId, "users", "user_id", userId))) return NOTHING;
    const paid = alone ? await dropAccount(db, siteId, userId, [userId]) : 0;
    await forget(db, siteId, "user", [userId]);
    await dropCheckouts(db, siteId, "c.user_id = $2", "e.user_id = $2", [userId]);
    await forgetPayments(db, siteId, "user_id = $2", [userId]);
    const events = await db.query("delete from frondsight.events where site_id = $1 and user_id = $2", [siteId, userId]);
    const unnamed = await dropVisits(db, siteId, "user_id = $2", [userId]);
    await dropLeads(db, siteId, "user_id = $2", [userId]);
    await forgetMessages(db, siteId, [], [userId]);
    await db.query("delete from frondsight.users where site_id = $1 and id = $2", [siteId, userId]);
    return { found: true, events: paid + (events.rowCount ?? 0) + unnamed };
  });
}

/** The id of a day, which our reports write like this. The one that stays has the letter p in front. */
const OF_A_DAY = /^d[\w-]{21}$/, TAKE = "Take the one that the script keeps in the browser of somebody who agreed, as frondsight_id.";
/** What somebody sent as the id of a visitor, or what is wrong with it. */
export function visitorNamed(value: unknown): { id: string } | { error: string } {
  const id = typeof value === "string" ? value.trim() : "";
  if (OF_A_DAY.test(id)) return { error: `This id lasts one day and can belong to several people. ${TAKE}` };
  return /^[A-Za-z0-9-]{16,41}$/.test(id) ? { id } : { error: `This is not the id of a visitor. ${TAKE}` };
}

/** What was seen of a visitor: all that their browser sent, and what names nobody else. The event of a lead goes and stays with the lead, which a page and a server can have told of together. */
export const SEEN = "(source = 'browser' or (account_id is null and user_id is null))";
export const SEEN_EVENTS = `${SEEN} and not (dedupe_key is not null and starts_with(dedupe_key, 'l:') and exists (select 1 from frondsight.leads l where l.site_id = t.site_id and l.id = substr(t.dedupe_key, 3) and not (l.source = 'browser' or (l.account_id is null and l.user_id is null))))`;
/**
 * A visitor who agreed to be recognised, by the id in their browser, with or without the p. An app has the same id under another
 * letter for as long as nobody agreed to it. What your server, your database or a payment company said about an account or a
 * user stays with these, and leads to no visit any more.
 */
export async function eraseVisitor(siteId: string, given: string): Promise<Erased & { visits: number }> {
  return erasing(siteId, async db => {
    const ids = [`p${given}`, `a${given}`, ...(/^[pa]/.test(given) ? [given] : [])], own = "from frondsight.$ where site_id = $1 and visitor_id = any($2)";
    const found: string[] = (await db.query(`${["sessions", "events", "leads"].map(table => `select visitor_id ${own.replace("$", table)}`).join(" union ")} order by 1`, [siteId, ids])).rows.map(row => row.visitor_id);
    if (!found.length) return { ...NOTHING, visits: 0 };
    // Whatever their browser sends now waits until this is through, and then finds the mark.
    for (const id of found) await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${siteId}:${id}`]);
    // A phone goes on with its id under either letter.
    await forget(db, siteId, "visitor", [...new Set(found.flatMap(id => [`p${id.slice(1)}`, `a${id.slice(1)}`]))]);
    await dropCheckouts(db, siteId, "false", "e.visitor_id = any($2)", [found]);
    await dropLeads(db, siteId, `visitor_id = any($2) and ${SEEN}`, [found]);
    const events = await db.query(`delete ${own.replace("$", "events t")} and ${SEEN_EVENTS}`, [siteId, found]);
    for (const table of ["events", "leads"]) await db.query(`update frondsight.${table} set visitor_id = null, session_id = null where site_id = $1 and visitor_id = any($2)`, [siteId, found]);
    await forgetMessages(db, siteId, [], [], found);
    const visits = await db.query(`delete ${own.replace("$", "sessions")}`, [siteId, found]);
    return { found: true, events: events.rowCount ?? 0, visits: visits.rowCount ?? 0 };
  });
}
