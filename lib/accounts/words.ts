import type { Role } from "../auth/roles.ts";

/** What somebody is asked into and what they can do there, in the same words in the mail, behind its link and on their own page. */

/** `sites` are the names of those that an invitation opens, or null for every one. `write` can put a name in quotation marks, or make it safe for a mail. */
export function intoWhat(sites: string[] | null, workspace: string, write = (name: string) => name): string {
  if (!sites) return `every site of ${write(workspace)}`;
  return sites.length === 1 ? `${write(sites[0])} in ${write(workspace)}` : `${sites.length} sites of ${write(workspace)}`;
}
const DOES: Record<Role, (it: string) => string> = {
  viewer: it => `As a viewer you see every report of ${it} and change nothing.`,
  editor: it => `As an editor you see every report of ${it} and change settings, funnels, alerts, notes, links and connections. You cannot delete a site or what was counted there.`,
  admin: it => `As an admin you see every report of ${it} and change everything, with people, keys, the plan and the data.`,
};
export const youDo = (role: Role, sites: string[] | null): string => DOES[role](sites?.length === 1 ? "it" : "them");
export const asA = (role: Role): string => (role === "viewer" ? "As a viewer" : `As an ${role}`);
