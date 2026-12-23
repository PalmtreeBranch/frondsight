import { notFound, redirect } from "next/navigation";
import { keepPref } from "./auth/prefs.ts";
import { siteFor, type Insider } from "./auth/rights.ts";
import { currentMember, requireMember } from "./auth/session.ts";
import { hosted } from "./core/env.ts";
import { Busy } from "./core/gate.ts";
import type { Site } from "./core/sites.ts";
import { limits } from "./ingest/ratelimit.ts";
import { periodOf } from "./query/period.ts";
import { beside, chartPeriod, isoDate, type Range } from "./query/range.ts";
import { standing } from "./workspace/standing.ts";

export type Query = Record<string, string | string[] | undefined>;
export type Search = Promise<Query>;
export const text = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
/** What an address says about time. A link to another page takes it along. */
export const timeOf = (query: Query) => ({ range: text(query.range), from: text(query.from), to: text(query.to), per: text(query.per), versus: text(query.versus) });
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
 * may not see is not there. One whose workspace is locked leads to where that can be changed, unless `locked` is fine. A page
 * that is not for every role asks `can(member.role, ...)` and shows `NotAllowed` in its place.
 */
export async function openPage(params: Promise<{ site: string }>, searchParams?: Search, options: { locked?: "fine" } = {}): Promise<{ member: Insider; site: Site; query: Query; range: Range }> {
  const [{ site: id }, query, member] = await Promise.all([params, searchParams ?? (Promise.resolve({}) as Search), requireMember()]);
  const { site, role, all } = (await siteFor(member.id, id, true)) ?? notFound();
  if (options.locked !== "fine" && !(await standing(site.workspace_id)).reports) redirect(`/workspace/${site.workspace_id}`);
  if (hosted() && !limits.pages.allow(site.workspace_id)) throw new Busy();
  // The start leads back to it. No page fails because that could not be written down.
  if (member.last !== site.id) await keepPref(member.id, "last", site.id).catch(() => false);
  return { member: { ...member, role, all }, site, query, range: await periodOf(site, timeOf(query)) };
}

export function rangeProps(range: Range, timezone: string) {
  const { first, last, versus } = chartPeriod(range, timezone);
  return { value: range.key, label: range.label, from: first, to: last, today: isoDate(new Date(), timezone), versus, earlier: beside(range, -1, timezone), later: beside(range, 1, timezone) };
}
