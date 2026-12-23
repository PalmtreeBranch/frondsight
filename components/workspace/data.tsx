import { Section } from "@/components/app/ui";
import type { TabProps } from "./tab.ts";

/** Taking the data of a workspace along, and deleting it. Stub: care writes it. */
export async function DataSection(_: TabProps) {
  return <Section title="Data"><p>A site is deleted with all of its data under Site, in its own settings.</p></Section>;
}
