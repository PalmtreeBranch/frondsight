import { notFound } from "next/navigation";
import { currentMember, requireMember, type Member } from "./auth/session.ts";
import { siteById, type Site } from "./core/sites.ts";
import { periodOf } from "./query/period.ts";
import { beside, chartPeriod, isoDate, type Range } from "./query/range.ts";

export type Query = Record<string, string | string[] | undefined>;
export type Search = Promise<Query>;
export const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
/** What an address says about time. A link to another page takes it along. */
export const timeOf = (query: Query) => ({ range: text(query.range), from: text(query.from), to: text(query.to), per: text(query.per), versus: text(query.versus) });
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
  return { member, site, query, range: await periodOf(site, timeOf(query)) };
}

export function rangeProps(range: Range, timezone: string) {
  const { first, last, versus } = chartPeriod(range, timezone);
  return { value: range.key, label: range.label, from: first, to: last, today: isoDate(new Date(), timezone), versus, earlier: beside(range, -1, timezone), later: beside(range, 1, timezone) };
}
