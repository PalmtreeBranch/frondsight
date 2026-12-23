import type { Site } from "../core/sites.ts";
import { askOne } from "./ask.ts";
import { resolveRange, type Range, type RangeInput } from "./range.ts";

/** When the first thing happened that is still kept. A date that is far too old is a mistake in what was sent, and would make a chart of nothing else. */
const firstThing = async (siteId: string) => (await askOne<{ at: Date | null }>(siteId, `select least(
  (select min(started_at) from frondsight.sessions where site_id = $1), (select min(ts) from frondsight.events where site_id = $1 and ts > now() - interval '20 years'),
  -- Noon, so it is the same day nearly everywhere.
  (select min(first_day + time '12:00') at time zone 'UTC' from frondsight.imports where site_id = $1 and ready)) as at`, [siteId]))?.at ?? null;

/** The period that an address or a question asks for, in the time zone of the site. */
export const periodOf = async (site: Site, input: RangeInput, now = new Date()): Promise<Range> => resolveRange(input, site.timezone, now, input.range === "all" ? await firstThing(site.id) : null);
