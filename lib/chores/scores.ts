import { noteRisen, tellRisen } from "../alerts/likely.ts";
import { siteById } from "../core/sites.ts";
import { learnVisits } from "../insights/chances.ts";
import { forgetScores, learnFrom, scoreOn, scoreSome } from "../insights/score.ts";
import { SCORES, type ScoreState } from "../insights/shown.ts";
import { isoDate, localDate } from "../query/range.ts";
import { standing } from "../workspace/standing.ts";
import type { Chore } from "./types.ts";

/** By the clock of the site. Yesterday is over by then, and few people wait for a report. */
const NIGHT = 2;

/** Learns once a night from the accounts of a site who is likely to pay, and rates those that have not paid. */
export const scores: Chore<ScoreState & Record<string, unknown>> = {
  id: SCORES, everyMinutes: 60,
  sites: "select id from frondsight.sites where closed_at is null and coalesce(score, own_accounts)",
  async run(site, { state, now, signal }) {
    if (!site || !(await standing(site.workspace_id)).reports) return { state };
    const day = isoDate(now, site.timezone), next: ScoreState = { day: state.day, learned: state.learned, ...(state.visits ? { visits: state.visits } : {}), after: state.after ?? null, ...(state.first ? { first: true } : {}) };
    // The first time it does not wait for the night: somebody has just switched it on.
    if (state.day !== day && (!state.learned || localDate(now, site.timezone).hour >= NIGHT)) {
      const learned = await learnFrom(site, { now, forMs: 11_000, signal, knew: state.learned?.kind === "known" });
      // Null means that there was not enough time to read them all. What was learned before still holds.
      Object.assign(next, { day, learned: learned ?? state.learned, after: "" });
      if (next.learned?.kind !== "known") { await forgetScores(site.id); next.after = null; } else if (state.learned?.kind !== "known") next.first = true;
      // A site with very many visits may take too long. What was learned from them before still holds.
      next.visits = await learnVisits(site, day, now).catch(() => state.visits);
    }
    const weights = next.learned;
    if (weights?.kind === "known") {
      for (const until = performance.now() + 5_000; next.after !== null && !signal.aborted && performance.now() < until;) {
        const some = await scoreSome(site, weights, { after: next.after, now });
        // Where nobody had a step before, everybody at the highest one came up tonight, and that is no news.
        if (!next.first) await noteRisen(site.id, some.risen.map(({ id }) => id));
        next.after = some.after;
        if (next.after === null) { if (!next.first) await tellRisen(site, weights); delete next.first; }
      }
    }
    // Somebody may have switched it off in the meantime. Then nobody keeps a figure.
    const still = await siteById(site.id, true);
    if (!still || !scoreOn(still)) { await forgetScores(site.id); return { state: {} }; }
    return { state: { ...next }, ...(next.after !== null ? { again: 0 } : {}) };
  },
};
