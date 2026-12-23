"use server";
import { redirect } from "next/navigation";
import { one, tx } from "@/lib/core/db.ts";
import { hashPassword, safeEqual, verifyPassword } from "@/lib/core/secret.ts";
import { onlySelfHosted } from "@/lib/auth/access.ts";
import { endSession, needsSetup, startSession } from "@/lib/auth/session.ts";
import { allowSetup, allowSignIn } from "@/lib/auth/throttle.ts";
import { run, type Result } from "./run.ts";
import { checkEmail, checkPassword, ownPath } from "@/lib/auth/rules.ts";
import { homeWorkspace } from "@/lib/workspace/workspaces.ts";

const DECOY = hashPassword("no account uses this password");

export async function signIn(_: Result | null, form: FormData): Promise<Result> {
  const result = await run(async () => {
    const email = String(form.get("email") ?? "").trim().toLowerCase().slice(0, 200), password = String(form.get("password") ?? "");
    if (!(await allowSignIn(email))) throw new Error("Too many tries. Wait a minute and try again.");
    if (password.length > 200) throw new Error("The email or password is wrong.");
    const member = await one("select id, password_hash, session_epoch from frondsight.members where email = $1", [email]);
    // An unknown address takes as long as a wrong password, so the answer does not tell which addresses exist.
    const right = await verifyPassword(password, member?.password_hash ?? (await DECOY));
    if (!member || !right) throw new Error("The email or password is wrong.");
    await startSession({ id: member.id, session_epoch: member.session_epoch });
  });
  if (result.ok) redirect(ownPath(form.get("next")) ?? "/");
  return result;
}

export async function setUp(_: Result | null, form: FormData): Promise<Result> {
  const result = await run(async () => {
    onlySelfHosted();
    const code = process.env.SETUP_CODE;
    if (!(await allowSetup())) throw new Error("Too many tries. Wait a minute and try again.");
    if (code && !safeEqual(String(form.get("code") ?? ""), code)) throw new Error("The setup code does not match SETUP_CODE on the server.");
    const email = checkEmail(form.get("email")), hash = await hashPassword(checkPassword(form.get("password")));
    const member = await tx(async db => {
      // The lock makes sure that two people opening a new install at once cannot both become its first admin.
      await db.query("select pg_advisory_xact_lock(7823, 1)");
      if ((await db.query("select 1 from frondsight.members limit 1")).rows.length) throw new Error("This install already has an admin. Sign in instead.");
      const [member] = (await db.query("insert into frondsight.members (email, password_hash) values ($1, $2) returning id, session_epoch", [email, hash])).rows;
      await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin')", [await homeWorkspace(db), member.id]);
      return member;
    });
    await startSession(member);
  });
  if (result.ok) redirect("/");
  return result;
}

export async function signOut() { await endSession(); redirect((await needsSetup()) ? "/setup" : "/login"); }
