import Link from "next/link";
import { Section, ui } from "@/components/app/ui";
import { rosterOf } from "@/lib/accounts/roster.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import type { Site } from "@/lib/core/sites.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { Team } from "./team-list";

/** The tab Team in the settings of a site, which only an install of one's own has. On a service people belong to the workspace. Whoever is in for some sites meets nobody else here. */
export async function TeamSettings({ site, member }: { site: Site; member: Insider }) {
  const mine = <Section title="You"><p>How you sign in, which mails you get and your devices are under <Link className={ui.link} href="/account">Your account</Link>.</p></Section>, changes = can(member.role, "people");
  if (!member.all) return mine;
  const [origin, roster] = await Promise.all([requestOrigin(), rosterOf(site.workspace_id, changes)]);
  return <><Team workspaceId={site.workspace_id} site={site.id} me={member.id} editable={changes} origin={origin} roster={roster} />{mine}</>;
}
