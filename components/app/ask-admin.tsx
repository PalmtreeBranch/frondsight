import type { ReactNode } from "react";
import { ownerOf } from "@/lib/auth/rights.ts";
import { can, onlyFor, type Right, type Role } from "@/lib/auth/roles.ts";
import { demoOpen } from "@/lib/demo/open.ts";
import { LinkButton } from "./link-button";
import { Mailto } from "./mailto";
import { Page, ui } from "./ui";

/**
 * Whom somebody can ask who may not do it themselves: the owner alone, because whoever is in for one site need not learn who
 * else works there. With a right it says first who can do it, and `gone` is for what is removed for good. The open demo is the
 * only place of a service without an owner.
 */
export async function AskAdmin({ workspace, right, gone }: { workspace: string; right?: Right; gone?: boolean }) {
  const owner = await ownerOf(workspace);
  if (!owner && demoOpen()) return "Nothing can be set up in the demo.";
  const first = gone ? "An admin has to do this." : right ? onlyFor(right) : "";
  return <>{first}{owner && <>{first && " "}Ask <Mailto address={owner.email} />.</>}</>;
}
/** In place of a page that is not for everybody. It is never empty, and it leads on. */
export const NotAllowed = ({ site, right, title, back = { to: "", label: "Go to the overview" } }: { site: { id: string; workspace_id: string }; right: Right; title: string; /** Where it leads, below the address of the site. */ back?: { to: string; label: string } }) => <Page narrow title={title}>
  <div className={ui.stack}><p><AskAdmin workspace={site.workspace_id} right={right} /></p><div><LinkButton href={`/${site.id}${back.to}`} variant="secondary">{back.label}</LinkButton></div></div>
</Page>;
/** For a menu beside a payment: whether whoever looks can take it out, or whom to ask. Whoever only reads sees nothing of it. */
export const takesOut = (site: { workspace_id: string }, role: Role): { ask?: ReactNode } | undefined => (can(role, "manage") ? { ask: can(role, "delete") ? undefined : <AskAdmin workspace={site.workspace_id} gone /> } : undefined);
