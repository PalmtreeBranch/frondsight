import { unstable_rethrow } from "next/navigation";

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/** Turns a thrown message into one the form can show. A database error stays in the server log, because it can name internals. */
export async function run<T extends object>(work: () => Promise<T | void>): Promise<Result<T>> {
  try { return { ok: true, ...((await work()) ?? {}) } as Result<T>; }
  catch (error) {
    unstable_rethrow(error);
    if (error instanceof Error && !("severity" in error) && !("code" in error)) return { ok: false, error: error.message };
    console.error("[frondsight] action failed:", error);
    return { ok: false, error: "That did not work. The server log has the details." };
  }
}
