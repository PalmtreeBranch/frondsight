import { plans } from "../billing/plans.ts";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted, sleeps } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { supportEmail } from "../operator.ts";
import { ceilingIn, standing, type Standing } from "../workspace/standing.ts";
import type { Gap } from "./gaps.ts";
import { roomForLaunch } from "./launch.ts";

/**
 * What a workspace takes in, by the day it happened in UTC, and whether it may take in more. A self-hosted install counts
 * nothing and has no limit, so nothing in here asks the database there.
 */
export interface Amount { events?: number; browser?: number; bytes?: number; browserBytes?: number; refused?: number; slowed?: number }
const NAMES = ["events", "browser", "bytes", "browserBytes", "refused", "slowed"] as const, COLUMNS = ["events", "browser", "bytes", "browser_bytes", "refused", "slowed"];
type Full = Required<Amount>;
const none = (): Full => ({ events: 0, browser: 0, bytes: 0, browserBytes: 0, refused: 0, slowed: 0 });
/** Something that is no number is left out, or nobody's counts could be written any more. */
const put = (into: Full, amount: Amount, sign = 1) => { for (const name of NAMES) into[name] += sign * (amount[name] || 0); return into; };
const dayOf = (at: Date) => at.toISOString().slice(0, 10);
/** The first moment of the month after this one, such as "2026-12". */
const monthAfter = (month: string) => { const next = new Date(`${month}-01`); next.setUTCMonth(next.getUTCMonth() + 1); return next; };

/** What a row takes apart from its texts: its head, its times, its numbers and its places in the indexes. */
const ROW = 100;
/** The columns that can be long. None of them is changed behind the back of `tally`, such as the ids that a visit gets later, or the sum would drift away from what is there. */
const LONG = {
  events: ["name", "path", "hostname", "props"], leads: ["id", "kind", "path", "status", "props"], accounts: ["id", "props", "trusted_keys"], users: ["id", "account_id", "props"],
  subscriptions: ["id", "customer_id", "plan", "props", "lasting"], subscription_changes: ["subscription_id", "plan"], stripe_customers: ["customer_id", "account_id"], spend: ["auto_channel", "utm_source", "title", "campaign_id", "external_id"],
};
export type Measured = keyof typeof LONG;
/** About how many bytes a row takes, in SQL. */
export const sizeOf = (table: Measured, row: string = table) => `(${ROW} + octet_length(concat(${LONG[table].map(column => `${row}.${column}`).join(", ")})))`;
/** SQL: this row was there already when it was written, because somebody else wrote it at the same moment. Whoever wrote it first has counted it, and the question inside of a statement does not see it yet. */
export const there = (row: string) => `${row}.xmax::text <> '0'`;
/** By how many bytes the row grew that is being written, for the `returning` of the statement. The question inside still sees it as it was before, and `key` says which one that is. A self-hosted install counts nothing, so it is not asked. */
export const grown = (table: Measured, row: string, key: string) => (hosted() ? `${sizeOf(table, row)} - coalesce((select ${sizeOf(table, "before")} from frondsight.${table} before where before.site_id = ${row}.site_id and ${key}), case when ${there(row)} then ${sizeOf(table, row)} end, 0) as grown` : "0 as grown");
/** So much room every event of a plan has. Whoever sends more in each of them fills the month sooner. */
export const EVENT_BYTES = 2_000;

/** Counts that wait to be written together. `stored` resolves once they are, and `awaited` says that somebody waits for it before ending. `told` is for `firstOfAll`. */
interface Batch { days: Map<string, { workspace: string; day: string; amount: Full }>; stored: Promise<void>; done: () => void; awaited?: boolean; told?: boolean }
/** How much of a stretch of time is used up, as far as this process knows. Whoever comes while the database is asked waits for the same answer. */
interface Seen { until: number; found: Promise<Room>; room?: Room }
interface Room { from: string; to: string; past: boolean; amount: Full; trialEndsAt: Date | null }

