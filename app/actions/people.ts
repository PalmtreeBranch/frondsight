"use server";
import { refresh } from "next/cache";
import { onlyHosted, onlySelfHosted, openWorkspace, type Role } from "@/lib/auth/access.ts";
import { setPassword } from "@/lib/auth/password.ts";
import { checkEmail } from "@/lib/auth/rules.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { one, sql, tx, type Queryable } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { hashPassword, randomToken } from "@/lib/core/secret.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { checkWorkspaceName, homeWorkspace } from "@/lib/workspace/workspaces.ts";
import { idOf, run } from "./run.ts";

/** The people of a workspace, which on an install of one's own is everybody. */

const atHome = async () => { await requireMember(); return openWorkspace(await homeWorkspace(), "admin"); };

/**
 * Somebody of a workspace, or nobody. Holds the workspace, so changes to its people come one after the other, and looks again
 * whether `by` is still an admin. Nobody can change their own place, so with that there is always an admin left.
 */
async function hold(db: Queryable, workspaceId: string, by: string, id: string | null): Promise<{ id: string; email: string } | undefined> {
  // Not "for update": everything that is counted wants to see this row.
  await db.query("select 1 from frondsight.workspaces where id = $1 for no key update", [workspaceId]);
  const people = (await db.query("select m.id, m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 and p.member_id = any($2)", [workspaceId, [by, id]])).rows as { id: string; email: string; role: Role }[];
  if (people.find(person => person.id === by)?.role !== "admin") throw new Error("Only an admin can do this.");
  return people.find(person => person.id === id);
}

export const addMember = async (form: FormData) => run(async () => {
  onlySelfHosted(); const { member: me, workspace } = await atHome();
  const email = checkEmail(form.get("email")), role: Role = form.get("role") === "admin" ? "admin" : "viewer", password = randomToken(12), hash = await hashPassword(password);
  await tx(async db => {
    await hold(db, workspace.id, me.id, null);
    // Version 0.2 gives nobody a place in a workspace. Whoever it added after an update was taken back is a member here already, and gets one now.
    const [{ id }] = (await db.query("insert into frondsight.members as m (email, password_hash) values ($1, $2) on conflict (email) do update set password_hash = excluded.password_hash, session_epoch = m.session_epoch + 1 returning id", [email, hash])).rows;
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

/** On an install of one's own this deletes the person. On a service they lose this workspace, and keep their account and the others. The apps that they connected end with it, keys go on working. */
export const removeMember = async (workspaceId: string, id: string) => run(async () => {
  const { member: me, workspace } = await openWorkspace(workspaceId, "admin", { locked: "fine" }), whom = idOf(id);
  if (me.id === whom) throw new Error("You cannot remove yourself.");
  const changed = await tx(async db => {
    const person = await hold(db, workspace.id, me.id, whom);
    if (!person) return [];
    if (!hosted()) { await db.query("delete from frondsight.members where id = $1", [person.id]); return []; }
    await db.query("delete from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [workspace.id, person.id]);
    return (await db.query("update frondsight.sites set alert_emails = array_remove(alert_emails, $2) where workspace_id = $1 and $2 = any(alert_emails) returning id", [workspace.id, person.email])).rows.map(site => site.id as string);
  });
  changed.forEach(forgetSite); refresh();
});
export const setRole = async (workspaceId: string, id: string, role: Role) => run(async () => {
  const { member: me, workspace } = await openWorkspace(workspaceId, "admin", { locked: "fine" }), whom = idOf(id), next: Role = role === "admin" ? "admin" : "viewer";
  if (me.id === whom) throw new Error("Another admin has to change your role.");
  await tx(async db => {
    const person = await hold(db, workspace.id, me.id, whom);
    if (!person) return;
    await db.query("update frondsight.workspace_members set role = $3 where workspace_id = $1 and member_id = $2", [workspace.id, person.id, next]);
    // An invitation is worth as much as whoever sent it. When somebody is removed, the database takes theirs along.
    if (next !== "admin") await db.query("delete from frondsight.invitations where workspace_id = $1 and invited_by = $2", [workspace.id, person.id]);
  });
  refresh();
});

/** The name that the workspace goes by, in the menu and in mails. An install of one's own has only one, which has no name that anybody sees. */
export const renameWorkspace = async (workspaceId: string, name: string) => run(async () => {
  onlyHosted(); const { workspace } = await openWorkspace(workspaceId, "admin", { locked: "fine" }), given = checkWorkspaceName(name);
  await sql("update frondsight.workspaces set name = $2 where id = $1", [workspace.id, given]); refresh();
  return { name: given };
});
