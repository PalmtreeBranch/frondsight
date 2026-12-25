import { isUuid, one, sql } from "./core/db.ts";
import { FILTER_NAMES, readFilters, testsOf, type Filters } from "./query/filters.ts";

/** Saved filter presets per site, stored in `frondsight.segments`. */
export interface Segment {
  id: string;
  name: string;
  filters: Filters;
  position: number;
  created_at: Date;
}

const MAX_SEGMENTS = 50;

function cleanName(raw: unknown): string {
  const text = typeof raw === "string" ? raw.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 60) : "";
  if (!text) throw new Error("Give the segment a name.");
  return text;
}

function cleanFilters(raw: unknown): Filters {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Choose at least one filter for the segment.");
  const input: Record<string, string | string[] | undefined> = {};
  for (const name of FILTER_NAMES) {
    const val = (raw as Record<string, unknown>)[name];
    if (typeof val === "string") input[name] = val;
    else if (Array.isArray(val)) input[name] = val.filter((v): v is string => typeof v === "string");
  }
  const parsed = readFilters(input);
  if (!testsOf(parsed).length) throw new Error("Choose at least one filter for the segment.");
  return parsed;
}

export const listSegments = (siteId: string) =>
  sql<Segment>(
    "select id, name, filters, position, created_at from frondsight.segments where site_id = $1 order by position, created_at, id",
    [siteId],
  );

export async function createSegment(siteId: string, memberId: string | null, given: { name: unknown; filters: unknown }): Promise<Segment> {
  const name = cleanName(given.name);
  const filters = cleanFilters(given.filters);
  const countRow = await one<{ n: number }>("select count(*)::int as n from frondsight.segments where site_id = $1", [siteId]);
  if ((countRow?.n ?? 0) >= MAX_SEGMENTS) throw new Error(`A site can have at most ${MAX_SEGMENTS} saved segments.`);
  const row = await one<Segment>(
    `insert into frondsight.segments (site_id, name, filters, position, created_by)
     values ($1, $2, $3::jsonb, coalesce((select max(position) + 1 from frondsight.segments where site_id = $1), 0), $4)
     returning id, name, filters, position, created_at`,
    [siteId, name, JSON.stringify(filters), memberId],
  );
  return row!;
}

export async function deleteSegment(siteId: string, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const removed = await one<{ id: string }>("delete from frondsight.segments where site_id = $1 and id = $2 returning id", [siteId, id]);
  return Boolean(removed);
}