const EVERY = 2_000, REMEMBERED = 5_000, PATIENCE = 60_000;
const batch = (): Batch => { const { promise, resolve } = Promise.withResolvers<void>(); return { days: new Map(), stored: promise, done: resolve }; };
// Pages and routes each have a copy of this file, and both count.
interface Meter { open: Batch; writing?: Batch; timer?: NodeJS.Timeout; seen: Map<string, Map<string, Seen>>; /** Since when nothing could be written, and when the log last said so. */ failing?: number; failedAt: number }
const holder = globalThis as unknown as { __frondsightMeter?: Meter };
const meter: Meter = (holder.__frondsightMeter ??= { open: batch(), seen: new Map(), failedAt: 0 });

function add(days: Batch["days"], workspace: string, day: string, amount: Amount) {
  const key = `${workspace} ${day}`, known = days.get(key);
  if (known) put(known.amount, amount); else days.set(key, { workspace, day, amount: put(none(), amount) });
}

/** What this process takes in uses up the room it knows of at once. */
function note(workspace: string, day: string, amount: Amount) {
  for (const { room } of meter.seen.get(workspace)?.values() ?? []) if (room && day >= room.from && day < room.to) put(room.amount, amount);
}

/** Adds up in memory and is written every two seconds. Every row that was stored counts once. */
export function countUsage(workspaceId: string, at: Date, amount: Amount): void {
  if (!hosted()) return;
  const day = dayOf(at);
  add(meter.open.days, workspaceId, day, amount);
  note(workspaceId, day, amount);
  meter.timer ??= soon();
}
/** The timer keeps no process alive that has nothing else to do, unless somebody waits for what it writes. */
function soon() { const timer = setTimeout(write, EVERY); return meter.open.awaited ? timer : timer.unref(); }

/** The rows of `usage` are always locked in this order, so two that write never wait for each other in a circle. A workspace that is gone stops nobody. */
const WRITE = `insert into frondsight.usage as u (workspace_id, day, ${COLUMNS.join(", ")})
  select w.id, t.day, ${COLUMNS.map(column => `t.${column}`).join(", ")} from unnest($1::uuid[], $2::date[], ${COLUMNS.map((_, i) => `$${i + 3}::bigint[]`).join(", ")}) as t (workspace, day, ${COLUMNS.join(", ")}) join frondsight.workspaces w on w.id = t.workspace
  order by w.id, t.day on conflict (workspace_id, day) do update set ${COLUMNS.map(column => `${column} = u.${column} + excluded.${column}`).join(", ")}`;
const rows = (counts: { workspace: string; day: string; amount: Full }[]) => [counts.map(count => count.workspace), counts.map(count => count.day), ...NAMES.map(name => counts.map(count => count.amount[name]))];

async function write() {
  const now = (meter.writing = meter.open);
  meter.open = batch();
  try { await sql(WRITE, rows([...now.days.values()])); now.done(); meter.failing = undefined; }
  catch (error) {
    // It is tried again together with what comes next.
    for (const { workspace, day, amount } of now.days.values()) add(meter.open.days, workspace, day, amount);
    // Nobody waits for longer than a minute, or everything that came in would pile up in memory, and a process that ends would never end.
    if (Date.now() - (meter.failing ??= Date.now()) > PATIENCE) now.done();
    else { meter.open.awaited ||= now.awaited; void meter.open.stored.then(now.done); }
    if (Date.now() - meter.failedAt > 60_000) { meter.failedAt = Date.now(); console.error("[frondsight] what was taken in could not be written down yet:", error instanceof Error ? error.message : error); }
  }
  meter.writing = undefined;
  meter.timer = meter.open.days.size ? soon() : undefined;
}

/** Resolves once everything counted so far is stored, or when the database has been away for a minute. A route that counts calls `after(() => written())`: Next waits for that when it stops, and for nothing else. With `now` it does not wait for the next round. Where the process sleeps after each answer it never does: every second that it stays awake costs money there. */
export async function written(now = sleeps()): Promise<void> {
  const { open, writing } = meter, batches = [writing, open.days.size ? open : undefined].filter(batch => !!batch);
  for (const batch of batches) batch.awaited = true;
  meter.timer?.ref();
  if (now) { await writing?.stored; if (open === meter.open && open.days.size) { clearTimeout(meter.timer); await write(); } }
  await Promise.all(batches.map(batch => batch.stored));
}

/**
 * True for one of all those whose counts are written together, once it has counted. The door of the script lets only that one
 * call `after(() => written())`: Next keeps a request in memory until then, and that would cost more than all the counting.
 */
