import { sql } from "../core/db.ts";

/** Things worth telling the person who sets this up: a visit from a domain that is not listed, or a sign of life from Stripe. */
export type SignalKind = "host" | "stripe_live" | "stripe_test" | "stripe_thin";
export interface Signal { kind: SignalKind; detail: string; last_at: Date }

const EVERY = 10_000, DETAILS = 20;
const written = new Map<string, number>();

/** Never waited for, and at most one write per ten seconds for the same thing, so a flood of refused visits costs next to nothing. */
export function signal(siteId: string, kind: SignalKind, detail = "", now = Date.now()): Promise<unknown> {
  const text = detail.slice(0, 200), key = `${siteId}\n${kind}\n${text}`;
  if (now - (written.get(key) ?? 0) < EVERY) return Promise.resolve();
  if (written.size > 2_000) written.clear();
  written.set(key, now);
  return sql(
    `insert into frondsight.signals (site_id, kind, detail) select $1, $2, $3 where (select count(*) from frondsight.signals where site_id = $1 and kind = $2 and detail <> $3) < ${DETAILS}
     on conflict (site_id, kind, detail) do update set last_at = now()`, [siteId, kind, text]).catch(error => console.error("[frondsight] signal not written:", error.message));
}

export const signals = (siteId: string, kind: SignalKind) => sql<Signal>("select kind, detail, last_at from frondsight.signals where site_id = $1 and kind = $2 and last_at > now() - interval '7 days' order by last_at desc limit 5", [siteId, kind]);
export const dropOldSignals = () => sql("delete from frondsight.signals where last_at < now() - interval '30 days'");
