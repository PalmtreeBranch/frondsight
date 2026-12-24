import { removeSome } from "../ingest/remove.ts";
import type { Chore } from "./types.ts";

/** Takes out the visits or the event that somebody no longer wants to have counted, a few thousand at a time. */
export const remove: Chore = {
  id: "remove", everyMinutes: 5, sites: "select id from frondsight.sites where closed_at is null and removing is not null and not (removing ? 'over')",
  run: async (site, { signal }) => ((await removeSome(site!.id, signal)) ? { again: 0 } : undefined),
};
