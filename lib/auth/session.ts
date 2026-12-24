import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_DAYS } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { hmac, safeEqual } from "../core/secret.ts";
import { signInPath } from "./rules.ts";

/** Somebody who can sign in. What they may do depends on the workspace, see rights.ts. */
export interface Member { id: string; email: string; session_epoch: number; /** The site that they had open last. */ last?: string | null }

const COOKIE = "frondsight_session";

export async function startSession(member: Pick<Member, "id" | "session_epoch">) {
  const body = Buffer.from(JSON.stringify({ m: member.id, e: member.session_epoch, x: Date.now() + SESSION_DAYS * 86_400_000 })).toString("base64url");
  const secure = (await headers()).get("x-forwarded-proto")?.split(",")[0].trim() === "https" || publicUrl().startsWith("https://");
  (await cookies()).set(COOKIE, `${body}.${hmac(body, "session")}`, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: SESSION_DAYS * 86_400 });
}

/** The sign-in of this browser as it stands in its cookie, for what has to come back to the same browser. */
export const sessionText = async () => (await cookies()).get(COOKIE)?.value ?? "";
export const endSession = async () => { (await cookies()).delete(COOKIE); };

export async function currentMember(): Promise<Member | undefined> {
  const value = (await cookies()).get(COOKIE)?.value;
  if (!value) return undefined;
  const [body, signature] = value.split(".");
  if (!body || !signature || !safeEqual(signature, hmac(body, "session"))) return undefined;
  let payload: { m: string; e: number; x: number };
  try { payload = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return undefined; }
  if (!(payload.x > Date.now())) return undefined;
  const member = await one<Member>("select id, email, session_epoch, prefs->>'last' as last from frondsight.members where id = $1", [payload.m]);
  // Changing a password raises the epoch, which signs every other device out.
  return member && member.session_epoch === payload.e ? member : undefined;
}

/** A new install of one's own, where whoever opens it first becomes the admin. A service has no such moment. */
export async function needsSetup(): Promise<boolean> {
  return !hosted() && !(await one("select 1 from frondsight.members limit 1"));
}

export async function requireMember(): Promise<Member> {
  return (await currentMember()) ?? redirect((await needsSetup()) ? "/setup" : signInPath((await headers()).get("x-path")));
}
