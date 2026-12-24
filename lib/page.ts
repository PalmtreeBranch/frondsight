import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { cache, cacheSignal } from "react";
import { keepPref, prefsOf } from "./auth/prefs.ts";
import { siteFor, type Insider } from "./auth/rights.ts";
import { can } from "./auth/roles.ts";
import { currentMember, requireMember } from "./auth/session.ts";
import { hosted } from "./core/env.ts";
import { Busy } from "./core/gate.ts";
import type { Site } from "./core/sites.ts";
import { making, pagesWait } from "./core/waits.ts";
import { sameNow } from "./demo/crowd.ts";
import { forGuests, GUEST, inGuestLine, openDemo } from "./demo/guest.ts";
import { isOpenDemo } from "./demo/open.ts";
import { withTime, type Added } from "./href.ts";
import { limits } from "./ingest/ratelimit.ts";
import { placesTold, type PlacesTold } from "./places/told.ts";
import { busyText } from "./query/busy.ts";
import { filtersFor, testsOf, type Asked, type Subject } from "./query/filters.ts";
import { periodOf } from "./query/period.ts";
import { headingOf, type Range } from "./query/range.ts";
import { whom } from "./query/whom.ts";
import { viewOf, type View } from "./remember.ts";
import { segmentsOf, type Segment } from "./segments.ts";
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
  if (isOpenDemo(siteId)) return { title: (await read()) || otherwise };
  const member = await currentMember(), found = member && (await siteFor(member.id, siteId));
  return { title: (found && (await standing(found.site.workspace_id)).reports && (await read())) || otherwise };
}

/**
 * Ends when nobody waits for this page any more: its connection was closed, or the browser said that somebody has gone on
 * (`leave` in core/waits.ts). Once the figures of a page are sent, React does not hear of a tab that is closed and goes on with
 * the lists. Next does, and then calls what it was given for after the answer.
 */
const reader = cache(() => {
  const page = new AbortController(), render = cacheSignal();
  if (render) { render.addEventListener("abort", () => page.abort(render.reason), { once: true }); after(() => page.abort(nobody())); }
  return page;
});
/** Why the rest of a page is not made when nobody is there to read it. Next writes any other error into the log, as if something had gone wrong. */
const nobody = (): unknown => { try { return notFound(); } catch (quiet) { return quiet; } };
pagesWait(() => (cacheSignal() ? reader().signal : null));

/** How somebody left a site. Asked once for the frame and the page in it. */
export const viewFor = cache(async (memberId: string, siteId: string): Promise<View> => viewOf(await prefsOf(memberId), siteId));

/** What a page starts with. `query` is what its address says, together with what was filled in from how somebody left the site. */
export interface Opened { /** As the browser asked for it. */ address: string; member: Insider; site: Site; query: Query; range: Range & { /** What was filled in, for `rangeProps`. */ added: Added }; view: View }
/**
 * Every page of a site starts here: somebody who is signed in, a site of theirs, and the search parameters. A site that they
 * may not see is not there. One whose workspace is locked leads to where that can be changed, unless `locked` is fine. A page
 * that is not for every role asks `can(member.role, ...)` and shows `NotAllowed` in its place. The open demo needs nobody to be
 * signed in, and has only the pages that are named in demo/guest.ts.
 */
