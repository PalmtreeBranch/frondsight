import { canReach, notify } from "../alerts/notify.ts";
import { publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";

/** Something that worked has stopped, and somebody has to do something about it. `go` is a page of the site, such as "sources". */
export interface Broken { /** What it is about, once for each. */ key: string; subject: string; text: string; lines?: string[]; go: string; label: string }
/**
 * Tells the people who get messages about a site. False when nobody could be told, so whoever calls tries again the next time.
 * This is the one place to change once `raise(site, "broken", { about, key })` is there, which then asks the rules and the admins.
 */
export async function tellBroken(site: Site, { subject, text, lines = [], go, label }: Broken): Promise<boolean> {
  if (!(await canReach(site))) return false;
  const base = publicUrl();
  await notify(site, { subject: `${site.name}: ${subject}`, intro: text, lines: lines.map(line => ({ text: line })), ...(base ? { link: { label, url: `${base}/${encodeURIComponent(site.id)}/${go}` } } : {}) });
  return true;
}
/**
 * The same, once for each `key`. `told` is the key of the last time, and what comes back is what to remember for the next one. A
 * mail server that is away does not undo the work that was done before: then `again` says in how many minutes to come back.
 */
export async function tellOnce(site: Site, told: string | undefined, broken: Broken | null): Promise<{ told?: string; again?: number }> {
  if (!broken) return {};
  const before = told === undefined ? {} : { told };
  if (told === broken.key) return before;
  try { return (await tellBroken(site, broken)) ? { told: broken.key } : before; }
  catch (error) { console.error(`[frondsight] a message for ${site.id} was not sent:`, (error as Error).message); return { ...before, again: 60 }; }
}
