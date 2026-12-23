import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import { currentMember } from "@/lib/auth/session.ts";

/**
 * Whether the reader of a public page is signed in, asked once for each page. Without a session cookie no database is asked.
 * One that does not answer makes a stranger of the reader, because these pages have to stand whatever else is down.
 */
export const signedIn = cache(async (): Promise<boolean> => {
  try { return !!(await currentMember()); } catch (error) { unstable_rethrow(error); return false; }
});