export async function openPage(params: Promise<{ site: string }>, searchParams?: Search, options: { locked?: "fine" } = {}): Promise<Opened> {
  const [{ site: id }, query, head] = await Promise.all([params, searchParams ?? (Promise.resolve({}) as Search), headers()]), address = head.get("x-path") ?? "";
  if (isOpenDemo(id)) {
    const site = (forGuests(address) && (await openDemo(head))) || notFound(), own = { ...query };
    await inGuestLine(head, cacheSignal());
    return { address, member: GUEST, site, query: own, range: { ...(await periodOf(site, timeOf(own), sameNow())), added: {} }, view: {} };
  }
  const member = await requireMember(), render = cacheSignal();
  if (render && address) making(member.id, address, reader(), render);
  const [found, view] = await Promise.all([siteFor(member.id, id, true), viewFor(member.id, id)]), { site, role, all } = found ?? notFound();
  if (options.locked !== "fine" && !(await standing(site.workspace_id)).reports) redirect(`/workspace/${site.workspace_id}`);
  if (hosted() && !limits.pages.allow(site.workspace_id)) throw new Busy();
  // The start leads back to it. No page fails because that could not be written down.
  if (member.last !== site.id) await keepPref(member.id, "last", site.id).catch(() => false);
  // A copy, because what is remembered comes in, and `narrowed` takes out what no longer exists.
  const own = { ...query }, added = withTime(own, view);
  return { address, member: { ...member, role, all }, site, query: own, range: { ...(await periodOf(site, timeOf(own))), added }, view };
}

/** A list that comes after the figures of its page. */
export interface Coming<T> { /** What the browser asked for, to say that nobody waits any more. */ address: string; come: Promise<Came<T>> }
/** The list, or why there is none, or that whoever asked had gone on before it was there. */
export interface Came<T> { list?: T; said?: string; left?: true }
/**
 * For a list that takes longer than the figures of its page. They are shown without it, and it follows in its own place, see
 * `useComing`. When there is too much going on for it, it says so there and takes nothing else along.
 */
export function later<T>({ address }: Pick<Opened, "address">, work: Promise<T>): Coming<T> {
  const { signal } = reader(), come = work.then((list): Came<T> => ({ list }), (error): Came<T> => { const said = busyText(error); if (said) return { said }; if (signal.aborted) return { left: true }; throw error; });
  // Nobody looks at it before the figures are there.
  come.catch(() => {});
  return { address, come };
}

/** For <RangePicker>. It goes by the clock of the server, so both say the same. */
export function rangeProps(range: Range & { added?: Added }, timezone: string) {
  const now = new Date();
  return { page: headingOf(range, timezone, now), timezone, now: now.toISOString(), added: range.added ?? {} };
}

/** What <FilterButton> and <FilterBar> need to know about a page. */
export interface BarProps { siteId: string; subject: Subject; noun: string; accounts: boolean; places: PlacesTold | null; /** The segments of the site, for the menu. */ segments: Pick<Segment, "id" | "name">[]; /** The one that the page is narrowed to. */ segment: Segment | null; /** Whether whoever looks may change segments. */ manage: boolean }
/**
 * What a page is narrowed to. Every page of a report asks this once, hands `filters` to each of its questions and `bar` to the
 * button and the bar. `subject` says what the page is made of, see `filtersFor`: what it cannot follow is not in `filters`, so
 * its numbers are those without it, and the bar says why.
 */
export async function narrowed(site: Site, member: Insider, query: Query, subject: Subject): Promise<Asked & { viewer: Viewer; bar: BarProps; /** Whether any filter is followed. */ any: boolean }> {
  const viewer = memberView(member.role, member.all), segments = await segmentsOf(site.id), segment = segments.find(({ id }) => id === [query.segment].flat()[0]) ?? null;
  // Everybody is shown when somebody has deleted it since. The bar says so, and no link or download of the page may name it any more. Of several it is the first, as in the browser and in the lists that come later.
  if (segment) query.segment = segment.id; else delete query.segment;
  const asked = filtersFor(subject, viewer, query, segment?.filters), tests = testsOf(asked.filters);
  // The countries of search terms are what Google says, and out of no file.
  const places = subject === "search" ? null : await placesTold(tests.map(({ key }) => key));
  return { ...asked, filters: await whom(site, viewer, asked.filters), viewer, any: tests.length > 0, bar: { siteId: site.id, subject, noun: site.account_noun, accounts: viewer.accounts, places, segments: segments.map(({ id, name }) => ({ id, name })), segment, manage: can(member.role, "manage") } };
}
