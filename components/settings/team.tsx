import { Section } from "@/components/app/ui";
import { rosterOf } from "@/lib/accounts/roster.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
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
  const own = <><Section title="Your password"><PasswordForm /></Section><Devices member={member} runs={can(member.role, "share")} /></>, changes = can(member.role, "people");
  if (!member.all) return own;
  const [origin, roster] = await Promise.all([requestOrigin(), rosterOf(site.workspace_id, changes)]);
  return <><Section title="People" hint="Everybody sees all sites, or only those that you choose for them."><Team workspaceId={site.workspace_id} site={site.id} me={member.id} editable={changes} origin={origin} roster={roster} /></Section>{own}</>;
}
