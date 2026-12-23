import { keepWithin } from "./auth/prefs.ts";
import { tx } from "./core/db.ts";
import { BUCKETS, namesPeriod, RANGE_OPTIONS, type Bucket, type RangeKey } from "./query/range.ts";

/**
 * How somebody left a site: the period, how charts are cut, which tab of a card is open, how each table is sorted. It is kept
 * for each person and site, and it holds when the address says nothing. Only what somebody chooses is kept, two seconds after
 * the last change, and never what an address brings. Filters, own dates and the last 30 minutes are not kept, because whoever
 * comes back tomorrow would take them for everything there is.
 *
 *   openPage(params, searchParams)       fills in the period, the step and the comparison, for every page
 *   asLeft(opened, "sources")            fills in what a table is split by, and its order
 *   rangeProps(range, site.timezone)     makes the page write what was filled in into its address, so a copied link shows the same
 *   useView("figure")                    in a component of the browser: what was chosen, and how to choose
 *   <QuerySelect name="by" keep="sources" …/>, <Head keep={["sources", "revenue"]} …/>   choices that stand in the address
 */
export interface View {
  range?: RangeKey; per?: Bucket; versus?: "year" | "none"; renewals?: "without"; /** Periods with a star, which stand beside the button. */ stars?: RangeKey[];
  /** What the overview draws as a line and as bars, which event it counts beside signups and revenue, and whether it is held against the period before. */
  figure?: string; aim?: string; goal?: string; compare?: true;
  /** The open tab of a card, or what a table is split by, and the order, by the name of the card or table. */
  tabs?: Record<string, string>; sorts?: Record<string, string>;
}
/** With null for what goes back to how it was at first. */
export type ViewChange = { [Name in Exclude<keyof View, "tabs" | "sorts">]?: View[Name] | null } & { tabs?: Record<string, string | null>; sorts?: Record<string, string | null> };

/** In bytes for one site, and how many sites of one person. The ones that changed last stay. */
const MOST = 600, SITES = 25, STARS = 5;
const PREFIX = "view:";

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const word = (value: unknown) => (typeof value === "string" && value.length > 0 && value.length <= 80 && !/[\u0000-\u001f]/.test(value) ? value : undefined);
const words = (value: unknown) => { const found = Object.entries(record(value)).flatMap(([name, item]) => (/^[a-z]{1,16}$/.test(name) && word(item) ? [[name, word(item)!]] : [])); return found.length ? Object.fromEntries(found) as Record<string, string> : undefined; };
const period = (value: unknown) => RANGE_OPTIONS.find(({ key }) => key === value)?.key;

/** Only what has the right form. Whether there is such a tab or column is checked where it is used, as with an address. */
function tidy(value: unknown): View {
  const given = record(value), stars = Array.isArray(given.stars) ? [...new Set(given.stars.flatMap(star => period(star) ?? []))].slice(0, STARS) : [];
  const view: View = {
    range: period(given.range), per: typeof given.per === "string" && Object.hasOwn(BUCKETS, given.per) ? given.per as Bucket : undefined, versus: given.versus === "year" || given.versus === "none" ? given.versus : undefined, renewals: given.renewals === "without" ? "without" : undefined,
    stars: stars.length ? stars : undefined, figure: word(given.figure), aim: word(given.aim), goal: word(given.goal), compare: given.compare === true ? true : undefined, tabs: words(given.tabs), sorts: words(given.sorts),
  };
  return Object.fromEntries(Object.entries(view).filter(([, item]) => item !== undefined));
}

export const viewOf = (prefs: Record<string, unknown>, siteId: string): View => tidy(prefs[PREFIX + siteId]);

/** Field by field, so that two tabs do not undo each other. */
export function merged(view: View, change: unknown): View {
  const given = record(change), next = { ...view, ...given, tabs: { ...view.tabs, ...record(given.tabs) }, sorts: { ...view.sorts, ...record(given.sorts) } };
  return tidy(next);
}

/** What was chosen last always finds room. The orders and tabs from before make way for it, and only then is it refused. */
function fitting(view: View, change: unknown): View | null {
  const next = merged(view, change), fits = () => Buffer.byteLength(JSON.stringify(next)) <= MOST;
  for (const kind of ["sorts", "tabs"] as const) for (const name of Object.keys(next[kind] ?? {})) { if (fits()) return next; if (!(name in record(record(change)[kind]))) delete next[kind]![name]; }
  return fits() ? next : null;
}

/** False when it would need too much room, or when nobody is called that any more. */
export const keepView = (memberId: string, siteId: string, change: unknown): Promise<boolean> => tx(async client => {
  const { rows: [member] } = await client.query("select prefs from frondsight.members where id = $1 for update", [memberId]);
  if (!member) return false;
  const prefs = record(member.prefs), name = PREFIX + siteId, view = fitting(viewOf(prefs, siteId), change), at = (key: string) => Number(record(prefs[key]).at) || 0;
  if (!view) return false;
  // With a site goes what somebody looked at there.
  const kept = Object.keys(prefs).filter(key => key.startsWith(PREFIX) && key !== name), { rows } = await client.query("select id from frondsight.sites where id = any($1)", [kept.map(key => key.slice(PREFIX.length))]), there = new Set(rows.map(({ id }) => PREFIX + id));
  const others = kept.filter(key => there.has(key)).sort((a, b) => at(b) - at(a)), gone = [name, ...kept.filter(key => !there.has(key)), ...others.slice(SITES - 1)];
  return keepWithin(client, memberId, gone, Object.keys(view).length ? { [name]: { ...view, at: Math.floor(Date.now() / 1000) } } : {});
});

type Query = Record<string, string | string[] | undefined>;
/** What a page filled in, by the names in its address. */
export type Added = Record<string, string>;
const said = (value: string | string[] | undefined) => typeof value === "string" && value !== "";

/**
 * Fills in what an address does not say about time. One that names a period says all there is to say about it, so a link looks
 * the same to everybody.
 */
export function withTime(query: Query, view: View): Added {
  const added: Added = {};
  if (namesPeriod(query)) return added;
  const { range = "30d", per, versus, renewals } = view;
  // A period that nobody knows, or only one of two dates, says nothing.
  delete query.from; delete query.to;
  query.range = added.range = range;
  for (const [name, value] of Object.entries({ per, versus, renewals })) if (value && !said(query[name])) query[name] = added[name] = value;
  return added;
}

/** Fills in one more, as far as the address does not say it. */
export function fill({ query, range: { added } }: { query: Query; range: { added?: Added } }, name: string, value: string | undefined): void {
  if (!value || said(query[name])) return;
  query[name] = value; if (added) added[name] = value;
}

/** Fills in how somebody left a table. What it is split by, and its order, have these names in the address unless the page says others. */
export function asLeft(opened: { query: Query; view: View; range: { added?: Added } }, table: string, { by = "by", sort = "sort" }: { by?: string; sort?: string } = {}): void {
  fill(opened, by, opened.view.tabs?.[table]); fill(opened, sort, opened.view.sorts?.[table]);
}
