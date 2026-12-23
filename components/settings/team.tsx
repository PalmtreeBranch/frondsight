import { Section } from "@/components/app/ui";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { sql } from "@/lib/core/db.ts";
import type { Site } from "@/lib/core/sites.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { Devices } from "./devices";
import { PasswordForm } from "./password";
import { Team } from "./team-list";

/**
 * The tab Team in the settings of a site, which only an install of one's own has. On a service people belong to the workspace,
 * and have an account of their own. Whoever is in for some sites meets nobody else here, only what is theirs.
 */
export async function TeamSettings({ site, member }: { site: Site; member: Insider }) {
  const own = <><Section title="Your password"><PasswordForm /></Section><Devices member={member} runs={can(member.role, "share")} /></>;
  if (!member.all) return own;
  const [origin, members] = await Promise.all([requestOrigin(), sql<{ id: string; email: string; role: string }>("select m.id, m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by p.created_at", [site.workspace_id])]);
  return <><Section title="People" hint="Everyone here can see every site of this install."><Team workspaceId={site.workspace_id} me={member.id} editable={can(member.role, "people")} origin={origin} members={members} /></Section>{own}</>;
}
