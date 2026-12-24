/**
 * Purchases of which nobody knows what led to them, and why, for whoever wants to do something about it. So only the last 30
 * days count, and of those only the time in which visits come in. A renewal is not counted: it says nothing about how things
 * are set up today.
 */
import { one, sql } from "../core/db.ts";
import { fromProvider, type Provider } from "./names.ts";
import { LONE } from "./owner.ts";

const MONTH = 30 * 86_400_000;

export interface Without {
  purchases: number; /** Nobody knows the visit. */ alone: number;
  /** Of those, the ones through a payment link, and the ones that carry the mark of DataFast. `tied` came through a payment link as well, and their visit is known, so clicks on the site do carry it. */ links: number; marks: number; tied: number;
  /** The first visit of the site, when that is less than 30 days ago. */ since: Date | null;
}
export async function withoutVisit(siteId: string, now = Date.now()): Promise<Partial<Record<Provider, Without>>> {
  const first = (await one<{ at: Date | null }>("select min(started_at) as at from frondsight.sessions where site_id = $1", [siteId]))?.at, since = first && first.getTime() > now - MONTH ? first : null;
  if (!first) return {};
  const rows = await sql<Omit<Without, "since"> & { source: Provider }>(
    `select p.source, count(*)::int as purchases, count(*) filter (where p.lone)::int as alone, count(*) filter (where p.lone and p.via = 'link')::int as links, count(*) filter (where p.lone and p.via = 'datafast')::int as marks, count(*) filter (where not p.lone and p.via = 'link')::int as tied
     from (select e.source, ${LONE} is true as lone, coalesce(e.props ->> 'via', s.props ->> 'via') as via from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
       left join frondsight.subscriptions s on s.site_id = e.site_id and s.id = e.props ->> 'subscription'
       where e.site_id = $1 and ${fromProvider("e")} and e.revenue > 0 and e.ts >= $2 and coalesce(e.props ->> 'reason', 'new') = 'new') p group by p.source`, [siteId, since ?? new Date(now - MONTH)]);
  return Object.fromEntries(rows.map(({ source, ...counts }) => [source, { ...counts, since }]));
}
