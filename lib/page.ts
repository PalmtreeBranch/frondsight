import { notFound, redirect } from "next/navigation";
import { siteFor, type Insider } from "./auth/rights.ts";
import { currentMember, requireMember } from "./auth/session.ts";
import { hosted } from "./core/env.ts";
import { Busy } from "./core/gate.ts";
import type { Site } from "./core/sites.ts";
import { limits } from "./ingest/ratelimit.ts";
import { placesTold, type PlacesTold } from "./places/told.ts";
import { filtersFor, type Asked, type Subject } from "./query/filters.ts";
import { periodOf } from "./query/period.ts";
import { beside, chartPeriod, isoDate, type Range } from "./query/range.ts";
import { whom } from "./query/whom.ts";
import { memberView, type Viewer } from "./share/view.ts";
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
 * may not see is not there. One whose workspace is locked leads to where that can be changed, unless `locked` is fine.
 */
export async function openPage(params: Promise<{ site: string }>, searchParams?: Search, options: { locked?: "fine"; role?: "admin" } = {}): Promise<{ member: Insider; site: Site; query: Query; range: Range }> {
  const [{ site: id }, query, member] = await Promise.all([params, searchParams ?? (Promise.resolve({}) as Search), requireMember()]);
  const { site, role } = (await siteFor(member.id, id, true)) ?? notFound();
  if (options.role === "admin" && role !== "admin") notFound();
  if (options.locked !== "fine" && !(await standing(site.workspace_id)).reports) redirect(`/workspace/${site.workspace_id}`);
  if (hosted() && !limits.pages.allow(site.workspace_id)) throw new Busy();
  return { member: { ...member, role }, site, query, range: await periodOf(site, timeOf(query)) };
}

export function rangeProps(range: Range, timezone: string) {
  const { first, last, versus } = chartPeriod(range, timezone);
  return { value: range.key, label: range.label, from: first, to: last, today: isoDate(new Date(), timezone), versus, earlier: beside(range, -1, timezone), later: beside(range, 1, timezone) };
}

/** What <FilterButton> and <FilterBar> need to know about a page. */
export interface BarProps { siteId: string; subject: Subject; noun: string; accounts: boolean; places: PlacesTold | null }
/**
 * What a page is narrowed to. Every page of a report asks this once, hands `filters` to each of its questions and `bar` to the
 * button and the bar. `subject` says what the page is made of, see `filtersFor`: what it cannot follow is not in `filters`, so
 * its numbers are those without it, and the bar says why.
 */
export async function narrowed(site: Site, member: Insider, query: Query, subject: Subject): Promise<Asked & { viewer: Viewer; bar: BarProps; /** Whether any filter is followed. */ any: boolean }> {
  const viewer = memberView(member.role), asked = filtersFor(subject, viewer, query);
  // The countries of search terms are what Google says, and out of no file.
  const places = subject === "search" ? null : await placesTold(Object.keys(asked.filters));
  return { ...asked, filters: await whom(site, viewer, asked.filters), viewer, any: Object.keys(asked.filters).length > 0, bar: { siteId: site.id, subject, noun: site.account_noun, accounts: viewer.accounts, places } };
}
