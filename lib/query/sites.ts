import { can, type Role } from "../auth/roles.ts";
import { isBusy } from "../core/gate.ts";
import { kept } from "../core/kept.ts";
import { siteById, type Site } from "../core/sites.ts";
import { missingIn, type Missing } from "../money/counted.ts";
import { pointLabels } from "../format.ts";
import { setupState } from "../setup.ts";
import { liveBrief } from "./live.ts";
import { outcomes } from "./outcomes.ts";
import { periodOf } from "./period.ts";
import { before, isoDate } from "./range.ts";
import { webOverview } from "./web.ts";

/** The periods that the page with all sites can show. */
export const CARD_RANGES = ["24h", "7d", "30d"] as const;
export type CardRange = (typeof CARD_RANGES)[number];

export interface SiteFigures {
  /** Whether anything was ever counted there. */ started: boolean; here: number; visitors: number; before: number; bars: { label: string; visitors: number }[];
  /** For whoever may see money, on a site that has earned some. */ revenue: { value: number; before: number } | null; currency: string; /** What was paid and is not in it. */ missing: Missing | null;
}

/** The same figures as on the overview of the site, in short. They are at most a minute old. */
export const figuresOf = (site: Site, key: CardRange, money: boolean): Promise<SiteFigures> => kept(site.id, `card ${key} ${isoDate(new Date(), site.timezone)}${money ? " with money" : ""}`, 60, async () => {
  const [range, has] = await Promise.all([periodOf(site, { range: key }), setupState(site)]), paid = money && has.paid;
  const [web, live, came, past, missing] = await Promise.all([webOverview(site, range), liveBrief(site), paid ? outcomes(site, range) : null, paid ? outcomes(site, before(range)) : null, paid ? missingIn(site, range) : null]);
  return {
    started: has.events || has.past, here: live.visitors, visitors: web.totals.visitors, before: web.previous.visitors, bars: web.series.map(point => ({ label: pointLabels(point.at, range.bucket).label, visitors: point.visitors })),
    revenue: came && past ? { value: came.totals.revenue, before: past.totals.revenue } : null, currency: site.currency, missing,
  };
});

/** What several sites have together. */
export interface Together { sites: number; visitors: number; before: number; here: number; /** One sum for each currency, in the order of the sites. */ revenue: { currency: string; value: number; before: number }[] }
/** Visitors are counted for each site, so somebody who was on two of them counts twice. Money is never converted: nobody has earned such a sum. */
export function together(figures: SiteFigures[]): Together {
  const sum = (of: (one: SiteFigures) => number) => figures.reduce((all, one) => all + of(one), 0), earned = Map.groupBy(figures.filter(one => one.revenue), one => one.currency);
  return {
    sites: figures.length, visitors: sum(one => one.visitors), before: sum(one => one.before), here: sum(one => one.here),
    revenue: [...earned].map(([currency, of]) => ({ currency, value: of.reduce((all, one) => all + one.revenue!.value, 0), before: of.reduce((all, one) => all + one.revenue!.before, 0) })),
  };
}

/**
 * The figures of several sites, three at a time, so somebody with a lot of them does not hold up the reports of everybody else.
 * What takes longer than `patience` is left out. It is worked out all the same, so it is there when the page is opened again.
 */
export async function figuresOfAll(sites: { id: string; role: Role }[], key: CardRange, patience = 8_000): Promise<Map<string, SiteFigures>> {
  const found = new Map<string, SiteFigures>(), line = [...sites]; let over = false, timer: NodeJS.Timeout | undefined;
  const one = async ({ id, role }: { id: string; role: Role }) => {
    try { const site = await siteById(id), figures = site && (await figuresOf(site, key, can(role, "money"))); if (figures && !over) found.set(id, figures); }
    catch (error) { if (!isBusy(error)) console.error(`The figures of site ${id} could not be worked out:`, error); }
  };
  const all = Promise.all([1, 2, 3].map(async () => { for (let next = line.shift(); next && !over; next = line.shift()) await one(next); }));
  await Promise.race([all, new Promise(resolve => { timer = setTimeout(resolve, patience); })]);
  clearTimeout(timer); over = true;
  return found;
}
