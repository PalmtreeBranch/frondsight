import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import { ask, patiently } from "../query/ask.ts";
import { notExcluded } from "../query/filters.ts";
import type { Viewer } from "../share/view.ts";
import { about, paidSql, scoreOn } from "./score.ts";
import { likelyFor, ratingOf, visitsLearned, yearOf } from "./shown.ts";

/**
 * How likely somebody is to pay who is only known by a visit. An account has a figure of its own. A visitor without one gets a
 * word only where enough earlier visits like theirs were followed to the end: from the same channel and with as many pages, which
 * is all that is known of a visit while it runs. It is a share of visits that did happen, and nothing about the person.
 */
export interface VisitsLearned { day: string; visits: number; /** Visits after which somebody became a customer within `WITHIN` days. */ won: number; /** How many customers that were. */ customers: number; rows: [channel: string, pages: number, visits: number, won: number][] }
export const WITHIN = 30, NEEDS = { visits: 1_000, customers: 10 };
const LEAST = { visits: 100, won: 3 }, PAGES = [1, 2, 4, 7, 10], WATCHED_DAYS = 90;

/** Reads the visits of 90 days, up to 30 days ago, so that of each one it is known what came of it. Whoever had an account before is no news and not in it. */
export async function learnVisits(site: Pick<Site, "id" | "short_days">, day: string, now = new Date()): Promise<VisitsLearned> {
  const until = new Date(now.getTime() - WITHIN * 86_400_000), since = new Date(until.getTime() - WATCHED_DAYS * 86_400_000);
  return patiently(async () => {
    const rows = await ask<{ channel: string; pages: number; visits: number; won: number; customers: number; all: number }>(site.id, `
      with v as materialized (select s.id, coalesce(s.channel, '') as channel, s.started_at, coalesce(s.account_id, k.account_id) as account, (select max(n) from unnest(array[${PAGES}]) n where n <= greatest(s.pageviews, 1)) as pages
          from frondsight.sessions s left join (select visitor_id, min(account_id) as account_id from frondsight.sessions where site_id = $1 and account_id is not null and started_at >= $2 group by 1) k on k.visitor_id = s.visitor_id
          where s.site_id = $1 and s.started_at >= $2 and s.started_at < $3 and ${notExcluded("s")}),
        a as materialized (select x.id, x.began, ${paidSql(site, "$1", "x.id")} as paid from (select a.id, coalesce(a.created_at, a.first_seen_at) as began from frondsight.accounts a where a.site_id = $1 and not a.excluded and a.id in (select account from v)) x),
        w as (select v.*, case when a.paid >= v.started_at and a.paid < v.started_at + interval '${WITHIN} days' then a.id end as won from v left join a on a.id = v.account where a.id is null or a.began >= v.started_at - interval '5 minutes')
      select channel, pages, count(*)::int as visits, count(won)::int as won, (select count(distinct won)::int from w) as customers from w group by 1, 2 order by 3 desc`, [site.id, since, until]);
    return { day, visits: rows.reduce((sum, row) => sum + row.visits, 0), won: rows.reduce((sum, row) => sum + row.won, 0), customers: rows[0]?.customers ?? 0, rows: rows.map(({ channel, pages, visits, won }) => [channel, pages, visits, won]) };
  });
}

export interface Chance { /** The step from 1 to 5. Null for a visitor without an account, who only has a word. */ score: number | null; name: string; /** What it goes by, in whole sentences. */ signs: string[]; /** What it could bring in a year, or null when nobody knows. */ couldBring: number | null }
/** What came of visits like this one, when that is clearly more than of all visits. Null when it is not, or when too little is known. */
export function chanceOf(learned: VisitsLearned | undefined | null, { channel, pages }: { channel: string; pages: number }, year: number | null): Chance | null {
  if (!learned || learned.visits < NEEDS.visits || learned.customers < NEEDS.customers) return null;
  const usual = learned.won / learned.visits, like = (from: string | null, least: number) => learned.rows.filter(([own, seen]) => (from === null || own === from) && seen >= least).reduce((sum, [, , visits, won]) => ({ visits: sum.visits + visits, won: sum.won + won }), { visits: 0, won: 0 });
  // The nearest group that is large enough decides, and no other one is asked after it.
  for (const least of PAGES.filter(from => from <= Math.max(1, pages)).reverse()) for (const from of [channel, null]) {
    if (from === null && least === 1) break;
    const { visits, won } = like(from, least); if (visits < LEAST.visits || won < LEAST.won) continue;
    // Three times what chance would do to a share of so many visits.
    const share = won / visits; if ((share - usual) / Math.sqrt((usual * (1 - usual)) / visits) < 3) return null;
    const each = (part: number) => { const of = part * 1_000; return of >= 1 || !of ? String(Math.round(of)) : "fewer than 1"; };
    return { score: null, name: share >= 4 * usual ? "Much likelier than usual" : "Likelier than usual", signs: [`Of 1,000 visits${from === null ? "" : ` with the channel ${from}`}${least > 1 ? `${from === null ? " with" : " and"} ${least} pages or more` : ""}, ${each(share)} led to a customer within ${WITHIN} days. Of all visits ${each(usual)}.`], couldBring: year === null ? null : about(share * year) || null };
  }
  return null;
}

/** For people in a list, by the id of their visit. Only for whoever may see accounts and money, and only where the site is rated at all. */
export async function chancesOf(site: Site, viewer: Pick<Viewer, "accounts" | "money">, people: { id: string; channel: string; pages: number; account: { id: string } | null }[]): Promise<Map<string, Chance>> {
  if (!viewer.accounts || !viewer.money || !people.length || !scoreOn(site)) return new Map();
  const [rating, learned, year] = await Promise.all([kept(site.id, "rating", 30, () => ratingOf(site)), kept(site.id, "visits learned", 300, () => visitsLearned(site)), yearOf(site)]);
  const accounts = await likelyFor(site, rating, people.flatMap(({ account }) => account?.id ?? [])), found = new Map<string, Chance>();
  for (const { id, account, channel, pages } of people) {
    const likely = account && accounts.get(account.id), chance = account ? likely && { score: likely.score, name: likely.name, signs: likely.signs.map(sign => sign.text), couldBring: likely.couldBring } : chanceOf(learned, { channel, pages }, year);
    if (chance) found.set(id, chance);
  }
  return found;
}
