import { isFilterName } from "./query/filters.ts";
import { namesPeriod } from "./query/range.ts";

type Asked = URLSearchParams | Record<string, string | string[] | undefined>;
type Change = Record<string, string | string[] | null | undefined>;
const put = (next: URLSearchParams, key: string, value: string | string[] | null | undefined) => { for (const item of Array.isArray(value) ? value : [value]) if (item) next.append(key, item); };
const written = (path: string, next: URLSearchParams) => (next.size ? `${path}?${next}` : path);

/** The same page with some of its search parameters changed. A null takes one away. */
export function withQuery(path: string, query: Record<string, string | string[] | undefined>, changes: Change): string {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (!(key in changes)) put(next, key, value);
  for (const [key, value] of Object.entries(changes)) put(next, key, value);
  return written(path, next);
}

/** The time a report is about, how its chart is cut, what it is compared with, and whether renewals count. */
const TIME = new Set(["range", "from", "to", "per", "versus", "renewals"]);
/** The filters are not all: the segment beneath them, and the one that is being changed, whose filters they are then. */
const WHOM = new Set(["segment", "change"]);
/**
 * What goes along from one report to another: the time, the filters and the segment. Every link of the menu and between reports is
 * made here. Everything else in an address belongs to its page, such as `by`, `sort`, `view`, `goal`, `q` or `p`, and stays behind.
 *
 *   carry(`/${site.id}/revenue`, query)                         the same people in the same time, on another page
 *   carry(`/${site.id}/sources`, query, { by: "country" })      with something for that page. It wins over what comes along.
 *   carry(`/${other.id}`, query, {}, "time")                    to another site, which has other people
 */
export function carry(path: string, query: Asked, own: Change = {}, what: "all" | "time" = "all"): string {
  const next = new URLSearchParams();
  for (const [key, value] of query instanceof URLSearchParams ? query : Object.entries(query)) if (!(key in own) && (TIME.has(key) || (what === "all" && (WHOM.has(key) || isFilterName(key))))) put(next, key, value);
  for (const [key, value] of Object.entries(own)) put(next, key, value);
  return written(path, next);
}

/** An address together with what its page filled in (remember.ts), as if it said it itself. One that names a period says all there is to say about time. */
export function named(search: URLSearchParams | string, added: Added): URLSearchParams {
  const next = new URLSearchParams(search), time = namesPeriod(Object.fromEntries(next));
  for (const [key, value] of Object.entries(added)) if (!(time && TIME.has(key)) && !next.get(key)) next.set(key, value);
  return next;
}

/** What a page filled in, by the names in its address. */
export type Added = Record<string, string>;
export const said = (value: string | string[] | undefined) => typeof value === "string" && value !== "";
/**
 * Fills in what an address does not say about time, from how somebody left the site (remember.ts). One that names a period says
 * all there is to say about it, so a link looks the same to everybody. The browser needs it too, for a page that is on its way.
 */
export function withTime(query: Record<string, string | string[] | undefined>, { range = "30d", per, versus, renewals }: { range?: string; per?: string; versus?: string; renewals?: string }): Added {
  const added: Added = {};
  if (namesPeriod(query)) return added;
  // A period that nobody knows, or only one of two dates, says nothing.
  delete query.from; delete query.to;
  query.range = added.range = range;
  for (const [name, value] of Object.entries({ per, versus, renewals })) if (value && !said(query[name])) query[name] = added[name] = value;
  return added;
}
