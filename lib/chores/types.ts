import type { Site } from "../core/sites.ts";

/**
 * Small work in the background, for one site at a time or for the whole install: reading a feed, rates of a bank, looking whether
 * a name still leads here. One at a time for a workspace, at most twenty seconds, and whoever waited longest comes first.
 *
 * When it throws, it is tried again after twice as long each time, a day at most, and the text of the error stands in the table
 * for whoever opens the page that shows it. So an error that a customer can do something about says what.
 */
export interface Chore<State extends object = Record<string, unknown>> {
  id: string;
  everyMinutes: number;
  /** It calls somebody. Then it runs beside the others, so that whoever answers slowly holds up nobody's own work, and it holds no connection to the database while it waits. */
  outside?: true;
  /** The ids of the sites that have something to do for it, as a question to the database. Null for once for the whole install. */
  sites: string | null;
  /**
   * `state` is what the last run left behind, and what this one gives back takes its place. `again: 0` means as soon as others had
   * their turn, for work that is done in pieces. `signal` ends when the time is up.
   */
  run(site: Site | null, at: { state: Partial<State>; now: Date; signal: AbortSignal }): Promise<{ state?: State; again?: number } | void>;
}
