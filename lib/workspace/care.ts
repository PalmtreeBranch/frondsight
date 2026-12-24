import { endSubscription, refreshSubscription, repairSubscriptions } from "../billing/billing.ts";
import { filled } from "../billing/month.ts";
import { AGREEMENT_YEARS, ALONE_DAYS, PAST_DUE_DAYS, TRIALS_MONTHS } from "../billing/plans.ts";
import { botMonth } from "../bots/count.ts";
import { sql, tx } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { mailReady, sendMail } from "../mail.ts";
import { printable } from "../operator-notes.ts";
import { billingReady, operator, supportEmail } from "../operator.ts";
import { launchWaits } from "../usage/launch.ts";
import { usageOf } from "../usage/meter.ts";
import { watchServer } from "../watch.ts";
import { closeOver, dayOf, dropPeople, isOver, later, openWorkspace, owes, removeClosed } from "./close.ts";
import { tell } from "./notices.ts";
import { ceilingIn, forgetStanding, standingOf, WORKSPACE, type WorkspaceRow } from "./standing.ts";

/**
 * What a hosted install does for its workspaces by itself. Every part can be done again after a crash, or by two processes at
 * once. All dates follow from what is stored, so a server that stood still for two weeks goes on with what is due now, and
 * deletes nothing that nobody was warned of.
 */

const MINUTE = 60_000;
/** So many days before it happens we write that it will. */
const BEFORE = { trial: 3, gift: 7, deleting: 14 };

const failed = (what: string, error: unknown) => console.error(`[frondsight] ${what}:`, printable(error instanceof Error ? error.message : String(error)));
const attempt = async <T>(what: string, work: () => Promise<T>): Promise<T | undefined> => { try { return await work(); } catch (error) { failed(what, error); } };
/** One that fails stops none of the others. When the time does not suffice for all, the rest has its turn in another round, because their order is a different one every time. */
async function each(rows: WorkspaceRow[], ms: number, what: string, work: (row: WorkspaceRow) => Promise<unknown>): Promise<void> {
  const end = Date.now() + ms;
  for (const row of rows) { if (Date.now() >= end) return; await attempt(`${what} of workspace ${row.id}`, () => work(row)); }
}
/** Yes for one process, and then no for so many minutes. */
const turn = async (name: string, now: Date, minutes: number) => !!(await sql(
  "insert into frondsight.leases as l (name, holder, until) values ($1, 'care', $2) on conflict (name) do update set until = excluded.until where l.until <= $3 returning 1", [name, new Date(now.getTime() + minutes * MINUTE), now])).length;

const overdue = (row: WorkspaceRow, now: Date) => owes(row) && !!row.past_due_since && later(row.past_due_since, PAST_DUE_DAYS) < now;

/** Writes down when a workspace was over, and takes it back when it is not. Gives back all about which nothing is in doubt. */
async function ends(now: Date): Promise<WorkspaceRow[]> {
  const rows = await sql<WorkspaceRow>(`${WORKSPACE} where w.closed_at is null order by random()`), settled: WorkspaceRow[] = [];
  // The ones that need an answer from Stripe come last, so a Stripe that is slow holds up nobody else.
  await each(rows.sort((a, b) => +overdue(a, now) - +overdue(b, now)), 3 * MINUTE, "the end", async found => {
    let row: WorkspaceRow | undefined = found;
    // Somebody may have paid by now. Otherwise the plan ends at Stripe first, or it would go on asking for money.
    for (const step of [refreshSubscription, endSubscription]) if (row && overdue(row, now)) { await step(row.id); row = await openWorkspace(row.id); }
    if (!row || overdue(row, now)) return;
    const over = !!standingOf(row, row, true, now).endedAt;
    if (over === !row.ended_at) {
      await sql("update frondsight.workspaces set ended_at = $2 where id = $1 and (ended_at is null) = $3", [row.id, over ? now : null, over]);
      forgetStanding(row.id);
    }
    settled.push(row);
  });
  return settled;
}

/** What the admins of a workspace have to know now, and what each message is about. */
async function due(row: WorkspaceRow, now: Date): Promise<[kind: string, period: string][]> {
  const held = !!row.suspended_at, stands = standingOf({ ...row, suspended_at: null }, row, true, now), { state, until, endedAt, stopsAt, deletesAt, limit } = stands, list: [string, string][] = [];
  if (endedAt) {
    // Only the last one that is due. After a month without a mail server nobody needs to read all three.
    const last = later(deletesAt!, -BEFORE.deleting) <= now ? "deleting" : held || state === "new" ? undefined : stopsAt! <= now ? "stopped" : "ended";
    return last && row.ended_at ? [[last, dayOf(endedAt)]] : [];
  }
  if (held) return [];
  if (state === "trial" && later(until!, -BEFORE.trial) <= now) list.push(["trial-ending", dayOf(until!)]);
  if (stands.gift && until && later(until, -BEFORE.gift) <= now && standingOf(row, row, true, until).state !== "open") list.push(["gift-ending", dayOf(until)]);
  if (owes(row) && row.past_due_since) list.push(["payment-failed", dayOf(row.past_due_since)]);
  if (limit) {
    const usage = await usageOf(row.id, now), { month, events } = usage, { all, servers } = filled(usage), most = ceilingIn(stands, row, month, true)!, others = ceilingIn(stands, row, month)!;
    // When the next page view makes room for a launch, nothing has stopped, and nobody should read that it has.
    if (all >= most && !(await launchWaits(row, stands, now))) list.push(["usage-full", `${month}/${most}`]);
    else {
      if (all >= others && most > others) list.push(["usage-launch", month]);
      // Whoever reads that nothing more comes in from their servers has read that the plan is used up.
      else if (servers < others && events >= limit * 0.8) list.push([events >= limit ? "usage-100" : "usage-80", `${month}/${limit}`]);
      if (servers >= others) list.push(["usage-servers", `${month}/${others}`]);
    }
    // Visits of bots have as much room again, beside the events.
    if ((await botMonth(row.id, now)).used > limit) list.push(["bots-full", `${month}/${limit}`]);
  }
  return list;
}

