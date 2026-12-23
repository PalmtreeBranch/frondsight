import type { Queryable } from "../core/db.ts";
import { exchange as byBank } from "../money/counted.ts";

/** Counts an amount in another currency by the rate of its first day. */
export type Exchange = (site: { currency: string; convert?: boolean }, currency: string, day: string, db: Queryable) => Promise<{ of(amount: number, kind: "cost"): { amount: number; was: number | null; wasCurrency: string | null } }>;
/** By the rates of the European Central Bank. */
export const exchange: Exchange = byBank;
