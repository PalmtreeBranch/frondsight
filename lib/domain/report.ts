import { publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { passed } from "../through/path.ts";
import { target } from "./name.ts";
import { namesOf, tagOrigin } from "./names.ts";
import { viewOf } from "./say.ts";

/** What a program reads about the names of a site: the same as on the page, in the same words. The key of the other way is not in it. */
export async function domainReport(site: Pick<Site, "id" | "timezone">, now = new Date()) {
  const goal = target(), rows = await namesOf(site.id), way = passed(site.id), from = await tagOrigin(site.id, publicUrl());
  return {
    script: from ? `${from}/f.js` : null, takesNames: !!goal,
    names: rows.map(row => viewOf(row, goal, site.timezone, now)).map(({ name, stage, says, warning, records, until, seen }) => ({
      name, state: stage, says, warning: warning || null, records: records.map(({ type, whole, value }) => ({ type, name: whole, value })), certificateUntil: until, lastVisit: seen,
    })),
    throughSite: way ? { lastVisit: new Date(way.at), visitorKnown: !way.hidden } : null,
  };
}

/** The names that visits come through, or came through, beside the other things that can be out of order. */
export async function namesStatus(site: Pick<Site, "id" | "timezone">, now = new Date()) {
  const goal = target(), names = (await namesOf(site.id)).filter(row => !row.gone_at && row.seen_at).map(row => viewOf(row, goal, site.timezone, now));
  return names.map(({ name, stage, says, warning, seen }) => ({ name, enabled: true, last_ok_at: seen, last_error: stage === "ready" ? null : says, warnings: warning ? [warning] : [] }));
}