/** A message that nobody took is tried again after an hour, then after two and so on up to a day, or a dead mailbox would get one every five minutes. */
const waits = new Map<string, { until: number; hours: number }>();
async function messages(rows: WorkspaceRow[], now: Date): Promise<void> {
  let up = true;
  // One that is not due any more is never sent, so nothing else would take it out of here.
  for (const [key, { until }] of waits) if (later(new Date(until), 1) < now) waits.delete(key);
  await each(rows, 5 * MINUTE, "the messages", async ({ id }) => {
    // Read again, because somebody may have chosen a plan since this round began.
    const row = up ? await openWorkspace(id) : undefined;
    for (const [kind, period] of row ? await due(row, now) : []) {
      const key = `${id} ${kind} ${period}`, wait = waits.get(key);
      if (!up || (wait && wait.until > now.getTime())) continue;
      const outcome = await tell(row!, kind, { period, now }), hours = Math.min(24, (wait?.hours ?? 0.5) * 2);
      if (outcome === "refused") waits.set(key, { until: now.getTime() + hours * 60 * MINUTE, hours }); else waits.delete(key);
      up = outcome !== "down";
    }
  });
}

/** What is kept for a time, and no longer. */
async function tidy(now: Date): Promise<void> {
  const backups = operator()?.backupDays, old: [text: string, ...values: unknown[]][] = [
    ["delete from frondsight.mail_links where expires_at < $1", now],
    ["delete from frondsight.invitations where expires_at < $1", now],
    ["delete from frondsight.trials where used_at < $1::timestamptz - $2::int * interval '1 month'", now, TRIALS_MONTHS],
    ["delete from frondsight.agreements where workspace_deleted_at < $1::timestamptz - $2::int * interval '1 year'", now, AGREEMENT_YEARS],
    ["delete from frondsight.operator_notes where sent_at < $1", later(now, -90)],
    // What a process had claimed when it died, with the id of a customer in its name. The holder is an id then, and a word for the dates in the same table.
    // The database set the end by its own clock, so that clock is asked. By another one, something that is still held could go.
    ["delete from frondsight.leases where holder ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' and until < now() - interval '1 day'"],
    ["update frondsight.members m set alone_since = case when alone_since is null then $1::timestamptz end where (alone_since is null) <> exists (select 1 from frondsight.workspace_members p where p.member_id = m.id)", now],
  ];
  // A backup that is put back brings back what was deleted since, so this is known for as long as there is one.
  if (backups !== undefined) old.push(["delete from frondsight.removed where at < $1", later(now, -backups - 7)]);
  for (const [text, ...values] of old) await attempt("could not tidy up", () => sql(text, values));
  const alone = await sql<{ id: string }>("select id from frondsight.members where alone_since <= $1", [later(now, -ALONE_DAYS)]);
  if (alone.length) await tx(db => dropPeople(db, alone.map(({ id }) => id), now));
}

/**
 * Everything new for the operator in one mail, at most once a day. After one that was not taken it is tried again in an hour.
 * A note waits for ten minutes first, because a deletion takes its own back when its last message is out.
 */
async function tellSupport(now: Date): Promise<void> {
  const to = supportEmail(), name = "care:notes";
  const notes = to && mailReady() ? await sql<{ key: string; text: string; noted_at: Date }>("select key, text, noted_at from frondsight.operator_notes where sent_at is null and noted_at < $1 order by noted_at, key limit 200", [new Date(now.getTime() - 10 * MINUTE)]) : [];
  if (!notes.length || !(await turn(name, now, 24 * 60))) return;
  try {
    await sendMail(to!, {
      subject: notes.length === 1 ? "Something needs a look" : `${notes.length} things need a look`, intro: "This was noted since the last mail like this one. There is at most one a day. The log has it at once.",
      lines: notes.map(note => ({ text: `${dayOf(note.noted_at)}: ${note.text}` })), why: "You get this because this address is SUPPORT_EMAIL of this service.",
    });
  } catch (error) { await sql("update frondsight.leases set until = $2 where name = $1", [name, new Date(now.getTime() + 60 * MINUTE)]); throw error; }
  // Whatever has a new text since then goes out with the next one.
  await sql("update frondsight.operator_notes n set sent_at = $1 from unnest($2::text[], $3::text[]) as told (key, text) where n.key = told.key and n.text = told.text", [now, notes.map(note => note.key), notes.map(note => note.text)]);
}

/** One round: the plans, the ends, the messages, the deleting, and then what is old. The scheduler starts one every five minutes. */
export async function careForWorkspaces(now: Date): Promise<void> {
  if (!hosted()) return;
  await attempt("could not compare the plans with Stripe", () => repairSubscriptions(now));
  // Without billing nothing ends, and nothing is written down. A key that is missing for a day must not give everybody a new time.
  if (billingReady()) {
    const rows = (await attempt("could not look at the workspaces", () => ends(now))) ?? [];
    await messages(rows, now);
    await each(rows.filter(row => isOver(row, now)), 3 * MINUTE, "closing", row => closeOver(row.id, now));
  }
  await attempt("could not delete what is closed", () => removeClosed(now, 10 * MINUTE));
  await attempt("could not tidy up", () => tidy(now));
  await attempt("could not look after the server", async () => { if (await turn("care:watch", now, 58)) await watchServer(); });
  await attempt("could not write to the operator", () => tellSupport(now));
}
