import { Mails } from "@/components/account/mails";
import { Section } from "@/components/app/ui";
import type { Insider } from "@/lib/auth/rights.ts";
import { sql } from "@/lib/core/db.ts";
import type { Site } from "@/lib/core/sites.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { Devices } from "./devices";
import { PasswordForm } from "./password";
import { Team } from "./team-list";

/** The tab Team in the settings of a site, which only an install of one's own has. On a service people belong to the workspace, and have an account of their own. */
export async function TeamSettings({ site, member }: { site: Site; member: Insider }) {
  const [origin, members] = await Promise.all([requestOrigin(), sql<{ id: string; email: string; role: string }>("select m.id, m.email, p.role from frondsight.workspace_members p join frondsight.members m on m.id = p.member_id where p.workspace_id = $1 order by p.created_at", [site.workspace_id])]);
  return <><Section title="People" hint="Everyone here can see every site of this install."><Team workspaceId={site.workspace_id} me={member.id} editable={member.role === "admin"} origin={origin} members={members} /></Section><Section title="Your password"><PasswordForm /></Section><Mails member={member} /><Devices member={member} runs={member.role === "admin"} /></>;
}
