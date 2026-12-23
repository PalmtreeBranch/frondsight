import type { Role } from "../auth/rights.ts";
import { isRole } from "../auth/roles.ts";
import { checkEmail, checkPassword } from "../auth/rules.ts";
import { INVITE_DAYS } from "../billing/plans.ts";
import { isUuid, one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { hashPassword, randomToken, sha256 } from "../core/secret.ts";
import { limits } from "../ingest/ratelimit.ts";
import { billingReady } from "../operator.ts";
import { roomFor } from "../workspace/caps.ts";
import { lockedText, standingOf, WORKSPACE, type WorkspaceRow } from "../workspace/standing.ts";
import { countTry, dead, isToken, lookAt, mustBeHosted, pageLink } from "./links.ts";
import { countMail, invitationMail, mustSend, orWrite, sendNow } from "./mails.ts";
import { hasAccount, hold, holdMe, newMember, type Signed } from "./people.ts";

/**
 * Asking somebody into a workspace. The link goes to the address and to nobody else, not even to the admin, so it proves who
 * answers. Nothing here looks whether an address has an account before its owner is there, and then only the owner learns it.
 */

export interface Invitation { id: string; email: string; role: Role; /** Who sent it last. */ by: string; created_at: Date; expires_at: Date }
/** What is still waiting for an answer, for the admins of the workspace. */
export const openInvitations = (workspaceId: string) => sql<Invitation>("select i.id, i.email, i.role, m.email as by, i.created_at, i.expires_at from frondsight.invitations i join frondsight.members m on m.id = i.invited_by where i.workspace_id = $1 and i.expires_at > now() order by i.created_at, i.email", [workspaceId]);

const ANSWERED = "This invitation was answered or withdrawn in the meantime.";

/** What has to be right for an invitation. Asked before the mail goes out, and once more when the invitation is stored. */
async function mayInvite(db: Queryable, memberId: string, workspaceId: string, email: string) {
  const place = await hold(db, workspaceId, memberId, "people"), row: WorkspaceRow = (await db.query(`${WORKSPACE} where w.id = $1`, [place.id])).rows[0], now = standingOf(row, row, billingReady());
  if (!now.reports) throw new Error(lockedText(now));
  const [found] = (await db.query(`select (select email from frondsight.members where id = $3) as by, exists (select 1 from frondsight.invitations where workspace_id = $1 and email = $2 and expires_at > now()) as open,
    exists (select 1 from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and m.email = $2) as inside`, [place.id, email, memberId])).rows;
  if (found.inside) throw new Error(`${email} is in this workspace already.`);
  await roomFor("people", place.id, db, found.open ? 0 : 1);
  return { ...place, by: found.by as string, trial: now.state === "trial" };
}

/** Writes to somebody, and stores the invitation once the mail server has taken the mail. When it does not, nothing has changed, and an earlier link still works. */
async function send(memberId: string, workspaceId: string, email: string, role: Role, again?: string): Promise<void> {
  mustSend();
  const place = await tx(db => mayInvite(db, memberId, workspaceId, email));
  if (!(place.trial ? limits.inviteTrial : limits.invite).allow(place.id)) throw new Error(`This workspace has sent as many invitations as it can in a day. ${orWrite("Try again tomorrow")}`);
  countMail(email);
  const token = randomToken(32);
  await sendNow(email, invitationMail({ by: place.by, workspace: place.name, role, url: pageLink("join", token) }));
  await tx(async db => {
    await mayInvite(db, memberId, place.id, email);
    // Held, because whoever declines or deletes their account at this very moment does not hold the workspace, and would find it
    // back. The role that stands there now is the one that counts: another admin can have changed it while the mail was on its way.
    const [now] = again ? (await db.query("select role from frondsight.invitations where id = $1 for update", [again])).rows : [{ role }];
    if (!now) throw new Error(ANSWERED);
    await db.query(`insert into frondsight.invitations (workspace_id, email, role, token_hash, invited_by, expires_at) values ($1, $2, $3, $4, $5, now() + $6::int * interval '1 day')
      on conflict (workspace_id, email) do update set role = excluded.role, token_hash = excluded.token_hash, invited_by = excluded.invited_by, created_at = now(), expires_at = excluded.expires_at`, [place.id, email, now.role, sha256(token), memberId, INVITE_DAYS]);
  });
}
/** Asking somebody a second time takes the place of the first: the new role and the new link count. */
export async function invite(memberId: string, workspaceId: string, given: { email: unknown; role: unknown }): Promise<{ email: string; role: Role }> {
  mustBeHosted();
  const email = checkEmail(given.email), role = isRole(given.role) ? given.role : "viewer";
  await send(memberId, workspaceId, email, role);
  return { email, role };
}
/** The same invitation once more, from whoever presses the button, with seven new days. */
export async function inviteAgain(memberId: string, workspaceId: string, id: string): Promise<{ email: string }> {
  mustBeHosted();
  const row = await tx(async db => { const place = await hold(db, workspaceId, memberId, "people"); return isUuid(id) ? (await db.query("select id, email, role from frondsight.invitations where workspace_id = $1 and id = $2", [place.id, id])).rows[0] : undefined; });
  if (!row) throw new Error(ANSWERED);
  await send(memberId, workspaceId, row.email, row.role, row.id);
  return { email: row.email };
}
/** Also while the workspace is locked. */
export async function withdraw(memberId: string, workspaceId: string, id: string): Promise<{ email: string }> {
  mustBeHosted();
  return tx(async db => {
    const place = await hold(db, workspaceId, memberId, "people"), [row] = isUuid(id) ? (await db.query("delete from frondsight.invitations where workspace_id = $1 and id = $2 returning email", [place.id, id])).rows : [];
    if (!row) throw new Error(ANSWERED);
    return row;
  });
}

/* Whoever was asked */

/** Nobody is led into a workspace that is closed or suspended, or to sites that are all closed. Once a suspension is over, the invitation counts again. */
const OPEN = "i.expires_at > now() and w.closed_at is null and w.suspended_at is null and (i.only_sites is null or exists (select 1 from frondsight.sites s where s.workspace_id = i.workspace_id and s.id = any(i.only_sites) and s.closed_at is null))";

export interface Asked { id: string; workspace: string; role: Role; by: string; expires_at: Date }
/** The invitations for an address, for somebody who has proven that it is theirs. */
export const invitationsFor = (email: string) => sql<Asked>(`select i.id, w.name as workspace, i.role, m.email as by, i.expires_at from frondsight.invitations i join frondsight.workspaces w on w.id = i.workspace_id join frondsight.members m on m.id = i.invited_by
  where i.email = $1 and ${OPEN} order by i.created_at, i.id`, [email]);

export interface JoinPage {
  email: string; workspace: string; role: Role; by: string; expires_at: Date;
  /** What comes next: set a password, sign in with the account there is, sign out first because another account is signed in, or press the button. */
  step: "password" | "sign-in" | "sign-out" | "accept";
}
/** What the link of an invitation shows, without using it up. Undefined when it no longer works. */
export async function joinPage(token: unknown, memberId?: string): Promise<JoinPage | undefined> {
  if (!hosted() || !isToken(token)) return undefined;
  const row = await one(`select i.email, w.name as workspace, i.role, m.email as by, i.expires_at, (select id from frondsight.members where email = i.email) as owner
    from frondsight.invitations i join frondsight.workspaces w on w.id = i.workspace_id join frondsight.members m on m.id = i.invited_by where i.token_hash = $1 and ${OPEN}`, [sha256(token)]);
  if (!row) return undefined;
  const { owner, ...page } = row;
  return { ...page, step: memberId ? (memberId === owner ? "accept" : "sign-out") : owner ? "sign-in" : "password" } as JoinPage;
}

/** An invitation is known by the token of its link, or by its id together with the address of whoever has proven it. */
export interface Which { token?: string; id?: string; email?: string }
const WHICH = "(i.token_hash = $1 or (i.id = $2 and i.email = $3))", values = (which: Which) => [which.token ? sha256(which.token) : null, which.id ?? null, which.email ?? null];
/** Lets somebody in and ends the invitation with it, for one of two who press at the same moment. Whoever is inside already keeps their role. `who` runs once the workspace is held. */
export async function goIn<T extends { id: string }>(db: Queryable, which: Which, who: () => Promise<T>): Promise<{ member: T; workspace: string }> {
  await db.query(`select 1 from frondsight.workspaces where id = (select i.workspace_id from frondsight.invitations i where ${WHICH}) for no key update`, values(which));
  const member = await who(), [row] = (await db.query(`delete from frondsight.invitations i using frondsight.workspaces w where ${WHICH} and w.id = i.workspace_id and ${OPEN} returning i.workspace_id, i.role, i.only_sites`, values(which))).rows;
  if (!row) throw dead("invitation");
  await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role, only_sites) values ($1, $2, $3, $4) on conflict do nothing", [row.workspace_id, member.id, row.role, row.only_sites]);
  return { member, workspace: row.workspace_id };
}

