import { readFile } from "node:fs/promises";
import { text as readAll } from "node:stream/consumers";
import { resetLink } from "../lib/accounts/links.ts";
import { ownerOf } from "../lib/auth/rights.ts";
import { checkEmail } from "../lib/auth/rules.ts";
import { cancelPlan } from "../lib/billing/billing.ts";
import { LINK_HOURS, planById, RESET_HOURS, sizes } from "../lib/billing/plans.ts";
import { checkBilling, setUpBilling } from "../lib/billing/setup.ts";
import { isUuid, one, sql, tx } from "../lib/core/db.ts";
import { hosted, publicUrl } from "../lib/core/env.ts";
import { sha256 } from "../lib/core/secret.ts";
import { checkStart } from "../lib/core/start.ts";
import { target } from "../lib/domain/name.ts";
import { namesOfAll } from "../lib/domain/names.ts";
import { viewOf } from "../lib/domain/say.ts";
import { ago, bytes, count, date, percent, several } from "../lib/format.ts";
import { inviteLink, letIn, ownSiteOf, ownWorkspace } from "../lib/launch/own.ts";
import { mailProblem, mailReady, sendMail } from "../lib/mail.ts";
import { billingReady, supportEmail } from "../lib/operator.ts";
import { printable } from "../lib/operator-notes.ts";
import { usageByMonth, usageOf } from "../lib/usage/meter.ts";
import { closeWorkspace, reopenSite, reopenWorkspace } from "../lib/workspace/close.ts";
import { writeToAdmins } from "../lib/workspace/notices.ts";
import { forgetStanding, standingOf, WORKSPACE, type WorkspaceRow } from "../lib/workspace/standing.ts";
import { adminsOf, homeWorkspace } from "../lib/workspace/workspaces.ts";
import { applyRemovals, exportRemovals } from "./removals.ts";

/** The commands of whoever runs FrondSight as a service with many customers. scripts/frondsight.ts starts them. */

export type Say = (line: string) => void;
interface Command {
  usage: string; about: string; /** How many words it takes. */ words: [least: number, most: number]; /** The one flag it knows. */ flag?: string;
  /** How it is written on an install of one's own, where all others have nothing to do. */ own?: Pick<Command, "usage" | "words">;
  /** `out` prints as it is, for what goes into a file. `note` stays out of that file. */
  run(words: string[], say: Say, flag: boolean, out: Say, note: Say): Promise<void>;
}

