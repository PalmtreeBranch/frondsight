import type { Insider } from "@/lib/auth/rights.ts";
import type { Query } from "@/lib/page.ts";
import type { Standing } from "@/lib/workspace/standing.ts";
import type { Workspace } from "@/lib/workspace/workspaces.ts";

/** What the page of a workspace hands to each of its tabs. The row holds what the operator wrote down about a suspension, so it never goes to a browser as a whole. */
export interface TabProps { workspace: Workspace; member: Insider; standing: Standing; /** The address, as it was asked for. */ query: Query }
