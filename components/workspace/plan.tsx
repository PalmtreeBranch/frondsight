import { Section } from "@/components/app/ui";
import { lockedText } from "@/lib/workspace/standing.ts";
import type { TabProps } from "./tab.ts";

/** The plan of a workspace, what it has used, and how to change it. Stub: billing writes it. */
export async function PlanSection({ standing }: TabProps) {
  return <Section title="Plan"><p>{standing.reports ? "The reports of this workspace are open." : lockedText(standing)}</p></Section>;
}
