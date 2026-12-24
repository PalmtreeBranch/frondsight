"use server";
import { refresh } from "next/cache";
import { openWorkspace, sitesFor, type Insider } from "@/lib/auth/access.ts";
import * as making from "@/lib/auth/making.ts";
import { idOf, run } from "./run.ts";

/** Keys are for everybody who is in a workspace: each with what they may do themselves, which making.ts asks for. Whoever may look after those of others has the right `keys`. */
async function open(workspaceId: string, options?: { locked?: "fine" }): Promise<{ hand: making.Hand; id: string }> {
  const { member, workspace } = await openWorkspace(workspaceId, undefined, options);
  return { hand: await handOf(member, workspace.id), id: workspace.id };
}
const handOf = async ({ id, role, all }: Insider, workspaceId: string): Promise<making.Hand> => ({ person: id, role, sites: all ? null : (await sitesFor(id)).filter(site => site.workspace_id === workspaceId).map(site => site.id) });

/** The key comes back once, and nobody can ask for it again. */
export const makeKey = async (workspaceId: string, wanted: making.Wanted) => run(async () => {
  const { hand, id } = await open(workspaceId), { key } = await making.makeKey(hand, id, Object(wanted)); refresh();
  return { key };
});
export const changeKey = async (workspaceId: string, keyId: string, wanted: Partial<making.Wanted>) => run(async () => { const { hand, id } = await open(workspaceId); await making.changeKey(hand, id, idOf(keyId), Object(wanted)); refresh(); });
export const renewKey = async (workspaceId: string, keyId: string, old: making.OldFor) => run(async () => {
  const { hand, id } = await open(workspaceId), { key } = await making.renewKey(hand, id, idOf(keyId), old); refresh();
  return { key };
});
/** Ending one is possible at any time, also while the workspace is locked. */
export const revokeKey = async (workspaceId: string, keyId: string) => run(async () => { const { hand, id } = await open(workspaceId, { locked: "fine" }); await making.revokeKey(hand, id, idOf(keyId)); refresh(); });
export const takeOverKey = async (workspaceId: string, keyId: string) => run(async () => { const { hand, id } = await open(workspaceId); await making.takeOver(hand, id, idOf(keyId)); refresh(); });
