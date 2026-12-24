import { randomUUID } from "node:crypto";
import { heard, raise } from "../alerts/raise.ts";
import type { Site } from "../core/sites.ts";

/** Something that worked has stopped, and somebody has to do something about it. `go` is a page of the site, such as "sources". */
export interface Broken { /** What it is about, once for each. */ key: string; subject: string; text: string; lines?: string[]; go: string; label: string }
/** Tells whoever hears that something stopped working at a site. False when nobody could be told, so whoever calls tries again the next time. */
export async function tellBroken(site: Site, { key, subject, text, lines = [], go, label }: Broken): Promise<boolean> {
  if (!(await heard(site, "broken"))) return false;
  // Whoever calls remembers what was told. So this is news, also when somebody put it right an hour ago and it broke again.
  await raise(site, "broken", { key: `${key} ${randomUUID()}`, subject: `${site.name}: ${subject}`, lines: [text, ...lines], path: `/${encodeURIComponent(site.id)}/${go}`, label });
  return true;
}
/**
 * The same, once for each `key`. `told` is the key of the last time, and what comes back is what to remember for the next one.
 * When it could not even be put down, `again` says in how many minutes to come back: the work that was done before counts.
 */
export async function tellOnce(site: Site, told: string | undefined, broken: Broken | null): Promise<{ told?: string; again?: number }> {
  if (!broken) return {};
  const before = told === undefined ? {} : { told };
  if (told === broken.key) return before;
  try { return (await tellBroken(site, broken)) ? { told: broken.key } : before; }
  catch (error) { console.error(`[frondsight] a message for ${site.id} was not sent:`, (error as Error).message); return { ...before, again: 60 }; }
}
