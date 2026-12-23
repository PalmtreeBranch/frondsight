import { Section } from "@/components/app/ui";
import { one } from "@/lib/core/db.ts";
import { several } from "@/lib/format.ts";
import type { TabProps } from "./tab.ts";

/** Who is in a workspace, and who may come in. Stub: accounts writes it. */
export async function PeopleSection({ workspace }: TabProps) {
  const { people, admins } = (await one<{ people: number; admins: number }>("select count(*) as people, count(*) filter (where role = 'admin') as admins from frondsight.workspace_members where workspace_id = $1", [workspace.id]))!;
  return <Section title="People"><p>{several(people, "person", "people")} in this workspace, {several(admins, "admin")} among them.</p></Section>;
}