export function firstOfAll(): boolean {
  const fresh = [meter.writing, meter.open].filter(batch => !!batch?.days.size && !batch.told);
  for (const batch of fresh) batch!.told = true;
  return fresh.length > 0;
}

const tallies = new WeakMap<Queryable, Map<string, Full>>();
/**
 * A transaction that stores for one site, in place of `tx`. What `tally` puts down inside of it counts once it has gone
 * through, so one that fails counts nothing. `together` is for whoever writes many rows at once, such as a page of a database
 * or of Stripe. It writes the counts with the transaction, so not even a crash comes between the two, and in one site only one
 * of these runs at a time: each comes upon the accounts in an order of its own, so two of them would wait for each other in a
 * circle, page after page. Page views are not written like this. They would have to wait for each other.
 */
export async function storing<T>(site: Pick<Site, "id" | "workspace_id">, work: (db: Queryable) => Promise<T>, options?: { slow?: boolean; together?: boolean }): Promise<T> {
  // Before anything else, so nobody holds what the others need while waiting for this.
  const run = options?.together ? async (db: Queryable) => { await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`together:${site.id}`]); return work(db); } : work;
  if (!hosted()) return tx(run, options);
  let days = new Map<string, Full>(), now: [string, Full][] = [];
  const result = await tx(async db => {
    // After a deadlock it is run once more, and then only the second time counts.
    tallies.set(db, (days = new Map()));
    const result = await run(db);
    // What is taken off always goes along, or a crash would leave a month full of what is gone. It locks rows that the counts of everybody go into, so it comes last.
    now = [...days].filter(([, { events, bytes }]) => options?.together || events < 0 || bytes < 0).sort(([a], [b]) => (a < b ? -1 : 1));
    if (now.length) await db.query(WRITE, rows(now.map(([day, amount]) => ({ workspace: site.workspace_id, day, amount }))));
    return result;
  }, options);
  for (const [day, amount] of now) { days.delete(day); note(site.workspace_id, day, amount); }
  for (const [day, amount] of days) countUsage(site.workspace_id, new Date(day), amount);
  return result;
}
/** Puts down what a statement has just stored, by the day it happened. `sign` is -1 for what it deleted. Outside of `storing` it does nothing, so what a person has erased stays counted. */
export function tally(db: Queryable, at: Date, amount: Amount, sign: 1 | -1 = 1): void {
  const days = tallies.get(db);
  if (!days) return;
  const day = dayOf(at);
  days.set(day, put(days.get(day) ?? none(), amount, sign));
}
/** What is no event takes up room all the same, such as an account and its properties. That counts for today. `browser` is for what anybody can write into a page. */
export function tallyRoom(db: Queryable, bytes: number, browser = false): void {
  if (bytes) tally(db, new Date(), browser ? { bytes, browserBytes: bytes } : { bytes });
}

export interface Usage { /** Such as "2026-12". */ month: string; events: number; browser: number; bytes: number; browserBytes: number; refused: number; /** From before the workspace was made, whichever month it was. */ past: number; pastBytes: number }

/** A day can stand below zero for a moment, when something is taken off that is not written down yet. */
const total = (column: string, when = "true") => `greatest(0, coalesce(sum(u.${column}) filter (where ${when}), 0))`;
/** The day on which the workspace was made, for a question in which `w` is the workspace. What happened before it uses up no month. */
export const MADE = "(w.created_at at time zone 'UTC')::date";

/** Asked anew every time, for screens and messages. */
export async function usageOf(workspaceId: string, now = new Date()): Promise<Usage> {
  const month = now.toISOString().slice(0, 7), nothing: Usage = { month, events: 0, browser: 0, bytes: 0, browserBytes: 0, refused: 0, past: 0, pastBytes: 0 }, here = `u.day >= ${MADE}`, before = `u.day < ${MADE}`;
  if (!hosted()) return nothing;
  return { ...nothing, ...await one<Omit<Usage, "month">>(`select ${total("events", here)} as events, ${total("browser", here)} as browser, ${total("bytes", here)} as bytes, ${total("browser_bytes", here)} as "browserBytes", ${total("refused", here)} as refused,
      ${total("events", before)} as past, ${total("bytes", before)} as "pastBytes"
    from frondsight.workspaces w join frondsight.usage u on u.workspace_id = w.id where w.id = $1 and (${before} or (u.day >= $2::date and u.day < $2::date + interval '1 month'))`, [workspaceId, `${month}-01`]) };
}

