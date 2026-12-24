import { unstable_rethrow } from "next/navigation";
import { isUuid } from "@/lib/core/db.ts";
import { isLost } from "@/lib/ingest/lines.ts";
import { whereToTurn } from "@/lib/operator.ts";

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/** Text out of a form, or out of whatever else was posted to an action. */
export const word = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
/** The id of a row, in the one spelling that ids are compared in. Anything else is as unknown as the id of something that is gone. */
export const idOf = (value: unknown) => (isUuid(value) ? value.toLowerCase() : null);

/** Turns a thrown message into one the form can show. A database error or a slip in the code stays in the server log, because it can name internals. */
export async function run<T extends object>(work: () => Promise<T | void>): Promise<Result<T>> {
  try { return { ok: true, ...((await work()) ?? {}) } as Result<T>; }
  catch (error) {
    unstable_rethrow(error);
    if (error instanceof Error && !(error instanceof TypeError) && !("severity" in error) && !("code" in error) && !isLost(error)) return { ok: false, error: error.message };
    console.error("[frondsight] action failed:", error);
    return { ok: false, error: `That did not work. ${whereToTurn()}` };
  }
}
