/**
 * A key is pasted for a provider of which payments are here already. When its account knows one of the last, it is the same one,
 * and everything goes on. When it knows none, somebody has moved, or has pasted the wrong key. Nobody can tell which, so a
 * person says what becomes of the payments of the account before.
 */
import { one, sql } from "../core/db.ts";
import type { Provider } from "./names.ts";

/** What becomes of them: they stay beside those of the new account, or they are taken out. */
export type Old = "keep" | "drop";
export const oldIn = (value: unknown): Old | undefined => (value === "keep" || value === "drop" ? value : undefined);
/** What is asked back in place of connecting. Nothing has changed then. */
export interface Others { /** So many payments of another account are here. */ others: number; /** They cannot stay beside those of the new one. */ mixes: boolean; /** Whoever is asked may not delete them. */ keeps?: boolean }

/** The last payments, newest first. Three of them, because a shop can have deleted one by now. The name of the provider stands in our code, so that the index for payments fits. */
export const lastPaid = (siteId: string, provider: Provider) => sql<{ key: string; at: Date }>(`select e.dedupe_key as key, e.ts as at from frondsight.events e where e.site_id = $1 and e.source = '${provider}' and e.revenue > 0 and e.dedupe_key is not null order by e.ts desc, e.id desc limit 3`, [siteId]);
export const paidSoFar = async (siteId: string, provider: Provider) => (await one<{ n: number }>(`select count(*)::int as n from frondsight.events e where e.site_id = $1 and e.source = '${provider}' and e.revenue > 0`, [siteId]))!.n;
/** Whether an account knows one of these. */
export async function knowsOne<T>(paid: T[], knows: (paid: T) => Promise<boolean>): Promise<boolean> { for (const one of paid) if (await knows(one)) return true; return false; }
