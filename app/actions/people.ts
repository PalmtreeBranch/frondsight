"use server";
import { refresh } from "next/cache";
import * as invitations from "@/lib/accounts/invitations.ts";
import { inviteAgain, withdraw } from "@/lib/accounts/invitations.ts";
import { changeRole, leave, removePerson, rename } from "@/lib/accounts/people.ts";
import { onlyHosted, onlySelfHosted, openWorkspace, refusedText, type Role } from "@/lib/auth/access.ts";
import { setPassword } from "@/lib/auth/password.ts";
import { can, isRole, type Right } from "@/lib/auth/roles.ts";
import { checkEmail } from "@/lib/auth/rules.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { one, tx, type Queryable } from "@/lib/core/db.ts";
import { hashPassword, randomToken } from "@/lib/core/secret.ts";
import { forgetDevices } from "@/lib/push/devices.ts";
import { homeWorkspace } from "@/lib/workspace/workspaces.ts";
import { idOf, run } from "./run.ts";

/** The people of a workspace, which on an install of one's own is everybody. */

const atHome = async () => { await requireMember(); return openWorkspace(await homeWorkspace(), "people"); };

/**
 * Somebody of a workspace, or nobody. Holds the workspace, so changes to its people come one after the other, and looks again
 * whether `by` is still an admin. Nobody can change their own place, so with that there is always an admin left.
 */
async function hold(db: Queryable, workspaceId: string, by: string, id: string | null): Promise<{ id: string; email: string } | undefined> {
  // Not "for update": everything that is counted wants to see this row.
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [workspaceId]);
  const people = (await db.query("select m.id, m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = any($2)", [workspaceId, [by, id]])).rows as { id: string; email: string; role: Role }[];
  const me = people.find(person => person.id === by);
  if (!me || !can(me.role, "people")) throw new Error(await refusedText(workspaceId, "people"));
  return people.find(person => person.id === id);
}

export const addMember = async (form: FormData) => run(async () => {
  onlySelfHosted(); const { member: me, workspace } = await atHome();
  const email = checkEmail(form.get("email")), asked = form.get("role"), role: Role = isRole(asked) ? asked : "viewer", password = randomToken(12), hash = await hashPassword(password);
  await tx(async db => {
    await hold(db, workspace.id, me.id, null);
    // Version 0.2 gives nobody a place in a workspace. Whoever it added after an update was taken back is a member here already, and gets one now.
    const [{ id }] = (await db.query("insert into frondsight.members as m (email, password_hash) values ($1, $2) on conflict (email) do update set password_hash = excluded.password_hash, session_epoch = m.session_epoch + 1 returning id", [email, hash])).rows;
    await forgetDevices(id, db);
    const placed = (await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, $3) on conflict do nothing returning 1", [workspace.id, id, role])).rows.length;
    if (!placed) throw new Error("This person already has access.");
  });
  refresh();
  return { email, password };
});
/** A new password for somebody who lost theirs. Their devices are signed out, and their apps disconnected. */
export const resetPassword = async (id: string) => run(async () => {
  onlySelfHosted(); const { member: me, workspace } = await atHome(), whom = idOf(id);
  if (me.id === whom) throw new Error("Change your own password below.");
  const password = randomToken(12), inside = await one<{ member_id: string }>("select member_id from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [workspace.id, whom]), member = inside && (await setPassword(inside.member_id, password));
  if (!member) throw new Error("This person no longer has access.");
  return { email: member.email, password };
});

/* From here on the engine decides and refuses. `locked: "fine"`: all of this also works in a locked workspace, and `invite` refuses there by itself. */

const inside = (workspaceId: string, right?: Right) => openWorkspace(workspaceId, right, { locked: "fine" });

/** Whose invitations ended, because whoever sent them is no admin any more. Only said when there are any. */
const ended = ({ withdrawn }: { withdrawn: string[] }): { withdrawn?: string[] } => { refresh(); return withdrawn.length ? { withdrawn } : {}; };
export const removeMember = async (workspaceId: string, id: string) => run(async () => { const { member, workspace } = await inside(workspaceId, "people"); return ended(await removePerson(member.id, workspace.id, id)); });
export const setRole = async (workspaceId: string, id: string, role: Role) => run(async () => { const { member, workspace } = await inside(workspaceId, "people"); return ended(await changeRole(member.id, workspace.id, id, role)); });
export const invite = async (workspaceId: string, form: FormData) => run(async () => {
  onlyHosted(); const { member, workspace } = await inside(workspaceId, "people"), asked = await invitations.invite(member.id, workspace.id, { email: form.get("email"), role: form.get("role") });
  refresh();
  return asked;
});
export const resendInvitation = async (workspaceId: string, id: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId, "people"), asked = await inviteAgain(member.id, workspace.id, id); refresh(); return asked; });
export const withdrawInvitation = async (workspaceId: string, id: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId, "people"), gone = await withdraw(member.id, workspace.id, id); refresh(); return gone; });
export const renameWorkspace = async (workspaceId: string, name: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId, "plan"), named = await rename(member.id, workspace.id, name); refresh(); return named; });
/** No refresh(): the page of the workspace is gone for them. The button leads to /account. */
export const leaveWorkspace = async (workspaceId: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId); return leave(member.id, workspace.id); });