const day = (at: Date) => date(at, "UTC");
const month = (of: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${of}-01T00:00:00Z`));
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The last column keeps its length, because a name can be long. */
function columns(rows: string[][], indent = ""): string[] {
  const widths = rows[0]?.map((_, at) => Math.max(...rows.map(row => row[at].length))) ?? [];
  return rows.map(row => indent + row.map((cell, at) => (at < row.length - 1 ? cell.padEnd(widths[at]) : cell)).join("  ").trimEnd());
}
function whole(word: string, most: number, what: string): number {
  if (!/^\d+$/.test(word) || Number(word) < 1 || Number(word) > most) throw new Error(`Write a whole number of ${what} from 1 to ${count(most)}.`);
  return Number(word);
}

const standsNow = (row: WorkspaceRow) => standingOf(row, row, billingReady());
/** A few words, for a list. */
function label(row: WorkspaceRow): string { const { state, plan, limit } = standsNow(row); return [state.replace("_", " "), plan && limit && `${count(limit)} events`].filter(Boolean).join(", "); }
/** How a workspace stands, in sentences. After a change they say what follows from it. */
function stands(row: WorkspaceRow): string {
  const { state, plan, gift, limit, collects, until, cancels, endedAt, stopsAt, deletesAt } = standsNow(row);
  const what = `${count(limit ?? 0)} events a month${gift ? ", as a gift" : ""}.`;
  switch (state) {
    case "closed": return `Closed since ${day(row.closed_at!)}. For its people it no longer exists.${row.delete_after ? ` Its data is deleted from ${day(row.delete_after)} on.` : ""}`;
    case "suspended": return `Suspended since ${day(row.suspended_at!)}: ${(row.suspended_for ?? "no reason was written down").replace(/\.+$/, "")}. Nobody can read its reports, and nothing is taken in.${deletesAt ? ` Its time goes on meanwhile, so it is deleted from ${day(deletesAt)} on.` : ""}`;
    case "open": return billingReady() ? "Open without a plan, a limit or an end." : "Open without a limit, because this install has no plans.";
    case "trial": return `In its trial until ${day(until!)}.`;
    case "active": return `${what} ${!until ? "It has no end." : cancels ? `It ends on ${day(until)}.` : `It renews on ${day(until)}.`}`;
    case "past_due": return `${what} A payment is open. Without it, the plan counts as ended after ${day(until!)}.`;
    case "new": return `Without a plan since ${day(endedAt!)}, so nothing is taken in. It is deleted from ${day(deletesAt!)} on.`;
    case "ended": return `Its ${plan ? "plan" : "trial"} ended on ${day(endedAt!)}, so nobody can read its reports. ${collects ? `Events are taken in until ${day(stopsAt!)}` : `No events have been taken in since ${day(stopsAt!)}`}, and it is deleted from ${day(deletesAt!)} on.`;
  }
}

/** What a gift holds, in words. One that nobody knows any more goes by its id. */
const eventsOf = (id: string) => { const plan = planById(id); return plan ? `${count(plan.events)} events a month` : id; };
/** The workspace with this id, or a sentence with the way to the right one. A closed one only for a command that says so. */
async function find(id: string, closed = false): Promise<WorkspaceRow> {
  if (!isUuid(id)) throw new Error(`"${id}" is not the id of a workspace. Look it up with: workspaces ${id}`);
  const row = await one<WorkspaceRow>(`${WORKSPACE} where w.id = $1`, [id]);
  if (row?.closed_at && !closed) throw new Error(`${row.name} is closed since ${day(row.closed_at)}. To bring it back first: reopen ${id}`);
  if (row) return row;
  const gone = await one<{ at: Date }>("select at from frondsight.removed where kind = 'workspace' and id = $1", [id.toLowerCase()]);
  throw new Error(gone ? `This workspace was deleted on ${day(gone.at)}.` : "There is no workspace with this id.");
}
/** Changes columns of a workspace that is not closed, and says how it stands afterwards. */
async function change(id: string, set: string, values: unknown[], say: Say, and = "true"): Promise<boolean> {
  const { length } = await sql(`update frondsight.workspaces set ${set} where id = $1 and closed_at is null and ${and} returning id`, [id, ...values]);
  forgetStanding(id);
  if (length) await tellHow(id, say);
  return !!length;
}
const tellHow = async (id: string, say: Say) => { const row = await find(id, true); say(`${row.name} (${row.id})`); say(stands(row)); };

/** Whoever types the command hears at once when nobody could be told, and whom to write to by hand. */
async function tellAdmins(id: string, kind: string, facts: Record<string, string>, say: Say) {
  const told = await writeToAdmins(id, kind, facts), admins = (await adminsOf(id)).map(admin => admin.email);
  say(told ? `A mail went to its admins: ${admins.join(", ")}.` : admins.length ? `Its admins could not be told by mail. Write to them yourself: ${admins.join(", ")}.` : "It has no admin who could be told.");
}

async function workspaces(words: string[], say: Say) {
  const text = words.join(" ").trim();
  const rows = await sql<WorkspaceRow>(
    `select * from (${WORKSPACE}) x where $1 = '' or id::text = lower($1) or strpos(lower(name), lower($1)) > 0 or $1 in (customer_id, subscription_id)
       or exists (select 1 from frondsight.sites s where s.workspace_id = x.id and (s.id = $1 or strpos(lower(s.name), lower($1)) > 0 or strpos(lower(array_to_string(s.hostnames, ' ')), lower($1)) > 0))
       or exists (select 1 from frondsight.site_names n join frondsight.sites s on s.id = n.site_id where s.workspace_id = x.id and strpos(n.name, lower($1)) > 0)
       or exists (select 1 from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = x.id and strpos(m.email, lower($1)) > 0)
       or exists (select 1 from frondsight.invitations i where i.workspace_id = x.id and strpos(i.email, lower($1)) > 0)
       or exists (select 1 from frondsight.agreements a where a.workspace_id = x.id and strpos(lower(a.company), lower($1)) > 0)
     order by created_at, id`, [text]);
  const use = await Promise.all(rows.map(row => usageOf(row.id)));
  if (rows.length) {
    for (const line of columns([["Id", "Standing", "Events this month", "Name"], ...rows.map((row, at) => { const { limit } = standsNow(row); return [row.id, label(row), `${count(use[at].events)}${limit === null ? "" : ` of ${count(limit)}`}`, printable(row.name)]; })])) say(line);
    const states = Map.groupBy(rows, row => standsNow(row).state);
    say(""); say(`${several(rows.length, "workspace")}: ${[...states].map(([state, { length }]) => `${count(length)} ${state.replace("_", " ")}`).join(", ")}.`);
  } else say(text ? `No workspace fits "${text}".` : "There is no workspace yet.");
  // Somebody who writes for help may have an account and be in none.
  if (text) for (const { email } of await sql<{ email: string }>("select email from frondsight.members m where strpos(email, lower($1)) > 0 and not exists (select 1 from frondsight.workspace_members p where p.member_id = m.id) order by email", [text])) say(`${email} has an account and is in no workspace.`);
}

/** The names of the sites that somebody is in for, and empty when that is every one. */
const theirSites = (row: string) => `(select string_agg(coalesce(s.name, 'a deleted site'), ', ' order by l.n) from unnest(${row}.only_sites) with ordinality as l(id, n) left join frondsight.sites s on s.id = l.id and s.workspace_id = ${row}.workspace_id) as sites`;

async function workspace([id]: string[], say: Say) {
  const row = await find(id, true), now = Date.now(), { limit } = standsNow(row), use = await usageOf(row.id);
  const list = (title: string, rows: string[][]) => { if (!rows.length) return; say(""); say(title); for (const line of columns(rows.map(cells => cells.map(printable)), "  ")) say(line); };
  say(row.name); say(row.id); say(""); say(stands(row));
  say([`Made on ${day(row.created_at)}.`, row.trial_ends_at && row.trial_ends_at > row.created_at && `Trial until ${day(row.trial_ends_at)}.`,
    row.gift_plan && `Gift: ${eventsOf(row.gift_plan)}${row.gift_until ? ` until ${day(row.gift_until)}` : " without an end"}.`, row.lifted_until && +row.lifted_until > now && `Lifted until ${day(row.lifted_until)}.`, row.self_lifted_at && `A launch made room on ${day(row.self_lifted_at)}.`].filter(Boolean).join(" "));
  say(`${count(use.events)}${limit === null ? " events" : ` of ${count(limit)} events`} in ${month(use.month)}${limit === null ? "" : ` (${percent(use.events / limit)})`}, ${bytes(use.bytes)}.${use.refused ? ` ${count(use.refused)} were refused.` : ""}${use.past ? ` Besides those, ${count(use.past)} from before it was made.` : ""}`);
  const agreement = await one("select company, country, company_number, accepted_by, accepted_at from frondsight.agreements where workspace_id = $1 order by accepted_at desc limit 1", [row.id]);
  if (agreement) say(`Agreement with ${[agreement.company, agreement.country, agreement.company_number].filter(Boolean).join(", ")}. Accepted by ${agreement.accepted_by} on ${day(agreement.accepted_at)}.`);
  if (row.customer_id) say(`Stripe: ${[row.customer_id, row.subscription_id, row.status].filter(Boolean).join(", ")}. Asked ${ago(row.checked_at, now).toLowerCase()}.`);

  const owns = await ownerOf(row.id);
  list("People", (await sql(`select m.id, m.email, p.role, p.created_at, ${theirSites("p")} from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by p.created_at, m.email`, [row.id])).map(person => [person.email, person.id === owns?.id ? "owner" : person.role, `since ${day(person.created_at)}`, ...(person.sites ? [`only ${person.sites}`] : [])]));
  list("Invited", (await sql(`select i.email, i.role, i.expires_at, m.email as by, ${theirSites("i")} from frondsight.invitations i join frondsight.members m on m.id = i.invited_by where i.workspace_id = $1 order by i.created_at`, [row.id])).map(person => [person.email, person.role, `until ${day(person.expires_at)}`, `by ${person.by}`, ...(person.sites ? [`only ${person.sites}`] : [])]));

  const sites = await sql("select s.id, s.name, s.closed_at, s.delete_after, last.ts from frondsight.sites s left join lateral (select e.ts from frondsight.events e where e.site_id = s.id order by e.ts desc limit 1) last on true where s.workspace_id = $1 order by s.created_at, s.id", [row.id]);
  const reads = await sql(`select site_id, 'Database ' || name as what, enabled, last_ok_at, last_error from frondsight.sources where site_id = any($1) union all select site_id, 'Stripe', true, ok_at, error from frondsight.stripe_connections where site_id = any($1) order by 1, 2`, [sites.map(site => site.id)]);
  list("Sites", sites.map(site => [site.id, site.name, site.closed_at ? `closed since ${day(site.closed_at)}, deleted from ${day(site.delete_after)} on` : site.ts ? `last event ${ago(site.ts, now).toLowerCase()}` : "no event yet"]));
  list("What they read", reads.map(read => [read.site_id, read.what, !read.enabled ? "switched off" : read.last_error ? `error: ${read.last_error}` : read.last_ok_at ? `read ${ago(read.last_ok_at, now).toLowerCase()}` : "not read yet"]));
  // In the words that stand on their page.
  if (target()) list("Names of their own", (await namesOfAll(sites.map(site => site.id))).map(name => [name.site_id, name.name, viewOf(name, target(), "UTC").says]));
  list("Events by month", (await usageByMonth(row.id)).filter(item => item.events || item.refused).map(item => [month(item.month), count(item.events), item.refused ? `${count(item.refused)} refused` : ""]));
  list("Messages to its admins", (await sql("select kind, period, sent_at from frondsight.notices where workspace_id = $1 order by sent_at desc, kind limit 20", [row.id])).map(notice => [`${day(notice.sent_at)}`, notice.kind, notice.kind === "announcement" ? "" : notice.period]));
}

async function gift([id, word, months]: string[], say: Say) {
  const row = await find(id), number = word.replace(/[,._]/g, ""), plan = sizes.find(size => size.id === word.toLowerCase() || String(size.events) === number);
  if (word === "off") {
    if (!(await change(id, "gift_until = now()", [], say, "gift_plan is not null and (gift_until is null or gift_until > now())"))) throw new Error(`${row.name} has no gift that still runs.`);
    return;
  }
  if (!plan) throw new Error(`There is no plan with ${/^\d+$/.test(number) ? count(Number(number)) : `"${word}"`} events. Write ${sizes.map(size => size.events).join(", ")}, or off to end a gift.`);
  await change(id, "gift_plan = $2, gift_until = now() + $3::int * interval '1 month', ended_at = null", [plan.id, months === undefined ? null : whole(months, 120, "months")], say);
  if (!billingReady()) say("This install has no plans yet. The gift counts from the day it has.");
  else if (row.subscription_id && !["none", "canceled", "incomplete_expired"].includes(row.status)) say("The plan it pays for goes on besides, and the larger of the two counts. Only an admin of the workspace, or you at Stripe, can end the payments.");
}

async function trial([id, days]: string[], say: Say) {
  const before = await find(id), wanted = whole(days, 365, "days");
  await change(id, "trial_ends_at = greatest(trial_ends_at, now() + $2::int * interval '1 day'), ended_at = null", [wanted], say);
  if (before.trial_ends_at && +before.trial_ends_at > Date.now() + wanted * 86_400_000) say("Its trial already lasts longer than that, so it stays as it was.");
  if (!before.trial_ends_at && billingReady()) say("It had no end before. From now on it needs a plan when the trial is over.");
}

async function lift([id]: string[], say: Say) {
  const row = await find(id);
  if (standsNow(row).limit === null) throw new Error(`${row.name} has no limit that could be lifted. ${stands(row)}`);
  await change(id, "lifted_until = date_trunc('month', now() at time zone 'UTC' + interval '1 month') at time zone 'UTC'", [], say);
  const after = await find(id), { ceiling } = standsNow(after);
  say(`Until ${day(new Date(+after.lifted_until! - 1))} it can take in up to ${count(ceiling!)} events a month. What was turned away before stays lost.`);
}

async function suspend([id, ...words]: string[], say: Say) {
  const row = await find(id), why = printable(words.join(" "));
  let failed: string | undefined;
  await sql("update frondsight.workspaces set suspended_at = coalesce(suspended_at, now()), suspended_for = $2 where id = $1", [id, why]);
  forgetStanding(id);
  try { await cancelPlan(id); } catch (error) { failed = reason(error); }
  await tellHow(id, say);
  say("Sign-ins stay, and so does the data. It counts everywhere within ten seconds.");
  const { cancel_at, period_end, status } = await find(id);
  if (["active", "trialing", "past_due", "unpaid", "paused"].includes(status) && !failed) say(`Its plan is cancelled and ends on ${day(cancel_at ?? period_end ?? new Date())}. Nothing is paid back by itself.`);
  // Whoever repeats the command after an error would write a second time.
  if (!row.suspended_at) await tellAdmins(id, "suspended", { reason: why }, say);
  if (failed) throw new Error(`Its plan could not be cancelled, so it is still paid for: ${failed} Run the command again, or cancel the plan at Stripe.`);
}

async function resume([id]: string[], say: Say) {
  const row = await find(id);
  if (!(await change(id, "suspended_at = null, suspended_for = null", [], say, "suspended_at is not null"))) throw new Error(`${row.name} is not suspended.`);
  if (row.cancel_at && +row.cancel_at > Date.now()) say(`Its plan was cancelled and ends on ${day(row.cancel_at)}, unless an admin of the workspace keeps it.`);
  await tellAdmins(id, "resumed", {}, say);
}

async function close([id]: string[], say: Say) {
  await find(id); await closeWorkspace(id); await tellHow(id, say);
  say(`Until then you can bring it back: reopen ${id}`);
}
async function reopen([id]: string[], say: Say) {
  const row = await find(id, true);
  if (!row.closed_at) throw new Error(`${row.name} is not closed.`);
  await reopenWorkspace(id); await tellHow(id, say); await tellAdmins(id, "resumed", {}, say);
}
async function reopenOne([id]: string[], say: Say) {
  await reopenSite(id);
  const site = await one<{ name: string; workspace_id: string }>("select name, workspace_id from frondsight.sites where id = $1", [id]), row = await find(site!.workspace_id, true);
  say(`The site ${site!.name} (${id}) of ${row.name} is back. Nobody was told by mail.`);
  if (row.closed_at) say(`Its workspace is still closed. To bring that back as well: reopen ${row.id}`);
}

async function admin([id, address]: string[], say: Say, sure: boolean) {
  const row = await find(id), email = checkEmail(address);
  const member = await one<{ id: string; role: string | null }>("select m.id, p.role from frondsight.members m left join frondsight.workspace_members p on p.member_id = m.id and p.workspace_id = $2 where m.email = $1", [email, id]);
  if (!member) throw new Error(`Nobody signs in as ${email}. They have to sign up first, or an admin of the workspace invites them.`);
  if (member.role === "admin") { say(`${email} is an admin of ${row.name} already.`); return; }
  // One wrong letter would open everything to a stranger.
  if (!member.role && !sure) throw new Error(`${email} has an account and is not in ${row.name}. As an admin they read and change everything in it. If you know who that is: admin ${id} ${email} --yes`);
  await tx(async db => {
    // The same order as everywhere: the workspace first, then its people.
    await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [id]);
    await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin') on conflict (workspace_id, member_id) do update set role = 'admin', only_sites = null", [id, member.id]);
  });
  say(`${email} is now an admin of ${row.name}${member.role ? "" : ", and was not in it before"}. Nobody was told by mail.`);
  const others = (await adminsOf(id)).filter(person => person.email !== email).map(person => person.email);
  if (others.length) say(`Admins besides: ${others.join(", ")}.`);
}

/**
 * Hands a workspace over without asking its owner, who may be gone. Whoever had it stays an admin. An install of one's own has
 * only one, so its id can be left out, and there somebody becomes an admin with it: nobody else could make them one.
 */
async function owner(words: string[], say: Say, sure: boolean) {
  const own = !hosted(), [id, address] = own && words.length < 2 ? [await homeWorkspace(), words[0]] : words, row = await find(id), email = checkEmail(address), called = own ? "this install" : row.name;
  const before = await tx(async db => {
    // The same order as everywhere: the workspace first, then its people.
    await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [id]);
    const [them] = (await db.query("select m.id, p.role from frondsight.members m left join frondsight.workspace_members p on p.member_id = m.id and p.workspace_id = $2 where m.email = $1", [email, id])).rows, had = await ownerOf(id, db);
    if (!them) throw new Error(`Nobody signs in as ${email}.${own ? " An admin has to add them first." : " They have to sign up first, or an admin of the workspace invites them."}`);
    if (them.role !== "admin" && !own) throw new Error(`${email} is no admin of ${row.name}. First: admin ${id} ${email}`);
    if (them.role !== "admin" && !sure) throw new Error(`${email} is no admin here, and the owner is one. As an admin they read and change everything. If that is right: owner ${email} --yes`);
    if (them.role !== "admin") await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin') on conflict (workspace_id, member_id) do update set role = 'admin', only_sites = null", [id, them.id]);
    await db.query("update frondsight.workspaces set owner_id = $2 where id = $1", [id, them.id]);
    return had;
  });
  if (before?.email === email) { say(`${email} owns ${called} already.`); return; }
  say(`${email} owns ${called} now.${before ? ` Before that it was ${before.email}, who stays an admin.` : ""}`);
  if (!own) return tellAdmins(id, "owner", { to: email, ...(before ? { was: before.email } : {}) }, say);
  const others = (await adminsOf(id)).filter(person => person.email !== email).map(person => person.email);
  say(`Nobody was told by mail.${others.length ? ` Tell the other admins yourself: ${others.join(", ")}.` : ""}`);
}

async function link([address]: string[], say: Say) {
  const email = checkEmail(address);
  if (!publicUrl()) throw new Error("Set PUBLIC_URL first, because the link begins with it.");
  const url = await resetLink(email);
  if (!url) throw new Error(`Nobody signs in as ${email}.`);
  say(`A new password for ${email}. The link works once, for ${several(RESET_HOURS, "hour")}:`); say(url);
  say("Send it to that address and to nobody else. Whoever opens it gets into everything this person can see.");
}

async function mail([address]: string[], say: Say) {
  const email = checkEmail(address);
  await sendMail(email, { subject: "A test from FrondSight", intro: "This is how mail from this service arrives.", lines: [], why: "You get this because whoever runs the service is trying out its mail." });
  say(`The mail server took a message for ${email}. Look at how it arrives: not among the spam, from the right sender, and an answer goes to ${supportEmail() ?? "SUPPORT_EMAIL, which is not set yet"}.`);
}

async function announce([file]: string[], say: Say, send: boolean) {
  const text = (file === "-" ? await readAll(process.stdin) : await readFile(file, "utf8")).trim(), period = sha256(text);
  if (!text) throw new Error("The text is empty.");
  const rows = await sql<{ id: string; name: string; suspended: boolean; has: boolean }>("select w.id, w.name, w.suspended_at is not null as suspended, exists (select 1 from frondsight.notices n where n.workspace_id = w.id and n.kind = 'announcement' and n.period = $1) as has from frondsight.workspaces w where w.closed_at is null order by w.created_at, w.id", [period]);
  const waiting = rows.filter(row => !row.has && !row.suspended), has = rows.filter(row => row.has).length, out = rows.length - waiting.length - has;
  const rest = `${has ? ` ${count(has)} got it before.` : ""}${out ? ` ${count(out)} suspended ${out === 1 ? "one is" : "ones are"} left out.` : ""}`;
  if (!send) {
    for (const line of text.split("\n")) say(line);
    say(""); say(`Nothing was sent. This goes to the admins of ${several(waiting.length, "workspace")}.${rest} To send it: the same command with --send`);
    return;
  }
  if (!mailReady()) throw new Error("Email needs SMTP_URL and MAIL_FROM on the server.");
  const problem = waiting.length ? await mailProblem() : undefined;
  if (problem) throw new Error(`Nothing was sent. The mail server does not answer as it should: ${problem}`);
  const missed: typeof rows = [];
  for (const row of waiting) if (!(await writeToAdmins(row.id, "announcement", { text }, period))) missed.push(row);
  say(`Sent to the admins of ${several(waiting.length - missed.length, "workspace")}.${rest}`);
  if (missed.length) throw new Error(`It reached nobody in ${several(missed.length, "workspace")}: ${missed.map(row => `${row.name} (${row.id})`).join(", ")}. Run the command again for those. Whoever has it does not get it twice.`);
}

/** The first way in for whoever runs the service. Nobody could sign up before everything is set, and a customer has a trial and a limit. */
async function account([address]: string[], say: Say, sure: boolean) {
  if (address === undefined) {
    const own = await ownWorkspace(), inside = own?.admins.filter(admin => admin.password).map(admin => admin.email) ?? [];
    if (!own) throw new Error("You have no account of your own here yet. This makes one: account you@example.com");
    if (!inside.length) throw new Error(`${own.admins[0].email} has an account, and nobody has chosen a password for it yet. This prints a link for that: account ${own.admins[0].email}`);
    say(`${new Intl.ListFormat("en-GB").format(inside)} can sign in to ${own.name}, your own workspace.`); return;
  }
  const email = checkEmail(address);
  if (!publicUrl()) throw new Error("Set PUBLIC_URL first, because the link begins with it.");
  const { own, made } = await letIn(email, sure), first = own.admins.some(admin => admin.email === email && !admin.password);
  say(made.workspace ? `${own.name} is your own workspace. It has no limit and no end, and ${email} is its admin.` : `${email} is ${made.place ? "now " : ""}an admin of ${own.name}, your own workspace${made.instead.length ? `, in place of ${new Intl.ListFormat("en-GB").format(made.instead)}, who never signed in` : ""}.`);
  say(`${first ? "Choose the password" : "For a new password"} here. The link works once, for ${several(RESET_HOURS, "hour")}:`); say((await resetLink(email))!);
  say(`Whoever opens it gets in as ${email}.${first ? "" : " Until then the password of before counts."}`);
}

async function ownSite(_: string[], say: Say) {
  const { id, made } = await ownSiteOf();
  say(`${made ? "Made a site" : "There is a site"} for the public pages of this service in your own workspace. It counts their visits once .env has this line, and after a start:`); say(`OWN_SITE=${id}`);
}

async function invite([address]: string[], say: Say) {
  const email = checkEmail(address), url = await inviteLink(email);
  say(`${email} can sign up with this link, also while strangers cannot. It works once, for ${several(LINK_HOURS, "hour")}:`); say(url);
  say("Send it to that address and to nobody else.");
}

const COMMANDS: Record<string, Command> = {
  workspaces: { usage: "[text]", about: "All workspaces, or those that fit a name, an address, a site or a Stripe customer.", words: [0, Infinity], run: workspaces },
  workspace: { usage: "<id>", about: "Everything about one: its people, sites, errors, use, dates and messages.", words: [1, 1], run: workspace },
  gift: { usage: "<id> <events|off> [months]", about: "Gives it a plan for nothing, such as 500000. Without months it has no end. \"off\" ends it now.", words: [2, 3], run: gift },
  trial: { usage: "<id> <days>", about: "Gives it a trial of so many days from today. It never gets shorter.", words: [2, 2], run: trial },
  lift: { usage: "<id>", about: "Lets it take in ten times its plan until the end of this month.", words: [1, 1], run: lift },
  suspend: { usage: "<id> <reason>", about: "Locks it at once and cancels its plan. Its admins read the reason.", words: [2, Infinity], run: suspend },
  resume: { usage: "<id>", about: "Ends that again.", words: [1, 1], run: resume },
  close: { usage: "<id>", about: "Deletes it, as an admin of it would. A week long it can be brought back.", words: [1, 1], run: close },
  reopen: { usage: "<id>", about: "Brings back a workspace that was closed.", words: [1, 1], run: reopen },
  "reopen-site": { usage: "<site>", about: "Brings back a site that was closed.", words: [1, 1], run: reopenOne },
  admin: { usage: "<id> <email>", about: "Makes somebody with an account an admin of it. First be sure who asks.", words: [2, 2], flag: "--yes", run: admin },
  owner: { usage: "<id> <email>", about: "Hands it over to another of its admins, when its owner is gone. First be sure who asks.", words: [2, 2], flag: "--yes", own: { usage: "<email>", words: [1, 2] }, run: owner },
  link: { usage: "<email>", about: "Prints a link for a new password.", words: [1, 1], run: link },
  mail: { usage: "<email>", about: "Sends a test.", words: [1, 1], run: mail },
  announce: { usage: "<file> [--send]", about: "Writes to the admins of every workspace. Without --send it only shows the text.", words: [1, 1], flag: "--send", run: announce },
  billing: { usage: "setup|check", about: "Makes products, prices and webhook at Stripe, or compares them with what is sold here.", words: [1, 1], run: async ([what], say) => {
    if (what !== "setup" && what !== "check") throw new Error("Write it like this: billing setup, or: billing check");
    await (what === "setup" ? setUpBilling : checkBilling)(say);
  } },
  removals: { usage: "export <since> | apply <file> [--yes]", about: "After a restore: takes away again what was taken away since.", words: [2, 2], flag: "--yes", run: async ([what, given], say, sure, out, note) => {
    if (what === "export") await exportRemovals(given, out, note);
    else if (what === "apply") await applyRemovals(given === "-" ? await readAll(process.stdin) : await readFile(given, "utf8"), sure, say);
    else throw new Error("Write it like this: removals export \"2026-12-20 14:00\", or: removals apply <file>");
  } },
  account: { usage: "[email]", about: "Makes your own account, with a workspace without a limit, and prints a link for its password.", words: [0, 1], flag: "--yes", run: account },
  "own-site": { usage: "", about: "Makes a site in your own workspace that counts visits to the public pages.", words: [0, 0], run: ownSite },
  invite: { usage: "<email>", about: "Prints a link to sign up with, also while strangers cannot sign up.", words: [1, 1], run: invite },
};
export const HELP = `For the service:\n${columns(Object.entries(COMMANDS).map(([name, { usage, about }]) => [`${name} ${usage}`, about]), "  ").join("\n")}`;

/** Runs a command of the operator. False when there is none with this name. What it throws is text for the terminal. */
export async function operate([name, ...given]: string[], out: Say = line => console.log(line), note: Say = line => console.error(line)): Promise<boolean> {
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) return false;
  const written = hosted() ? command : command.own;
  if (!written) throw new Error(`"${name}" belongs to FrondSight as a service with many customers, where HOSTED is on. This install is for one team, so there is nothing for it to do.`);
  const flag = !!command.flag && given.includes(command.flag), words = flag ? given.filter(word => word !== command.flag) : given;
  if (words.length < written.words[0] || words.length > written.words[1]) throw new Error(`Write it like this: ${name} ${written.usage}`);
  await checkStart();
  // Most of what is printed was written by customers. The space in front of a line is ours.
  const clean = (print: Say): Say => line => print(line.slice(0, line.length - line.trimStart().length) + safe(line));
  try { await command.run(words, clean(out), flag, out, clean(note)); }
  catch (error) { throw new Error(safe(reason(error))); }
  return true;
}
/** Without control characters, and without what stands between // and @ in an address, which is a name and a password. */
const safe = (text: string) => printable(text).replace(/:\/\/\S*@/g, "://");
