import { sql } from "../core/db.ts";
import { siteById } from "../core/sites.ts";
import { count, money, several } from "../format.ts";
import { patiently } from "../query/ask.ts";
import { outcomes } from "../query/outcomes.ts";
import { periodOf } from "../query/period.ts";
import { isoDate } from "../query/range.ts";
import { webOverview } from "../query/web.ts";
import { listed } from "../sync/words.ts";
import { dayOf } from "../usage/breakdown.ts";
import { MADE } from "../usage/meter.ts";

/** What a workspace has seen since it began. The figures are those of the overview for the same days, added up over its sites. */
export interface Seen { days: number; events: number; visits: number; signups: number; customers: number; /** By currency, the largest first. */ revenue: { currency: string; value: number }[] }

/** A workspace can have fifty sites with a long history each. A mail does not wait for longer than this, and goes out without the figures. */
const FOR = 30_000;

/** Null when nothing has arrived. */
export async function seenIn(workspaceId: string, now: Date): Promise<Seen | null> {
  const [{ first, events }] = await sql<{ first: string | null; events: number }>(`select to_char(min(u.day), 'YYYY-MM-DD') as first, coalesce(sum(u.events), 0)::bigint as events
    from frondsight.usage u join frondsight.workspaces w on w.id = u.workspace_id where u.workspace_id = $1 and u.day >= ${MADE} and u.events > 0`, [workspaceId]);
  if (!first) return null;
  const began = new Date(`${first}T00:00:00Z`), seen = { days: Math.max(1, Math.round((new Date(dayOf(now)).getTime() - began.getTime()) / 86_400_000)), events, visits: 0, signups: 0, customers: 0 }, earned = new Map<string, number>();
  const sites = await sql<{ id: string }>("select id from frondsight.sites where workspace_id = $1 and closed_at is null order by id", [workspaceId]);
  // One after the other, because somebody else is looking at reports in the meantime.
  await patiently(async () => {
    for (const { id } of sites) {
      const site = await siteById(id);
      if (!site) continue;
      const range = await periodOf(site, { range: "custom", from: isoDate(began, site.timezone), to: isoDate(now, site.timezone) }, now), [web, { totals }] = await Promise.all([webOverview(site, range), outcomes(site, range)]);
      seen.visits += web.totals.visits; seen.signups += totals.signups; seen.customers += totals.customers;
      if (totals.revenue > 0) earned.set(site.currency, (earned.get(site.currency) ?? 0) + totals.revenue);
    }
  }, FOR);
  return { ...seen, revenue: [...earned].map(([currency, value]) => ({ currency, value })).sort((a, b) => b.value - a.value) };
}

/** "In 11 days FrondSight saw 4,210 visits, 31 new accounts and EUR 1,240 in revenue." What is nothing is left out. */
export function seenText({ days, events, visits, signups, customers, revenue }: Seen): string {
  const parts = [visits && several(visits, "visit"), signups && several(signups, "new account"), customers && several(customers, "new customer"), revenue.length && `${listed(revenue.map(({ currency, value }) => money(value, currency)), "and")} in revenue`].filter(part => !!part) as string[];
  return `In ${days === 1 ? "one day" : `${count(days)} days`} FrondSight saw ${parts.length ? listed(parts, "and") : several(events, "event")}.`;
}
