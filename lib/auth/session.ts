import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_DAYS } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { hmac, safeEqual } from "../core/secret.ts";
import { signInPath } from "./rules.ts";

export interface Member { id: string; email: string; role: "admin" | "viewer"; session_epoch: number }

const COOKIE = "frondsight_session";

export async function startSession(member: Pick<Member, "id" | "session_epoch">) {
  const body = Buffer.from(JSON.stringify({ m: member.id, e: member.session_epoch, x: Date.now() + SESSION_DAYS * 86_400_000 })).toString("base64url");
  const secure = (await headers()).get("x-forwarded-proto")?.split(",")[0].trim() === "https" || publicUrl().startsWith("https://");
  (await cookies()).set(COOKIE, `${body}.${hmac(body, "session")}`, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: SESSION_DAYS * 86_400 });
}

export const endSession = async () => { (await cookies()).delete(COOKIE); };

export async function currentMember(): Promise<Member | undefined> {
  const value = (await cookies()).get(COOKIE)?.value;
  if (!value) return undefined;
  const [body, signature] = value.split(".");
  if (!body || !signature || !safeEqual(signature, hmac(body, "session"))) return undefined;
  let payload: { m: string; e: number; x: number };
  try { payload = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return undefined; }
  if (!(payload.x > Date.now())) return undefined;
  // With several workspaces there is no such thing as the role of a member, so nobody counts as an admin here.
  const member = await one<Member>("select m.id, m.email, m.session_epoch, coalesce((select p.role from frondsight.workspace_members p where p.member_id = m.id and not $2::boolean limit 1), 'viewer') as role from frondsight.members m where m.id = $1", [payload.m, hosted()]);
  // Changing a password raises the epoch, which signs every other device out.
  return member && member.session_epoch === payload.e ? member : undefined;
}

export async function hasMembers(): Promise<boolean> {
  return !!(await one("select 1 from frondsight.members limit 1"));
}

export async function requireMember(role?: "admin"): Promise<Member> {
  const member = await currentMember();
  if (!member) redirect(hosted() || (await hasMembers()) ? signInPath((await headers()).get("x-path")) : "/setup");
  if (role === "admin" && member.role !== "admin") throw new Error("Only an admin can do this.");
  return member;
}
