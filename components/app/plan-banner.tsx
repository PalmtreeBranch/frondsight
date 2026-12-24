import type { ReactNode } from "react";
import type { Role } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import { planBanner } from "@/lib/billing/plan-view.ts";
import type { Standing } from "@/lib/workspace/standing.ts";
import type { Workspace } from "@/lib/workspace/workspaces.ts";
import { AskAdmin } from "./ask-admin";
import { LinkButton } from "./link-button";
import { Notice } from "./notice";

/** What there is to know about the plan, above every page of a workspace: how it stands, until when, and what comes next. Whoever cannot take that step reads whom to ask. */
export async function PlanBanner({ workspace: { id }, role }: { workspace: Workspace; standing: Standing; role: Role }): Promise<ReactNode> {
  const banner = await planBanner(id, role);
  if (!banner) return null;
  const { text, urgent, step } = banner, [first, ...rest] = text.split(/(?<=\.) /);
  return <Notice tone={urgent ? "warning" : "info"} title={first} action={step && <LinkButton href={step.href} variant={urgent ? "primary" : "secondary"} plain={step.href.startsWith("mailto:")}>{step.label}</LinkButton>}>
    {can(role, "plan") ? rest.join(" ") : <>{rest.join(" ")} <AskAdmin workspace={id} /></>}
  </Notice>;
}