/** Somebody new sets a password, and is a member and inside at once. An account that is there already is never signed in to and never changed. */
export async function join(given: { token: unknown; password: unknown; headers: Headers }): Promise<{ member: Signed; workspace: string }> {
  mustBeHosted(); countTry(given.headers);
  const page = await joinPage(given.token);
  if (!page) throw dead("invitation");
  if (page.step !== "password") throw hasAccount(page.email);
  const hash = await hashPassword(checkPassword(given.password));
  return tx(db => goIn(db, { token: given.token as string }, () => newMember(db, page.email, hash)));
}
/** Somebody who is signed in accepts, with the link or from the list on their own pages. `which` can be what a browser sent. */
export async function accept(memberId: string, which: { token: unknown } | { id: unknown }): Promise<{ workspace: string }> {
  mustBeHosted();
  const page = "token" in which ? await joinPage(which.token, memberId) : undefined;
  if (page?.step === "sign-out") throw new Error(`This invitation is for ${page.email}. Sign out, then open the link again.`);
  return tx(async db => {
    const email = await holdMe(db, memberId), known = "token" in which ? { token: page && (which.token as string) } : { id: isUuid(which.id) ? which.id : undefined, email };
    return { workspace: (await goIn(db, known, async () => ({ id: memberId }))).workspace };
  });
}
/**
 * Somebody says no: with the link of the invitation, signed in as that address, or with a link for signing up with it. Their
 * address goes at once, and nobody is told. From a list it is no error when the invitation is gone already. A link that no
 * longer works is one: a newer mail can have taken its place while the page stood open, and then the address is still here.
 */
export async function decline(memberId: string | undefined, which: { token: unknown } | { id: unknown; /** The link of the page on which the list stands. */ signup?: unknown }): Promise<void> {
  mustBeHosted();
  const linked = "token" in which, email = linked ? undefined : which.signup ? (await lookAt("signup", which.signup))?.email : (await one("select email from frondsight.members where id = $1", [memberId]))?.email;
  const gone = await sql(`delete from frondsight.invitations i where ${WHICH} returning 1`, values(linked ? { token: isToken(which.token) ? which.token : undefined } : { id: isUuid(which.id) ? which.id : undefined, email }));
  if (linked && !gone.length) throw dead("invitation");
}
