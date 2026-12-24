import { one } from "../core/db.ts";
import { LARGE, makeAhead } from "../history/totals.ts";
import type { Chore } from "./types.ts";

/** How long one turn goes on. A year of days takes several, and others come in between. */
const TURN = 15_000;

/** Adds up the finished days of a large site while its visits are still there, so that a long period need not count every visit again. */
export const history: Chore = {
  id: "history", everyMinutes: 6 * 60, sites: "select id from frondsight.sites where closed_at is null",
  async run(site, { now, signal }) {
    // Counting ends where it is clear, so a site with many millions costs no more than one that is just large.
    const { n } = (await one<{ n: number }>("select count(*)::int as n from (select 1 from frondsight.events where site_id = $1 and ts > $2::timestamptz - interval '30 days' limit $3) e", [site!.id, now, LARGE]))!;
    if (n < LARGE) return;
    for (const until = performance.now() + TURN; await makeAhead(site!.id, now);) if (signal.aborted || performance.now() > until) return { again: 0 };
  },
};
