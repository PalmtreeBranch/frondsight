import { can, type Right, type Role } from "../auth/roles.ts";

/**
 * Whoever looks at numbers: a member, a key or a connected app, or somebody with a link that was shared. Reports and parts of
 * pages get this and nothing else about them, so that a part cannot show a stranger what is meant for a member.
 */
export interface Viewer {
  kind: "member" | "key" | "share";
  /** Null for whoever is nobody in the workspace. */
  role: Role | null;
  /** Amounts, plans and recurring revenue. */
  money: boolean;
  /** Single accounts, users, leads and visits, and every filter that is about them. */
  accounts: boolean;
}
export const memberView = (role: Role): Viewer => ({ kind: "member", role, money: can(role, "money"), accounts: can(role, "money") });
export const keyView = (rights: readonly Right[]): Viewer => ({ kind: "key", role: null, money: rights.includes("money"), accounts: rights.includes("money") });
/** A link never shows single people. Money only when whoever shared it ticked that. */
export const shareView = (shows: readonly string[]): Viewer => ({ kind: "share", role: null, money: shows.includes("money"), accounts: false });