/** The last `months` months, the one that is running now included, the oldest first. None from before the workspace was made. */
export async function usageByMonth(workspaceId: string, months = 12): Promise<{ month: string; events: number; refused: number }[]> {
  if (!hosted()) return [];
  return sql(`select to_char(m, 'YYYY-MM') as month, ${total("events")} as events, ${total("refused")} as refused
    from frondsight.workspaces w cross join generate_series(greatest(date_trunc('month', w.created_at at time zone 'UTC'), date_trunc('month', now() at time zone 'UTC') - ($2::int - 1) * interval '1 month'), now() at time zone 'UTC', interval '1 month') m
      left join frondsight.usage u on u.workspace_id = w.id and u.day >= ${MADE} and u.day >= m and u.day < m + interval '1 month'
    where w.id = $1 group by m order by m`, [workspaceId, months]);
}

/** The days from which something was turned away. */
export async function refusedDays(workspaceId: string): Promise<Gap[]> {
  if (!hosted()) return [];
  const days = await sql<Gap>("select day, greatest(0, refused) as refused, greatest(0, slowed) as slowed, (select count(*) from frondsight.sites s where s.workspace_id = $1) > 1 as others from frondsight.usage where workspace_id = $1 and (refused > 0 or slowed > 0) order by day", [workspaceId]);
  return days.map(({ others, ...day }) => ({ ...day, ...(others && { others }) }));
}

/** What is used up of the month in which this day lies, or of all the time before the workspace was made. */
async function look(workspaceId: string, day: string): Promise<Room> {
  const month = day.slice(0, 7), first = `${month}-01`, next = dayOf(monthAfter(month)), before = `$2::date < ${MADE}`;
  // As two bounds for the day, or every day the workspace ever had would be read for this.
  const found = await one<Omit<Full, "refused" | "slowed"> & { made: string; trial_ends_at: Date | null }>(
    `select ${MADE} as made, w.trial_ends_at, ${["events", "browser", "bytes"].map(column => `${total(column)} as ${column}`).join(", ")}, ${total("browser_bytes")} as "browserBytes"
     from frondsight.workspaces w left join frondsight.usage u on u.workspace_id = w.id and u.day >= case when ${before} then '-infinity' else greatest(${MADE}, $3::date) end and u.day < case when ${before} then ${MADE} else $4::date end
     where w.id = $1 group by w.id`, [workspaceId, day, first, next]);
  const { made = day, trial_ends_at: trialEndsAt = null, ...amount } = found ?? {}, past = day < made;
  const room: Room = { past, from: past ? "" : first > made ? first : made, to: past ? made : next, amount: put(none(), amount), trialEndsAt };
  for (const counts of [meter.writing, meter.open]) for (const count of counts?.days.values() ?? []) if (count.workspace === workspaceId && count.day >= room.from && count.day < room.to) put(room.amount, count.amount);
  return room;
}

/** Asked every few seconds. What this process counts in between is added at once, so a long read stops where it should. */
async function roomOf(workspaceId: string, at: Date): Promise<Room> {
  const day = dayOf(at), now = Date.now(), months = meter.seen.get(workspaceId) ?? new Map<string, Seen>(), holds = (room: Room) => day >= room.from && day < room.to;
  for (const [key, seen] of months) if (seen.until <= now) months.delete(key); else if (seen.room && holds(seen.room)) return seen.room;
  let key = day.slice(0, 7), asked = months.get(key);
  // Two days of the month in which the workspace was made can lie on both sides of that moment. The second one is asked for by itself.
  if (asked) { const room = await asked.found; if (holds(room)) return room; key = day; asked = months.get(key); if (asked) return asked.found; }
  const seen: Seen = { until: now + REMEMBERED, found: look(workspaceId, day) };
  months.set(key, seen);
  meter.seen.delete(workspaceId); meter.seen.set(workspaceId, months);
  if (meter.seen.size > 5_000) meter.seen.delete(meter.seen.keys().next().value!);
  try { return (seen.room = await seen.found); }
  catch (error) { months.delete(key); throw error; }
}

