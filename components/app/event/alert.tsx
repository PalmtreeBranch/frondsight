import { can, type Role } from "@/lib/auth/roles.ts";
import type { Site } from "@/lib/core/sites.ts";
import { carry } from "@/lib/href.ts";
import type { Query } from "@/lib/page.ts";
import { ruleFor } from "@/lib/alerts/rules.ts";
import { LinkButton } from "../link-button";

/** On the page of an event: an alert that is about it, ready to be saved, or the one that is there already. */
export async function EventAlert({ site, role, name, query }: { site: Site; role: Role; name: string; query: Query }) {
  if (!can(role, "manage")) return null;
  const rule = await ruleFor(site.id, name);
  return rule ? <LinkButton variant="secondary" href={carry(`/${site.id}/alerts/${rule.id}`, query)}>{rule.enabled ? "You are told of this" : "The alert is off"}</LinkButton> : <LinkButton variant="secondary" href={carry(`/${site.id}/alerts/new`, query, { draft: JSON.stringify({ kind: "event", config: { event: { event: name } } }) })}>Tell me when this happens</LinkButton>;
}
