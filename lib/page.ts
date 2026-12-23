import { notFound, redirect } from "next/navigation";
import { siteFor, type Insider } from "./auth/rights.ts";
import { currentMember, requireMember } from "./auth/session.ts";
import { hosted } from "./core/env.ts";
import { Busy } from "./core/gate.ts";
import type { Site } from "./core/sites.ts";
import { limits } from "./ingest/ratelimit.ts";
import { isoDate, resolveRange, type Range } from "./query/range.ts";
import { standing } from "./workspace/standing.ts";

export type Query = Record<string, string | string[] | undefined>;
export type Search = Promise<Query>;
export const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
export const pageNumber = (value: string | string[] | undefined) => Math.min(100_000, Math.max(1, Math.trunc(Number(text(value))) || 1));

/** A part of the address as text. Next gives it encoded to a page, and decoded to the function that makes its title. */
export const fromAddress = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };

/** The name of one item, for the tab of the browser. A title is made apart from its page, so it checks who asks on its own. */
export async function itemTitle(siteId: string, read: () => Promise<string | undefined>, otherwise: string): Promise<{ title: string }> {
  const member = await currentMember(), found = member && (await siteFor(member.id, siteId));
  return { title: (found && (await standing(found.site.workspace_id)).reports && (await read())) || otherwise };
}

/**
 * Every page of a site starts here: somebody who is signed in, a site of theirs, and the search parameters. A site that they
 * may not see is not there. One whose workspace is locked leads to where that can be changed, unless `locked` is fine.
 */
export async function openPage(params: Promise<{ site: string }>, searchParams?: Search, options: { locked?: "fine"; role?: "admin" } = {}): Promise<{ member: Insider; site: Site; query: Query; range: Range }> {
  const [{ site: id }, query, member] = await Promise.all([params, searchParams ?? (Promise.resolve({}) as Search), requireMember()]);
  const { site, role } = (await siteFor(member.id, id, true)) ?? notFound();
  if (options.role === "admin" && role !== "admin") notFound();
  if (options.locked !== "fine" && !(await standing(site.workspace_id)).reports) redirect(`/workspace/${site.workspace_id}`);
  if (hosted() && !limits.pages.allow(site.workspace_id)) throw new Busy();
  return { member: { ...member, role }, site, query, range: resolveRange({ range: text(query.range), from: text(query.from), to: text(query.to) }, site.timezone) };
}

export function rangeProps(range: Range, timezone: string) {
  return { value: range.key, label: range.label, from: isoDate(range.from, timezone), to: isoDate(new Date(range.to.getTime() - 1000), timezone), today: isoDate(new Date(), timezone) };
}
