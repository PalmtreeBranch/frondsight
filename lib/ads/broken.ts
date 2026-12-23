import { canNotify, notify } from "../alerts/notify.ts";
import { publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";

/** Something that worked has stopped, and somebody has to do something about it. `go` is a page of the site, such as "sources". */
export interface Broken { /** What it is about, once for each. */ key: string; subject: string; text: string; lines?: string[]; go: string; label: string }
/**
 * Tells the people who get messages about a site. False when nobody could be told, so whoever calls tries again the next time.
 * This is the one place to change once `raise(site, "broken", { about, key })` is there, which then asks the rules and the admins.
 */
export async function tellBroken(site: Site, { subject, text, lines = [], go, label }: Broken): Promise<boolean> {
  if (!canNotify(site)) return false;
  const base = publicUrl();
  await notify(site, { subject: `${site.name}: ${subject}`, intro: text, lines: lines.map(line => ({ text: line })), ...(base ? { link: { label, url: `${base}/${encodeURIComponent(site.id)}/${go}` } } : {}) });
  return true;
}
