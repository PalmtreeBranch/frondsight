import type { Site } from "../core/sites.ts";
import { askOne } from "./ask.ts";
import { BUCKETS, resolveRange, type Bucket, type Range, type RangeInput } from "./range.ts";

/** When the first thing happened that is still kept. A date that is far too old is a mistake in what was sent, and would make a chart of nothing else. */
const firstThing = async (siteId: string) => (await askOne<{ at: Date | null }>(siteId, `select least(
  (select min(started_at) from frondsight.sessions where site_id = $1), (select min(ts) from frondsight.events where site_id = $1 and ts > now() - interval '20 years'),
  -- Noon, so it is the same day nearly everywhere.
  (select min(first_day + time '12:00') at time zone 'UTC' from frondsight.imports where site_id = $1 and ready)) as at`, [siteId]))?.at ?? null;

/** Days whose visits are gone have no hours, so a short period with one of them is drawn by the day, unless somebody asks for something else. */
function byDay(site: Site, input: RangeInput, range: Range): Range {
  if (!site.gone_until || range.from >= site.gone_until || (range.usual !== "hour" && range.usual !== "minute")) return range;
  const buckets = (Object.keys(BUCKETS) as Bucket[]).filter(bucket => bucket === "day" || range.buckets.includes(bucket));
  return { ...range, buckets, usual: "day", bucket: buckets.find(bucket => bucket === input.per) ?? "day" };
}

/** The period that an address or a question asks for, in the time zone of the site. */
export const periodOf = async (site: Site, input: RangeInput, now = new Date()): Promise<Range> => byDay(site, input, resolveRange(input, site.timezone, now, input.range === "all" ? await firstThing(site.id) : null));
