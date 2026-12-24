import { isUuid, sql, tx, type Queryable } from "./core/db.ts";
import type { Site } from "./core/sites.ts";
import { areAboutCustomers, filterLabel, filtersFor, MOST_FILTERS, NO_RIGHT, ofSegment, SEGMENT_NAME, testsOf, together, TOO_MANY, type Asked, type Filters, type Subject } from "./query/filters.ts";
import { roomFor } from "./workspace/caps.ts";
import { Wrong } from "./reports/wrong.ts";

/**
 * Filters with a name, for everybody who can open the site. An address and a question name one as `segment`, and its filters
 * then stand beside the others: `filtersFor()` takes them as its last argument. A segment holds no period.
 */
export interface Segment { id: string; name: string; filters: Filters }
/** So many for a site, on every install: they all stand in the menu. What a workspace may have besides is in `roomFor`. */
export const MOST_SEGMENTS = 100;
/** Ten filters with fifty values each could be as long as a book. */
const LONGEST = 20_000;
type Who = { accounts: boolean };
type Row = { id: string; name: string; filters: Record<string, unknown> };

const read = ({ id, name, filters }: Row): Segment => ({ id, name, filters: ofSegment(filters ?? {}) });
/** In the order that people here gave them. */
export const segmentsOf = async (siteId: string): Promise<Segment[]> => (await sql<Row>("select id, name, filters from frondsight.segments where site_id = $1 order by position, created_at, id", [siteId])).map(read);
export const segmentById = async (siteId: string, id: unknown): Promise<Segment | null> => {
  const [row] = isUuid(id) ? await sql<Row>("select id, name, filters from frondsight.segments where site_id = $1 and id = $2", [siteId, id]) : [];
  return row ? read(row) : null;
};
/** By its id or by its name, as a program asks for it. No two of a site have the same name. */
export const segmentNamed = async (siteId: string, given: string): Promise<Segment | null> => {
  const known = await segmentById(siteId, given.trim()), name = nameOf(given);
  if (known || !name) return known;
  const [row] = await sql<Row>("select id, name, filters from frondsight.segments where site_id = $1 and lower(name) = lower($2)", [siteId, name]);
  return row ? read(row) : null;
};

