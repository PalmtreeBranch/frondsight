import { adminsOf } from "@/lib/workspace/workspaces.ts";
import { Mailto } from "./mailto";

/** Whom somebody can ask who may not do it themselves. A sentence of its own. */
export async function AskAdmin({ workspace }: { workspace: string }) {
  const admins = await adminsOf(workspace);
  return admins.length ? <>Ask {new Intl.ListFormat("en-GB", { type: "disjunction" }).formatToParts(admins.map(admin => admin.email)).map((part, i) => (part.type === "element" ? <Mailto key={i} address={part.value} /> : part.value))}.</> : null;
}
