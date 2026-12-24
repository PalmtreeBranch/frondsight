import { runSoon } from "../chores/soon.ts";
import { sql } from "../core/db.ts";
import { plural, type Site } from "../core/sites.ts";
import { titles } from "../event-names.ts";
import type { Weights } from "../insights/learn.ts";
import { scoreSql, signsOf } from "../insights/score.ts";
import { ratingOf } from "../insights/shown.ts";
import { ask, askOne } from "../query/ask.ts";
import type { Titles } from "../query/conditions.ts";
import type { LikelyNow } from "./kinds.ts";
import { handOver, type Rule } from "./rules.ts";
import { placesFor, waysOf } from "./where.ts";
import { sayLikely, type Found, type Head, type Said } from "./words.ts";

/**
 * Accounts that came up to the highest step of "Likely to pay", which `lib/chores/scores.ts` works out at night. Whoever stood
 * there when the alert was made, or when a site was rated for the first time, is no news. An account is told once.
 */
const TOP = 5;
type Signed = Found & { signs: string[] };
export const sayRisen = (site: Site, rule: Pick<Head, "id" | "name" | "kind">, found: Signed[], now = new Date()): Said => sayLikely(site, rule, found, row => row.signs, now);
/** Only what speaks for it. */
const speaksFor = (weights: Pick<Weights, "signs">, ids: string[] | null, called: Titles) => signsOf(weights, ids, called).filter(({ up }) => up).map(({ text }) => text);

/** Writes down who came up, for each alert about it. Costs nothing where there is none. */
export const noteRisen = async (siteId: string, ids: string[]): Promise<void> => {
  if (ids.length) await sql(`insert into frondsight.alert_firings (rule_id, site_id, account_id, dedupe, since)
    select r.id, r.site_id, t.id, 'once', now() from frondsight.alert_rules r, unnest($2::text[]) as t(id) where r.site_id = $1 and r.kind = 'likely' and r.enabled on conflict do nothing`, [siteId, ids]);
};
/** One message about all of one night, however many turns that took. */
export async function tellRisen(site: Site, weights: Pick<Weights, "signs">): Promise<void> {
  const rules = await sql<Rule>("select * from frondsight.alert_rules where site_id = $1 and kind = 'likely' and enabled order by created_at, id", [site.id]);
  if (!rules.length) return;
  const [ways, called] = await Promise.all([waysOf(site), titles(site.id)]);
  let told = 0;
  for (const rule of rules) told += await handOver(site, rule, rows => sayRisen(site, rule, rows.map(row => ({ ...row, signs: speaksFor(weights, row.score_why, called) }))), placesFor(ways, rule.to_whom));
  if (told) await runSoon("messages", null);
}

/** How many stand there now, or why nobody knows. */
export async function likelyNow(site: Site): Promise<LikelyNow> {
  const rating = await ratingOf(site), nouns = plural(site.account_noun);
  if (!rating) return { why: 'Nothing is sent, because "Who is likely to pay" is switched off in the settings.', off: true };
  if (!rating.known) return { why: `${rating.text} Nothing is sent about ${nouns} until then.` };
  return { now: (await askOne<{ n: number }>(site.id, `select count(*)::int as n from frondsight.accounts a where a.site_id = $1 and a.score = ${TOP} and ${scoreSql(site)} = ${TOP}`, [site.id]))!.n };
}
/** The one there that was active last, for a look at the message. */
export async function topOf(site: Site): Promise<Signed | undefined> {
  const rating = await ratingOf(site); if (!rating?.known) return undefined;
  const [row] = await ask<{ account_id: string; props: Record<string, unknown> | null; score_why: string[] | null; at: Date }>(site.id, `select a.id as account_id, a.props, a.score_why, now() as at from frondsight.accounts a where a.site_id = $1 and a.score = ${TOP} and ${scoreSql(site)} = ${TOP} order by a.last_seen_at desc nulls last, a.id limit 1`, [site.id]);
  return row && { account_id: row.account_id, props: row.props, since: row.at, signs: speaksFor(rating.known, row.score_why, await titles(site.id)) };
}