/** Whether a month goes on beyond its plan, up to the ceiling. The one in which the trial ended has at least the room of the trial. */
export async function overPlan(site: Pick<Site, "id" | "workspace_id">, at = new Date()): Promise<boolean> {
  const now = await standing(site.workspace_id);
  if (now.limit === null) return false;
  const { past, amount, trialEndsAt } = await roomOf(site.workspace_id, at), limit = ceilingIn({ ...now, ceiling: now.limit }, { trial_ends_at: trialEndsAt }, dayOf(at).slice(0, 7))!;
  return !past && (amount.events >= limit || amount.bytes >= limit * EVENT_BYTES);
}

/** Why something is not stored. The text is for the customer and names the way out. */
export interface Refusal { reason: "stopped" | "suspended" | "full"; text: string }
/** Payments get some room beyond a full month, because a sum with holes in it is worse than none. */
export type From = "browser" | "key" | "database" | "payments";

const writeTo = (what: string) => `Write to ${supportEmail() ?? "us"} ${what}.`;
/** Payments go on beyond a full month for so many. */
const payments = (now: Standing) => (now.plan ? 10_000 : 1_000);

/** Undefined when an event of this site from that day may be stored. Remembered for a few seconds. */
export async function refusal(site: Pick<Site, "id" | "workspace_id">, from: From, at = new Date()): Promise<Refusal | undefined> {
  const now = await standing(site.workspace_id);
  if (now.collects) return now.ceiling === null ? undefined : full(site.workspace_id, now, from, at);
  if (now.state === "suspended") return { reason: "suspended", text: `This workspace is suspended, so nothing is taken in. ${writeTo("to sort it out")}` };
  if (now.state === "closed") return { reason: "stopped", text: "This workspace no longer exists." };
  return { reason: "stopped", text: now.state === "new" ? "This workspace has no plan yet, so nothing is taken in. An admin can choose one." : `The ${now.plan ? "plan" : "trial"} of this workspace has ended, so nothing is taken in any more. An admin can choose a plan.` };
}

/** Which of these have no room on the day they happened, and why. */
export async function refusals<T>(site: Pick<Site, "id" | "workspace_id">, from: From, items: T[], at: (item: T) => Date): Promise<Map<T, Refusal>> {
  const found = new Map<T, Refusal>();
  if (hosted()) for (const item of items) { const no = await refusal(site, from, at(item)); if (no) found.set(item, no); }
  return found;
}

/** Whoever floods the script, whose site id is public, must not push out what comes with a key. So that is measured without what came from browsers. */
async function full(workspaceId: string, now: Standing, from: From, at: Date): Promise<Refusal | undefined> {
  const { past, amount, trialEndsAt } = await roomOf(workspaceId, at), month = dayOf(at).slice(0, 7), browser = from === "browser" ? 0 : 1;
  const most = (past ? now.past! : ceilingIn(now, { trial_ends_at: trialEndsAt }, month, from === "browser")!) + (from === "payments" ? payments(now) : 0);
  const few = amount.events - browser * amount.browser < most;
  if (few && amount.bytes - browser * amount.browserBytes < most * EVENT_BYTES) return undefined;
  const more = from === "browser" && !past ? await roomForLaunch({ id: workspaceId, trial_ends_at: trialEndsAt }, now, at) : undefined;
  if (more) return full(workspaceId, more, from, at);
  const what = now.plan ? "plan" : "trial", way = now.plan && now.limit! >= plans.at(-1)!.events ? writeTo("for a larger one") : `An admin can choose a ${now.plan ? "larger " : ""}plan.`;
  if (past) return { reason: "full", text: `The ${what} of this workspace has no more room for events from before it was made. ${way}` };
  const when = month === dayOf(new Date()).slice(0, 7) ? `until ${monthAfter(month).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}` : `for ${new Date(`${month}-01`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}`;
  // Few events with a lot in them fill a month as well, and whoever reads that they sent too many looks for the mistake in the wrong place.
  return { reason: "full", text: `This workspace has taken in far more ${few ? `data than its ${what} has room for, which is ${EVENT_BYTES / 1_000} kB for each event` : `than its ${what} holds`}, so nothing more is taken in ${when}. ${way}` };
}
