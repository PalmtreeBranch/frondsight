/**
 * Purchases of which nobody knows what led to them, and why, for whoever wants to do something about it. So only the last 30
 * days count, and of those only the time in which visits come in. A renewal is not counted: it says nothing about how things
 * are set up today. What came before the first purchase that did carry a visit stands apart, or somebody who has just done
 * what they were asked for would go on hearing of it for a month.
 */
import { one, sql } from "../core/db.ts";
import { fromProvider, type Provider } from "./names.ts";
import { LONE } from "./owner.ts";

const MONTH = 30 * 86_400_000;

/** What a purchase says of how it came about: through a payment link that carried nothing, or one that carried the visit because somebody clicked it on the site. By any other checkout that carried the visit itself, or one whose code writes the mark of DataFast and not ours. */
export type Via = "link" | "click" | "visit" | "datafast";
/** So many without a visit. `before` are those of them from before the first of their kind that carried one, and null says that none ever did. */
export interface Part { count: number; before: number | null }
export interface Without {
  purchases: number; /** Nobody knows the visit. */ alone: number;
  /** Of those, the ones through a payment link, the ones that carry the mark of DataFast, and the others. */ links: Part; marks: Part; rest: Part;
  /** And the ones that name a visit which is not here. */ lost: number;
  /** The first visit of the site, when that is less than 30 days ago. */ since: Date | null;
}
export async function withoutVisit(siteId: string, now = Date.now()): Promise<Partial<Record<Provider, Without>>> {
  const first = (await one<{ at: Date | null }>("select min(started_at) as at from frondsight.sessions where site_id = $1", [siteId]))?.at, since = first && first.getTime() > now - MONTH ? first : null;
  if (!first) return {};
  const via = "coalesce(e.props ->> 'via', s.props ->> 'via')", paid = `e.site_id = $1 and ${fromProvider("e")} and e.revenue > 0`;
  const from = "from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id left join frondsight.subscriptions s on s.site_id = e.site_id and s.id = e.props ->> 'subscription'";
  const part = (which: string, carried: string) => `json_build_object('count', count(*) filter (where p.lone and ${which}), 'before', case when f.${carried} is not null then count(*) filter (where p.lone and ${which} and p.ts < f.${carried}) end)`;
  // All of the past is only looked through when something is missing, and then for the first one that carried a visit. One that is not here proves nothing: two sites can have one account, and it was a click on the other.
  const rows = await sql<Omit<Without, "since"> & { source: Provider }>(
    `with p as materialized (select e.source, e.ts, ${LONE} is true as lone, ${via} as via ${from} where ${paid} and e.ts >= $2 and coalesce(e.props ->> 'reason', 'new') = 'new'),
     f as (select e.source, min(e.ts) filter (where ${via} = 'click') as click, min(e.ts) filter (where ${via} = 'visit') as visit ${from}
       where (select bool_or(p.lone and coalesce(p.via, 'link') in ('link', 'datafast')) from p) and ${paid} and ${via} in ('click', 'visit') and ${LONE} is not true group by e.source)
     select p.source, count(*)::int as purchases, count(*) filter (where p.lone)::int as alone, ${part("p.via = 'link'", "click")} as links, ${part("p.via = 'datafast'", "visit")} as marks, ${part("p.via is null", "visit")} as rest,
       count(*) filter (where p.lone and p.via in ('click', 'visit'))::int as lost from p left join f on f.source = p.source group by p.source, f.click, f.visit`, [siteId, since ?? new Date(now - MONTH)]);
  return Object.fromEntries(rows.map(({ source, ...counts }) => [source, { ...counts, since }]));
}
