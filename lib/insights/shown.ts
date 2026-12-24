import { one, sql } from "../core/db.ts";
import { kept } from "../core/kept.ts";
import type { Site } from "../core/sites.ts";
import type { Learned, Weights } from "./learn.ts";
import { couldBring, firstYear, noScoreText, scoreOn, signsOf, stepName, triedText } from "./score.ts";

/** What the nightly work leaves behind for a site. */
export interface ScoreState { /** The day on which it last learned, by the clock of the site. */ day?: string; learned?: Learned; /** Up to which account the others were rated. Null when all are done. */ after?: string | null; /** Nobody had a step before this round. */ first?: true }
export const SCORES = "scores";

export interface Rating { /** Accounts have a figure. */ known: Weights | null; day: string | null; /** What stands there in place of a figure, or how good the figures are. */ text: string }
/** What a site knows about who is likely to pay. Null when that is switched off. */
export async function ratingOf(site: Site): Promise<Rating | null> {
  if (!scoreOn(site)) return null;
  const state = (await one<{ state: ScoreState | null }>("select state from frondsight.chores where id = $1 and site_id = $2", [SCORES, site.id]))?.state, learned = state?.learned;
  if (!learned) return { known: null, day: null, text: "It is being worked out for the first time. Look again in a few minutes." };
  return learned.kind === "known" ? { known: learned, day: state.day ?? learned.day, text: triedText(learned, site) } : { known: null, day: state.day ?? learned.day, text: noScoreText(learned, site) };
}

export interface Likely { score: number; name: string; signs: { text: string; up: boolean }[]; /** What it could bring in its first year, or null when too few customers are that old. */ couldBring: number | null }
/** How likely one account is to pay, with what speaks for it and against it. */
export async function likelyOf(site: Site, rating: Rating | null, account: { score: number | null; score_why: string[] | null }): Promise<Likely | null> {
  if (!rating?.known || account.score === null) return null;
  const year = await kept(site.id, "first year", 3_600, () => firstYear(site));
  return { score: account.score, name: stepName(account.score), signs: signsOf(rating.known, account.score_why), couldBring: couldBring(rating.known, account.score, year) };
}
/** For when it is switched off: nothing that was worked out stays. */
export const forgetLearned = (siteId: string) => sql("delete from frondsight.chores where id = $1 and site_id = $2", [SCORES, siteId]);