export const GONE = "This segment was deleted.";
/** For what a page asks for later: which filters its address names, with those of the segment. The page says when that one is gone, and shows everybody. Anything else would then show everybody under its name, so it says that instead. */
export class SegmentGone extends Error { constructor() { super(`${GONE} Load the page again.`); } }
export async function filtersIn(site: Pick<Site, "id">, subject: Subject, viewer: Who, search: URLSearchParams): Promise<Asked> {
  const id = search.get("segment"), segment = id ? await segmentById(site.id, id) : null;
  if (id && !segment) throw new SegmentGone();
  return filtersFor(subject, viewer, search, segment?.filters);
}
const nameOf = (given: unknown) => String(given ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
function cleanName(given: unknown): string {
  const name = nameOf(given);
  if (!name) throw new Error("Give the segment a name.");
  if ([...name].length > SEGMENT_NAME) throw new Error(`The name of a segment has at most ${SEGMENT_NAME} characters.`);
  // A program can name it by either, so one must not look like the other.
  if (isUuid(name)) throw new Error("Give the segment a name in words.");
  return name;
}
/** What somebody chose, as it is kept. `on` is the segment that it stands on, so that the new one lets through whoever passes both. */
function cleanFilters(given: unknown, who: Who, noun: string, on?: Filters): Filters {
  const above = ofSegment(given && typeof given === "object" && !Array.isArray(given) ? (given as Record<string, unknown>) : {}), { filters, why } = on ? together(on, above, key => filterLabel(key, noun)) : { filters: above, why: null };
  if (!filters) throw new Error(why);
  const { length } = testsOf(filters);
  if (!length) throw new Error("Choose a filter first. A segment is made of filters.");
  if (length > MOST_FILTERS) throw new Error(TOO_MANY);
  if (!who.accounts && areAboutCustomers(filters)) throw new Error(NO_RIGHT);
  if (JSON.stringify(filters).length > LONGEST) throw new Error("These filters name too many values to be kept under a name. Take some away.");
  return filters;
}

/** What was tried and must not stay. */
class Tried<T> extends Error { result: T; constructor(result: T) { super("tried"); this.result = result; } }
/** One change of the segments of a site at a time, so that two at once cannot take the same name, the last place or the same position. With `dry` it is only tried. */
const inTurn = <T>(siteId: string, work: (db: Queryable) => Promise<T>, dry = false): Promise<T> => tx(async db => {
  if (!(await db.query("select 1 from frondsight.sites where id = $1 for no key update", [siteId])).rows.length) throw new Error("This site no longer exists.");
  const result = await work(db);
  if (dry) throw new Tried(result);
  return result;
}).catch(error => { if (error instanceof Tried) return error.result; throw error; });
async function free(db: Queryable, siteId: string, name: string, except: string | null) {
  const { rows } = await db.query("select name from frondsight.segments where site_id = $1 and lower(name) = lower($2) and id is distinct from $3::uuid", [siteId, name, except]);
  if (rows.length) throw new Wrong("taken", `There is a segment called “${rows[0].name}” already. Choose another name.`, { field: "name" });
}

/** A new one, at the end of the list. `on` is the id of the segment that the filters stand on. */
export async function addSegment(site: Pick<Site, "id" | "account_noun">, who: Who & { member: string | null }, given: { name: unknown; filters: unknown; on?: unknown }, dry = false): Promise<Segment> {
  const name = cleanName(given.name), on = given.on ? await segmentById(site.id, given.on) : null;
  if (given.on && !on) throw new Error(GONE);
  const filters = cleanFilters(given.filters, who, site.account_noun, on?.filters);
  return inTurn(site.id, async db => {
    const [{ n, last }] = (await db.query("select count(*)::int as n, coalesce(max(position), 0)::int as last from frondsight.segments where site_id = $1", [site.id])).rows;
    if (n >= MOST_SEGMENTS) throw new Error(`This site has ${MOST_SEGMENTS} segments. Delete one first.`);
    await free(db, site.id, name, null);
    await roomFor("segments", site.id, db);
    return read((await db.query("insert into frondsight.segments (site_id, name, filters, position, created_by) values ($1, $2, $3, $4, $5) returning id, name, filters", [site.id, name, JSON.stringify(filters), last + 1, who.member])).rows[0]);
  }, dry);
}
/** Another name or other filters. */
export async function changeSegment(site: Pick<Site, "id" | "account_noun">, who: Who, id: unknown, change: { name?: unknown; filters?: unknown }, dry = false): Promise<Segment> {
  const name = change.name === undefined ? null : cleanName(change.name), filters = change.filters === undefined ? null : cleanFilters(change.filters, who, site.account_noun);
  if (!isUuid(id)) throw new Error(GONE);
  return inTurn(site.id, async db => {
    if (name) await free(db, site.id, name, id);
    const [row] = (await db.query("update frondsight.segments set name = coalesce($3, name), filters = coalesce($4::jsonb, filters) where site_id = $1 and id = $2 returning id, name, filters", [site.id, id, name, filters && JSON.stringify(filters)])).rows;
    if (!row) throw new Error(GONE);
    return read(row);
  }, dry);
}
/** One place up or down in the list. */
export const moveSegment = (siteId: string, id: unknown, by: -1 | 1): Promise<void> => inTurn(siteId, async db => {
  const ids: string[] = (await db.query("select id from frondsight.segments where site_id = $1 order by position, created_at, id", [siteId])).rows.map(row => row.id), at = ids.indexOf(String(id)), to = at + by;
  if (at < 0) throw new Error(GONE);
  if (to < 0 || to >= ids.length) return;
  [ids[at], ids[to]] = [ids[to], ids[at]];
  await db.query("update frondsight.segments s set position = n.at from unnest($2::uuid[]) with ordinality as n(id, at) where s.site_id = $1 and s.id = n.id and s.position <> n.at", [siteId, ids]);
});
/** False when it was gone already. */
export const deleteSegment = async (siteId: string, id: unknown): Promise<boolean> => isUuid(id) && (await sql("delete from frondsight.segments where site_id = $1 and id = $2 returning id", [siteId, id])).length > 0;

/**
 * What else goes by a segment, each in a sentence for the question before it is deleted, such as "1 shared page uses this
 * segment. It keeps the filters that it has now." Whatever is made of one adds a line here, and keeps the filters by itself.
 */
const USES: ((siteId: string, id: string) => Promise<string | null>)[] = [];
export const usedBy = async (siteId: string, id: string): Promise<string[]> => (await Promise.all(USES.map(ask => ask(siteId, id)))).filter(line => line !== null);
