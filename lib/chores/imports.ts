import { tellSite } from "../alerts/tell.ts";
import { placesFor, waysOf } from "../alerts/where.ts";
import { tx } from "../core/db.ts";
import { importChore } from "../history/chore.ts";
import { runSoon } from "./soon.ts";

/** Reads the history of other tools with a key, makes the last sums of what a page has sent, and deletes what was taken back. Where nobody gets messages there is nobody to tell, and the page of the imports says it. */
export const imports = importChore(async (site, key, { subject, lines, go }) => {
  const ways = await waysOf(site);
  if (!placesFor(ways).places.length) return;
  await tx(db => tellSite(db, site, ways, { kind: "import", key, about: { type: "message", path: `/${encodeURIComponent(site.id)}/${go}`, message: { subject, intro: lines.join("\n"), lines: [] } }, label: "Open the imports" }));
  await runSoon("messages", null);
});
