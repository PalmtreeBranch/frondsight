import type { Queryable } from "../core/db.ts";

/** Counts an amount in another currency by the rate of its first day. */
export type Exchange = (site: { currency: string; convert?: boolean }, currency: string, day: string, db: Queryable) => Promise<{ of(amount: number, kind: "cost"): { amount: number; was: number | null; wasCurrency: string | null } }>;
/** The one place to change once lib/money/counted.ts is there: `export { exchange } from "../money/counted.ts"`. Until then, costs in another currency than that of the site are refused with a sentence. */
export const exchange: Exchange | undefined = undefined;
