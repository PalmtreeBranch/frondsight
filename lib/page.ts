import { notFound } from "next/navigation";
import { currentMember, requireMember, type Member } from "./auth/session.ts";
import { siteById, type Site } from "./core/sites.ts";
import { isoDate, resolveRange, type Range } from "./query/range.ts";

export type Query = Record<string, string | string[] | undefined>;
export type Search = Promise<Query>;
export const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
export const pageNumber = (value: string | string[] | undefined) => Math.min(100_000, Math.max(1, Math.trunc(Number(text(value))) || 1));

/** A part of the address as text. Next gives it encoded to a page, and decoded to the function that makes its title. */
export const fromAddress = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };

/** The name of one item, for the tab of the browser. A title is made apart from its page, so it checks who asks on its own. */
export const itemTitle = async (read: () => Promise<string | undefined>, otherwise: string) => ({ title: ((await currentMember()) && (await read())) || otherwise });

/** Every page starts here: a signed-in member, a site that exists, and the search parameters. */
export async function openPage(params: Promise<{ site: string }>, searchParams?: Search): Promise<{ member: Member; site: Site; query: Record<string, string | string[] | undefined>; range: Range }> {
  const [{ site: id }, query, member] = await Promise.all([params, searchParams ?? (Promise.resolve({}) as Search), requireMember()]);
  const site = await siteById(id, true);
  if (!site) notFound();
  return { member, site, query, range: resolveRange({ range: text(query.range), from: text(query.from), to: text(query.to) }, site.timezone) };
}

export function rangeProps(range: Range, timezone: string) {
  return { value: range.key, label: range.label, from: isoDate(range.from, timezone), to: isoDate(new Date(range.to.getTime() - 1000), timezone), today: isoDate(new Date(), timezone) };
}
