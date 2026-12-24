import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_DAYS } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { signInPath } from "./rules.ts";
import { cookieOf, readTicket, SESSION, ticket } from "./ticket.ts";

/** Somebody who can sign in. What they may do depends on the workspace, see rights.ts. */
export interface Member { id: string; email: string; session_epoch: number; /** Whether they have one. */ password: boolean; /** The site that they had open last. */ last?: string | null }

export async function startSession(member: Pick<Member, "id" | "session_epoch">) {
  (await cookies()).set(SESSION, ticket(member), cookieOf(await headers(), publicUrl(), SESSION_DAYS * 86_400));
}

/** The sign-in of this browser as it stands in its cookie, for what has to come back to the same browser. */
export const sessionText = async () => (await cookies()).get(SESSION)?.value ?? "";
export const endSession = async () => { (await cookies()).delete(SESSION); };

export async function currentMember(): Promise<Member | undefined> {
  const found = readTicket((await cookies()).get(SESSION)?.value);
  if (!found) return undefined;
  const member = await one<Member>("select id, email, session_epoch, password_hash is not null as password, prefs->>'last' as last from frondsight.members where id = $1", [found.m]);
  // Changing a password raises the epoch, which signs every other device out.
  return member && member.session_epoch === found.e ? member : undefined;
}

/** A new install of one's own, where whoever opens it first becomes the admin. A service has no such moment. */
export async function needsSetup(): Promise<boolean> {
  return !hosted() && !(await one("select 1 from frondsight.members limit 1"));
}

export async function requireMember(): Promise<Member> {
  return (await currentMember()) ?? redirect((await needsSetup()) ? "/setup" : signInPath((await headers()).get("x-path")));
}
