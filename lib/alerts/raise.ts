import { one } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { notify } from "./notify.ts";

/** Something stopped working, made-up visits came in a rush, or an account became likely to pay. */
export type Raised = "broken" | "shield" | "likely";

/**
 * For the parts that notice something by themselves. `key` names the occasion, and nobody hears of the same one twice. What is
 * broken is told to whoever gets the messages of the site. The other two say nothing until somebody can ask for them.
 */
export async function raise(site: Site, kind: Raised, { key, subject, lines, path }: { key: string; subject: string; lines: string[]; /** The page of this install that shows it. */ path: string }): Promise<void> {
  if (kind !== "broken" || !(await one("insert into frondsight.sent (site_id, kind, key, place, delivered_at, try_at) values ($1, $2, $3, 'raised', now(), null) on conflict do nothing returning 1", [site.id, kind, key]))) return;
  try { await notify(site, { subject, intro: lines.join(" "), lines: [], ...(publicUrl() ? { link: { label: "Open it in FrondSight", url: publicUrl() + path } } : {}) }); }
  catch (error) { console.error(`[frondsight] nobody of ${site.id} heard about "${key}":`, (error as Error).message); }
}
