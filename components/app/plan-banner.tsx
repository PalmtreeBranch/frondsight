import type { ReactNode } from "react";
import type { Role } from "@/lib/auth/rights.ts";
import type { Standing } from "@/lib/workspace/standing.ts";
import type { Workspace } from "@/lib/workspace/workspaces.ts";

/** What there is to know about the plan, above every page of a workspace: how it stands, until when, and what comes next. Stub: billing writes it. */
export async function PlanBanner(_: { workspace: Workspace; standing: Standing; role: Role }): Promise<ReactNode> { return null; }
