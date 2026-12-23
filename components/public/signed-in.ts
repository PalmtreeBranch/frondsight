import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import { currentMember, requireMember, type Member } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";

/**
 * Who reads a public page, as far as somebody is signed in, asked once for each page. Without a session cookie no database is
 * asked. One that does not answer makes a stranger of the reader, because these pages have to stand whatever else is down.
 */
export const visitor = cache(async (): Promise<Member | undefined> => {
  try { return await currentMember(); } catch (error) { unstable_rethrow(error); return undefined; }
});
export const signedIn = async (): Promise<boolean> => !!(await visitor());
/** Who reads the documentation and what is new: everybody on a service. On an install of one's own whoever is signed in, and all others are led to the sign-in and back. */
export const reader = cache((): Promise<Member | undefined> => (hosted() ? visitor() : requireMember()));
