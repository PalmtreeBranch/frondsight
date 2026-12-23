import { canReach, notify } from "../alerts/notify.ts";
import { publicUrl } from "../core/env.ts";
import { importChore } from "../history/chore.ts";

/** Reads the history of other tools with a key, makes the last sums of what a page has sent, and deletes what was taken back. When a mail does not go out, the import is asked again later and tells then. */
export const imports = importChore(async (site, _key, { subject, lines: [first, ...more], go }) => {
  if (!(await canReach(site))) return;
  const base = publicUrl();
  await notify(site, { subject, intro: first, lines: more.map(text => ({ text })), ...(base ? { link: { label: "Open the imports", url: `${base}/${encodeURIComponent(site.id)}/${go}` } } : {}) });
});
