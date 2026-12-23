import type { Asked } from "@/lib/accounts/invitations.ts";
import { asA } from "@/lib/accounts/words.ts";
import type { Role } from "@/lib/auth/roles.ts";
import { date } from "@/lib/format.ts";
import { named } from "@/lib/workspace/beyond.ts";

/** An invitation as a browser gets it. `sites` are names, null for every site. */
export interface Invited { id: string; workspace: string; role: Role; sites: string[] | null; by: string; until: string }
/** For a page on the server, so that nobody's time zone moves the day. */
export const invited = ({ id, workspace, role, sites, by, expires_at }: Asked): Invited => ({ id, workspace, role, sites, by, until: date(expires_at, "UTC") });
/** What it is for and whose it is, as one line of a list. */
export const forWhat = ({ role, sites, by }: Pick<Invited, "role" | "sites" | "by">) => `${asA(role)}, for ${sites ? named(sites) : "every site"}, invited by ${by}`;
