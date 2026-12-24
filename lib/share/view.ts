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
  /** Visits one by one, who is here now, and what a single visitor did. */
  visits: boolean;
  /** Single accounts, users and leads, and every filter that is about them. */
  accounts: boolean;
  /** Who else works here, such as whoever wrote a note. Not for somebody who is in for some sites, and hidden wherever nobody said. */
  people?: boolean;
}
export const memberView = (role: Role, all = false): Viewer => ({ kind: "member", role, money: can(role, "money"), visits: can(role, "visits"), accounts: can(role, "money"), people: all });
export const keyView = (rights: readonly Right[]): Viewer => ({ kind: "key", role: null, money: rights.includes("money"), visits: rights.includes("visits"), accounts: rights.includes("money") });
/** A link never shows single people or their visits. Money only when whoever shared it ticked that. */
export const shareView = (shows: readonly string[]): Viewer => ({ kind: "share", role: null, money: shows.includes("money"), visits: false, accounts: false });
