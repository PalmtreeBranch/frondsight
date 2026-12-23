import type { Queryable } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import type { Way } from "./where.ts";
import { placesFor } from "./where.ts";
import type { Said } from "./words.ts";

/**
 * Puts down a message that no rule asked for, such as the summary of a week, for every place where the messages of a site go.
 * Each place has a row of its own with its own tries. Nobody gets the same one twice, however often it is put down.
 */
export async function tellSite(db: Queryable, site: Pick<Site, "id">, ways: Way[], { kind, key, about, from }: { kind: string; key: string; about: Said; /** Not before this hour of a day where the site is. */ from?: { day: string; hour: number; timezone: string } }): Promise<number> {
  const { places, none } = placesFor(ways), link = publicUrl() && about.message && !about.message.link ? { link: { label: "Open it in FrondSight", url: publicUrl() + about.path } } : {};
  const { rowCount } = await db.query(`insert into frondsight.sent (site_id, kind, key, place, about, try_at, last_error) select $1, $2, $3, p, $4::jsonb, case when p <> 'none' then greatest(now(), ($7::date + $8::int * interval '1 hour') at time zone $9::text) end, $5 from unnest($6::text[]) as p on conflict do nothing`,
    [site.id, kind, key, JSON.stringify({ ...about, ...(about.message ? { message: { ...about.message, ...link } } : {}) }), none ?? null, places.length ? places.map(way => way.place) : ["none"], from?.day ?? null, from?.hour ?? null, from?.timezone ?? null]);
  return places.length ? rowCount ?? 0 : 0;
}
