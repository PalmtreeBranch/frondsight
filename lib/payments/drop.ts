/**
 * Taking a payment out of every number. What one's own server sent is deleted, and sent again with the same id it counts again.
 * What a provider or a database tells of would come back with the next reading. So it stays, without its amount, which stands
 * beside it in `was`, and its keys are remembered among what was erased: whoever tells of it again is not listened to. That can
 * be taken back, and then it counts to the cent as before.
 *
 * The refunds of a payment go with it. The month of a plan stays as it was, or deleting would be a way to get events for free.
 */
import type { Queryable } from "../core/db.ts";
import { Params, tx } from "../core/db.ts";
import { forgetKept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { several } from "../format.ts";
import { forget, unforget } from "../ingest/erase.ts";
import { countedAll } from "../money/counted.ts";
import { ask, askOne } from "../query/ask.ts";
import { round } from "./common.ts";
import { MARKS, numberIn } from "./pairs.ts";
import { PROVIDERS, type Provider } from "./names.ts";
import { leftOut, ownPayments } from "./own.ts";
import { dropBuyers } from "./owner.ts";
import { inServerTurn, keyFor, REFUNDS } from "./server.ts";
import { MARKED, OWN_PAID } from "./twice.ts";
import { named, sums } from "./words.ts";

export type Origin = "server" | "sync" | Provider;
export const isOrigin = (value: unknown): value is Origin => value === "server" || value === "sync" || (typeof value === "string" && Object.hasOwn(PROVIDERS, value));
export const originName = (origin: string): string => (origin === "server" ? "your server" : origin === "sync" ? "your database" : PROVIDERS[origin as Provider] ?? origin);
/** Which payments. `last` is the newest event of the moment when somebody decided: what comes in while they go stays. */
export interface WantPayments { kind: "payments"; from?: string; to?: string; account?: string; /** The visit that they came from. */ session?: string; source?: Origin; last: string }

interface Row { id: string; key: string | null; source: Origin; name: string; payment: string | null; charge: string | null; customer: string | null; account: string | null; amount: number | null }
const ROW = "e.id::text, e.dedupe_key as key, e.source, e.name, e.props ->> 'payment' as payment, e.props ->> 'charge' as charge, e.props ->> 'customer' as customer, e.account_id as account, coalesce(e.was, e.revenue)::float8 as amount";
const TOLD = "e.source not in ('browser', 'server', 'sync')";
/** A trial that your server told of as if it were a payment. What a subscription tells has "@" in its key. */
const TRIAL = "e.source = 'server' and e.name = 'trial_started' and starts_with(e.dedupe_key, 's:') and position('@' in e.dedupe_key) = 0";
/** A refund goes with its payment and never by itself, as long as that one is here. */
const LOOSE = `not (coalesce(e.was, e.revenue) < 0 and e.props ? 'payment' and (case when e.source = 'server' then exists (select 1 from frondsight.events p where p.site_id = e.site_id and p.dedupe_key = e.props ->> 'payment')
  else exists (select 1 from frondsight.events p where p.site_id = e.site_id and p.source not in ('browser', 'server', 'sync') and p.props ->> 'payment' = e.props ->> 'payment' and coalesce(p.was, p.revenue) > 0) end))`;

/** Three questions in one, because each has an index of its own: what is your own, what a provider told, and trials. */
function chosen(params: Params, siteId: string, { from, to, account, session, source, last }: WantPayments, columns: string, limit = ""): string {
  const site = params.add(siteId), where = [`e.site_id = ${site}`, `e.id <= ${params.add(last)}::bigint`, ...(from ? [`e.ts >= ${params.add(new Date(from))}`] : []), ...(to ? [`e.ts < ${params.add(new Date(to))}`] : []), ...(account ? [`e.account_id = ${params.add(account)}`] : []), ...(session ? [`e.session_id = ${params.add(session)}::uuid`] : [])].join(" and ");
  const own = `${OWN_PAID} and (e.source = 'server' or e.revenue is not null or not ${MARKED("e")})`, parts = [
    ...(!source || source === "server" || source === "sync" ? [`${own}${source ? ` and e.source = '${source}'` : ""} and ${LOOSE}`] : []),
    ...(!source || !(source === "server" || source === "sync") ? [`${TOLD}${source ? ` and e.source = '${source}'` : ""} and e.revenue is not null and ${LOOSE}`] : []),
    ...(!source || source === "server" ? [TRIAL] : []),
  ];
  return parts.map(part => `(select ${columns} from frondsight.events e where ${where} and ${part}${limit})`).join(" union all ");
}

export const newest = async (siteId: string): Promise<string> => (await askOne<{ id: string }>(siteId, "select coalesce(max(id), 0)::text as id from frondsight.events", []))!.id;

export interface Sum { n: number; trials: number; /** What they come to, as it counts now. */ amounts: Record<string, number>; /** Who tells of them. */ origins: Origin[]; said: string }
/** How many payments that are and what they come to, before anybody decides. */
export async function sumOf(siteId: string, want: WantPayments): Promise<Sum> {
  const params = new Params(), rows = await ask<{ source: Origin; trial: boolean; currency: string | null; n: number; amount: number }>(siteId,
    `select source, trial, currency, count(*)::int as n, coalesce(sum(amount), 0)::float8 as amount from (${chosen(params, siteId, want, "e.source, e.name = 'trial_started' and e.revenue is null and e.was is null as trial, coalesce(e.currency, e.was_currency) as currency, coalesce(e.revenue, e.was) as amount")}) t group by 1, 2, 3`, params.values);
  const paid = rows.filter(row => !row.trial), n = paid.reduce((sum, row) => sum + row.n, 0), trials = rows.reduce((sum, row) => sum + (row.trial ? row.n : 0), 0), amounts: Sum["amounts"] = {};
  for (const { currency, amount } of paid) if (currency) amounts[currency] = round((amounts[currency] ?? 0) + amount);
  return { n, trials, amounts, origins: [...new Set(rows.map(({ source }) => source))], said: [...(n || !trials ? [`${several(n, "payment")}${n && sums(amounts) ? `, ${sums(amounts)}` : ""}`] : []), ...(trials ? [several(trials, "trial")] : [])].join(" and ") };
}

/** Every key by which whoever told of a payment can tell of it again. */
const keysOf = ({ key, source, payment, charge }: Row): string[] => [key, ...(source === "server" || source === "sync" ? [] : [payment && source === "stripe" ? `${MARKS.stripe}${payment}` : payment, charge?.includes("_") ? `${MARKS.stripe}${charge}` : null])].filter((value): value is string => !!value);
/** The refunds of these payments. Looked up one after the other, each through its index. */
async function backOf(db: Queryable, siteId: string, rows: Row[]): Promise<Row[]> {
  const look = async (where: string, keys: (string | null)[]) => (keys.length ? (await db.query(`select f.* from unnest($2::text[]) as n (value) cross join lateral (select ${ROW} from frondsight.events e where e.site_id = $1 and ${where} and e.props ->> 'payment' = n.value and coalesce(e.was, e.revenue) < 0 offset 0) f`, [siteId, [...new Set(keys.filter(Boolean))]])).rows as Row[] : []);
  const own = rows.filter(({ source }) => source === "server"), told = rows.filter(({ source }) => source !== "server" && source !== "sync");
  return [...await look(REFUNDS, own.map(({ key }) => key)), ...await look(TOLD, told.map(({ payment }) => payment))];
}

/** Takes these out, with their refunds. */
async function takeOut(db: Queryable, siteId: string, rows: Row[]) {
  const have = new Set(rows.map(({ id }) => id)), all = [...rows, ...(await backOf(db, siteId, rows.filter(({ amount }) => (amount ?? 0) > 0))).filter(({ id }) => !have.has(id))], own = all.filter(({ source }) => source === "server"), others = all.filter(({ source }) => source !== "server");
  if (own.length) {
    // A refund that comes later would take off what is not here any more.
    await forget(db, siteId, "payment", own.flatMap(({ key, amount }) => (key && (amount ?? 0) > 0 ? [key] : [])));
    await db.query("delete from frondsight.events where site_id = $1 and id = any($2::bigint[])", [siteId, own.map(({ id }) => id)]);
    const customers = [...new Set(own.flatMap(({ customer }) => customer ?? []))], free = customers.length ? (await db.query(`select n.id from unnest($2::text[]) as n (id) where not exists (select 1 from frondsight.events e where e.site_id = $1 and ${TOLD} and e.props ->> 'customer' = n.id)`, [siteId, customers])).rows.map(row => row.id as string) : [];
    await dropBuyers(db, siteId, "server", free, [...new Set(own.flatMap(({ account }) => account ?? []))]);
  }
  if (others.length) {
    await forget(db, siteId, "payment", [...new Set(others.flatMap(keysOf))]);
    await db.query("update frondsight.events e set was = coalesce(e.was, e.revenue), was_currency = coalesce(e.was_currency, e.currency), revenue = null, currency = null where e.site_id = $1 and e.id = any($2::bigint[]) and e.revenue is not null", [siteId, others.map(({ id }) => id)]);
  }
}
/** One step of many. Gives back how many went, which is fewer than `most` at the end. */
export async function takeSome(db: Queryable, siteId: string, want: WantPayments, most: number): Promise<number> {
  await inServerTurn(db, siteId);
  const params = new Params(), rows = (await db.query(`select * from (${chosen(params, siteId, want, ROW, ` limit ${most}`)}) t limit ${most}`, params.values)).rows as Row[];
  if (rows.length) await takeOut(db, siteId, rows);
  return rows.length;
}

const changing = async <T>(siteId: string, work: (db: Queryable) => Promise<T>): Promise<T> => { const done = await tx(async db => { await inServerTurn(db, siteId); return work(db); }, { slow: true }); forgetKept(siteId); return done; };
/** A few at once, for whoever waits for the answer. */
export const takeNow = (siteId: string, want: WantPayments, most: number): Promise<number> => changing(siteId, db => takeSome(db, siteId, want, most));

const one = async (db: Queryable, siteId: string, where: string, value: unknown): Promise<Row | undefined> => (await db.query(`select ${ROW} from frondsight.events e where e.site_id = $1 and ${where} and (e.revenue is not null or e.was is not null or (${TRIAL})) order by (e.source = 'server') desc, coalesce(e.was, e.revenue) desc nulls last limit 1`, [siteId, value])).rows[0] as Row | undefined;
/** By the number of the event, or by the id that the payment has where it was taken. */
export type Which = { event: string } | { id: string };
export async function findPayment(db: Queryable, siteId: string, which: Which): Promise<Row | undefined> {
  if ("event" in which) return /^\d{1,18}$/.test(which.event) ? one(db, siteId, "e.id = $2::bigint", which.event) : undefined;
  const { id } = which;
  return (await one(db, siteId, "e.dedupe_key = any($2)", [keyFor(id), id, ...Object.values(MARKS).map(mark => mark + id)])) ?? one(db, siteId, `${TOLD} and e.props ->> 'payment' = $2`, id);
}
/** What becomes of it: deleted when your own server sent it, and else not counted any more. Null when it is not here. */
export async function dropPayment(site: Pick<Site, "id">, which: Which): Promise<"deleted" | "ignored" | null> {
  return changing(site.id, async db => {
    const row = await findPayment(db, site.id, which);
    if (!row || row.source === ("browser" as string)) return null;
    if (row.source !== "server" && (row.amount ?? 0) < 0) throw new Error("A refund goes together with its payment. Take that one out.");
    await takeOut(db, site.id, [row]);
    return row.source === "server" ? "deleted" : "ignored";
  });
}

/** Lets one count again that a person had taken out. */
export async function countAgain(site: Pick<Site, "id">, event: string): Promise<boolean> {
  return changing(site.id, async db => {
    const row = await findPayment(db, site.id, { event });
    if (!row || row.source === "server") return false;
    const all = [row, ...await backOf(db, site.id, [row])];
    await unforget(db, site.id, "payment", [...new Set(all.flatMap(keysOf))]);
    // The provider tells of this one, and somebody said that only the provider's count.
    if (row.source === "sync" && (await ownPayments(db, site.id)).leaves) return true;
    const { rows } = await db.query(`select e.id::text, e.ts as at, e.was::text as amount, e.was_currency as currency, e.props ->> 'payment' as payment from frondsight.events e where e.site_id = $1 and e.id = any($2::bigint[]) and ${leftOut("e")} for update`, [site.id, all.map(({ id }) => id)]);
    // A refund is counted by the rate of its payment, which is found by the day alone.
    const money = await countedAll(db, site.id, rows as { amount: string; currency: string; at: Date; payment: string | null }[]);
    for (const [i, { id, amount, currency }] of rows.entries()) await db.query("update frondsight.events set revenue = $3, currency = $4, was = $5, was_currency = $6 where site_id = $1 and id = $2::bigint", [site.id, id, money[i]?.amount ?? amount, money[i]?.currency ?? currency, money[i]?.was ?? null, money[i]?.wasCurrency ?? null]);
    return true;
  });
}

export interface Ignored { id: string; at: Date; source: Origin; from: string; amount: number; currency: string; account: string | null; number: string | null }
const IGNORED = `${leftOut("e")} and e.was > 0 and e.source <> 'server' and ${MARKED("e")}`;
/** What somebody took out by hand and a provider still tells of, the newest first. */
export async function ignoredOf(siteId: string, most = 50): Promise<{ rows: Ignored[]; n: number }> {
  const rows = await ask<Omit<Ignored, "from" | "number"> & { key: string; n: number }>(siteId, `select e.id::text, e.ts as at, e.source, e.was::float8 as amount, e.was_currency as currency, e.account_id as account, e.dedupe_key as key, count(*) over ()::int as n from frondsight.events e where e.site_id = $1 and ${IGNORED} order by e.ts desc, e.id desc limit ${most}`, [siteId]);
  return { n: rows[0]?.n ?? 0, rows: rows.map(({ key, n: _, ...row }) => ({ ...row, from: originName(row.source), number: numberIn(row.source, key) })) };
}
/** Who has told of payments that count, for whoever chooses by origin. */
export const originsOf = async (siteId: string): Promise<Origin[]> => (await ask<{ source: Origin }>(siteId, `select s.source from unnest($2::text[]) as s (source) where exists (select 1 from frondsight.events e where e.site_id = $1 and e.source = s.source and e.revenue is not null)`, [siteId, ["server", "sync", ...Object.keys(PROVIDERS)]])).map(row => row.source);
export const nothingChanges = (origins: readonly Origin[]): string => { const told = origins.filter(origin => origin !== "server"); return told.length ? `Nothing changes at ${named(told.map(origin => (origin === "sync" ? "your database" : origin)))}.` : ""; };
