import type { Asked } from "@/lib/accounts/invitations.ts";
import type { Role } from "@/lib/auth/rights.ts";
import { date } from "@/lib/format.ts";

/** An invitation as a browser gets it. */
export interface Invited { id: string; workspace: string; role: Role; by: string; until: string }
/** For a page on the server, so that nobody's time zone moves the day. */
export const invited = ({ id, workspace, role, by, expires_at }: Asked): Invited => ({ id, workspace, role, by, until: date(expires_at, "UTC") });

export const asA = (role: Role) => (role === "admin" ? "As an admin" : role === "editor" ? "As an editor" : "As a viewer");
/** What a role allows, in the words of the mail that asks somebody in. */
export const CAN: Record<Role, string> = {
  admin: "As an admin you can read every report of the workspace, and change its sites, its people and its plan.",
  editor: "As an editor you can read every report of the workspace and manage funnels, segments, notes, alerts and connections.",
  viewer: "As a viewer you can read every report of the workspace.",
};
