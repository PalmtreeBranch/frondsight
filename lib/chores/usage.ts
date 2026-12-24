import { hosted } from "../core/env.ts";
import { countSite, type Counted } from "../usage/breakdown.ts";
import type { Chore } from "./types.ts";

/**
 * Which sites and which events filled the months of a plan. It counts each day once it is over, and once more when something
 * arrived late. Nobody has a plan on an install of one's own, so there is nothing to do there.
 */
export const usage: Chore<Counted & Record<string, unknown>> = {
  id: "usage", everyMinutes: 60,
  sites: `select s.id from frondsight.sites s where s.closed_at is null and exists (select 1 from frondsight.usage u where u.workspace_id = s.workspace_id and u.events > 0
    and u.day >= date_trunc('month', now() at time zone 'UTC')::date - interval '1 month')`,
  async run(site, { state, now, signal }) {
    if (!site || !hosted()) return;
    const { days, more } = await countSite(site, state, { now, signal, forMs: 5_000 });
    return { state: { days }, ...(more ? { again: 0 } : {}) };
  },
};
