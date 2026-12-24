"use server";
import { refresh } from "next/cache";
import { after } from "next/server";
import * as invitations from "@/lib/accounts/invitations.ts";
import { inviteAgain, withdraw } from "@/lib/accounts/invitations.ts";
import { changePlace, hold, leave, makeOwner, removePerson, rename, sitesFrom } from "@/lib/accounts/people.ts";
import { onlyHosted, onlySelfHosted, openWorkspace, type Role } from "@/lib/auth/access.ts";
import { ownerOf } from "@/lib/auth/rights.ts";
import { setPassword } from "@/lib/auth/password.ts";
import { isRole, type Right } from "@/lib/auth/roles.ts";
import { checkEmail } from "@/lib/auth/rules.ts";
import { requireMember } from "@/lib/auth/session.ts";
import { one, tx } from "@/lib/core/db.ts";
import { hashPassword, randomToken } from "@/lib/core/secret.ts";
import { forgetDevices } from "@/lib/push/devices.ts";
import { homeWorkspace } from "@/lib/workspace/workspaces.ts";
import { idOf, run } from "./run.ts";

/** The people of a workspace, which on an install of one's own is everybody. */

/** The page is drawn anew after a refusal as well: when somebody else was quicker, the list behind the question shows what is there now. */
const drawn = async <T>(work: Promise<T>): Promise<T> => { try { return await work; } finally { refresh(); } };
const atHome = async () => { await requireMember(); return openWorkspace(await homeWorkspace(), "people"); };

/** What the form of a place sends. `sites` is null for every site. A browser can send anything, so the engine looks at each of them. */
export interface PlaceForm { email: string; role: Role; sites: string[] | null; /** Where whoever accepts an invitation lands. */ opens?: string | null }

export const addMember = async (given: PlaceForm) => run(async () => {
  onlySelfHosted(); const { member: me, workspace } = await atHome();
  const email = checkEmail(given?.email), role: Role = isRole(given.role) ? given.role : "viewer", password = randomToken(12), hash = await hashPassword(password);
  await drawn(tx(async db => {
    await hold(db, workspace.id, me.id, "people");
    const sites = await sitesFrom(db, workspace.id, role, given.sites);
    // Version 0.2 gives nobody a place in a workspace. Whoever it added after an update was taken back is a member here already, and gets one now.
    const [{ id }] = (await db.query("insert into frondsight.members as m (email, password_hash) values ($1, $2) on conflict (email) do update set password_hash = excluded.password_hash, session_epoch = m.session_epoch + 1 returning id", [email, hash])).rows;
    await forgetDevices(id, db);
    const placed = (await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role, only_sites) values ($1, $2, $3, $4) on conflict do nothing returning 1", [workspace.id, id, role, sites])).rows.length;
    if (!placed) throw new Error("This person already has access.");
  }));
  return { email, password };
});
/** A new password for somebody who lost theirs. Their devices are signed out, and their apps disconnected. Not for the owner: with it any admin could sign in as them, and hand everything over to themselves. */
export const resetPassword = async (id: string) => run(async () => {
  onlySelfHosted(); const { member: me, workspace } = await atHome(), whom = idOf(id);
  if (me.id === whom) throw new Error("You change your own password under Your account.");
  const owner = await ownerOf(workspace.id);
  if (owner?.id === whom) throw new Error(`${owner.email} owns this install, so only they can change their password. If they are locked out, set a new one on the server: node scripts/frondsight.ts password ${owner.email}`);
  const password = randomToken(12), inside = await one<{ member_id: string }>("select member_id from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [workspace.id, whom]), member = inside && (await setPassword(inside.member_id, password));
  if (!member) throw new Error("This person no longer has access.");
  return { email: member.email, password };
});

/* From here on the engine decides and refuses. `locked: "fine"`: all of this also works in a locked workspace, and `invite` refuses there by itself. */

const inside = (workspaceId: string, right?: Right) => openWorkspace(workspaceId, right, { locked: "fine" });

/** `keep`: the ids of what goes on in one's own name, of the things that the question listed. */
export const removeMember = async (workspaceId: string, id: string, keep: string[]) => run(async () => { const { member, workspace } = await inside(workspaceId, "people"); return drawn(removePerson(member.id, workspace.id, id, keep)); });
export const changeMember = async (workspaceId: string, id: string, place: Omit<PlaceForm, "email" | "opens">, keep: string[]) => run(async () => { const { member, workspace } = await inside(workspaceId, "people"); return drawn(changePlace(member.id, workspace.id, id, { role: place?.role, sites: place?.sites, keep })); });
/** `proof`: their password, or the digits of a mail when they have none. */
export const giveOwnership = async (workspaceId: string, id: string, proof: string) => run(async () => { const { member, workspace } = await inside(workspaceId, "people"); return drawn(makeOwner(member.id, workspace.id, id, proof, after)); });
export const invite = async (workspaceId: string, given: PlaceForm) => run(async () => {
  onlyHosted(); const { member, workspace } = await inside(workspaceId, "people");
  return drawn(invitations.invite(member.id, workspace.id, { email: given?.email, role: given?.role, sites: given?.sites, opens: given?.opens }));
});
export const resendInvitation = async (workspaceId: string, id: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId, "people"); return drawn(inviteAgain(member.id, workspace.id, id)); });
export const withdrawInvitation = async (workspaceId: string, id: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId, "people"); return drawn(withdraw(member.id, workspace.id, id)); });
export const renameWorkspace = async (workspaceId: string, name: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId, "plan"), named = await rename(member.id, workspace.id, name); refresh(); return named; });
/** No refresh(): the page of the workspace is gone for them. The button leads to /account. */
export const leaveWorkspace = async (workspaceId: string) => run(async () => { onlyHosted(); const { member, workspace } = await inside(workspaceId); return leave(member.id, workspace.id, after); });
