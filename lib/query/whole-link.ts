import type { Params } from "../core/db.ts";
import { TAGS, type Tag } from "../links.ts";
import { columnOf, NONE } from "./filters.ts";

/**
 * A whole link: the page on which a visit began, together with the campaign tags it came with. It is put together from what is
 * kept of a visit and is never the address as it arrived, because an address can hold what is about one person.
 */
export const WHOLE = ["entry", ...TAGS] as const;
export type LinkPart = "entry" | Tag;
export type WholeLink = Record<LinkPart, string | null>;

/** As one value, so that it can be counted and compared, written as Postgres writes a list. What is missing is null. Of a visit that says nothing at all, nobody knows the link. */
export function writeLink(parts: readonly (string | null)[]): string {
  const said = parts.map(part => (part === NONE ? null : part));
  return said.some(part => part !== null) ? `[${said.map(part => JSON.stringify(part)).join(", ")}]` : NONE;
}
export function readLink(value: string): WholeLink | null {
  let parts: unknown;
  try { parts = JSON.parse(value); } catch { return null; }
  return Array.isArray(parts) && parts.length === WHOLE.length && parts.every(part => part === null || typeof part === "string") ? (Object.fromEntries(WHOLE.map((part, i) => [part, parts[i]])) as WholeLink) : null;
}
/** The same for a visit in the database, as the same text. */
export const wholeSql = (params: Params, alias: string) => `case when num_nonnulls(${WHOLE.map(part => columnOf(params, part, alias)).join(", ")}) > 0 then json_build_array(${WHOLE.map(part => columnOf(params, part, alias)).join(", ")})::text end`;
/** Its parts one by one, for a table or a program. */
export const linkParts = ({ entry, utm_source, utm_medium, utm_campaign, utm_content, utm_term }: WholeLink) => ({ page: entry, source: utm_source, medium: utm_medium, campaign: utm_campaign, ad: utm_content, term: utm_term });

/** As somebody would write it: /pricing?utm_source=newsletter&utm_campaign=spring. */
export function linkText({ entry, ...tags }: WholeLink): string {
  const said = TAGS.flatMap(tag => (tags[tag] === null ? [] : [`${tag}=${tags[tag]}`]));
  return `${entry ?? ""}${said.length ? `?${said.join("&")}` : ""}`;
}

const covers = (link: WholeLink, other: WholeLink) => WHOLE.every(part => link[part] === null || other[part] === link[part]);
/**
 * The filters that leave the visits over one link and no others. What the link does not have is only said when another of the
 * `all` has it and is the same otherwise, so that nobody reads "No search term" where there never was one.
 */
export function linkFilters(link: WholeLink, all: WholeLink[]): Partial<Record<LinkPart, string>> {
  const near = all.filter(other => covers(link, other));
  return Object.fromEntries(WHOLE.flatMap(part => (link[part] !== null ? [[part, link[part]]] : near.some(other => other[part] !== null) ? [[part, NONE]] : [])));
}
