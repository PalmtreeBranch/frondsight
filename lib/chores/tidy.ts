import { one, sql } from "../core/db.ts";
import type { Chore } from "./types.ts";

/** What is only kept for a while, whoever it belongs to. What a site keeps for as long as it wants goes in dropOldData. */
const AGED: [table: string, old: string][] = [
  ["crawl_ids", "at < now() - interval '2 days'"], ["outside_answers", "at < now() - interval '6 hours'"], ["changes", "at < now() - interval '90 days'"],
  ["sent", "at < now() - interval '90 days'"], ["oauth_devices", "expires_at < now()"], ["usage_sites", "day < (now() at time zone 'UTC')::date - 62"],
  ["checkouts", "at < now() - interval '3 days'"],
  // What an alert was told stands there for as long as the same event can come once more and still be news.
  ["alert_queue", "at < now() - interval '2 days'"],
];
/** In small steps, so nobody who writes into one of them waits for it. */
const STEP = 5_000;

export const tidy: Chore = {
  id: "tidy", sites: null, everyMinutes: 60,
  async run(_, { signal }) {
    for (const [table, old] of AGED) for (let gone = STEP; gone === STEP;) {
      if (signal.aborted) return { again: 1 };
      gone = (await one<{ n: number }>(`with gone as (delete from frondsight.${table} where ctid = any(array(select ctid from frondsight.${table} where ${old} limit ${STEP})) returning 1) select count(*)::int as n from gone`))!.n;
    }
    // The words of a message go long before the note that it was sent.
    await sql("update frondsight.sent set about = null where about is not null and at < now() - interval '30 days'");
  },
};
