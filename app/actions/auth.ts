"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { decline, join } from "@/lib/accounts/invitations.ts";
import { askForPassword, newPassword } from "@/lib/accounts/password.ts";
import { wayIn } from "@/lib/accounts/people.ts";
import { askToSignUp, signUp } from "@/lib/accounts/signup.ts";
import { one, tx } from "@/lib/core/db.ts";
import { hashPassword, randomToken, safeEqual, verifyPassword } from "@/lib/core/secret.ts";
import { onlyHosted, onlySelfHosted } from "@/lib/auth/access.ts";
import { endSession, needsSetup, startSession } from "@/lib/auth/session.ts";
import { allowSetup, allowSignIn } from "@/lib/auth/throttle.ts";
import { run, type Result } from "./run.ts";
import { checkEmail, checkPassword, ownPath } from "@/lib/auth/rules.ts";
import { homeWorkspace } from "@/lib/workspace/workspaces.ts";
import { forgetDevice } from "@/lib/push/devices.ts";

/** Something to compare a password with where there is none. Nobody knows what it is, because everybody can read this file. */
const DECOY = hashPassword(randomToken());

export async function signIn(_: Result | null, form: FormData): Promise<Result> {
  const result = await run(async () => {
    // Without the signs that nobody sees. The database leaves a zero byte out, so each number of them would be one more address for the limit, and the same account.
    const email = String(form.get("email") ?? "").replace(/\p{C}/gu, "").trim().toLowerCase().slice(0, 200), password = String(form.get("password") ?? "");
    if (!(await allowSignIn(email))) throw new Error("Too many tries. Wait a minute and try again.");
    if (password.length > 200) throw new Error("The email or password is wrong.");
    const member = await one("select id, password_hash, session_epoch from frondsight.members where email = $1", [email]);
    // An unknown address takes as long as a wrong password, so the answer does not tell which addresses exist.
    const right = await verifyPassword(password, member?.password_hash ?? (await DECOY));
    if (!member?.password_hash || !right) throw new Error("The email or password is wrong.");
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
      const home = await homeWorkspace(db);
      await db.query("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin')", [home, member.id]);
      await db.query("update frondsight.workspaces set owner_id = $2 where id = $1", [home, member.id]);
      return member;
    });
    await startSession(member);
  });
  if (result.ok) redirect("/");
  return result;
}

/** `endpoint` is what `letGo()` gave back: this browser gets no more messages. It is no action of its own, because Next sends one after the other. */
export async function signOut(endpoint?: unknown) { await forgetDevice(endpoint).catch(() => {}); await endSession(); redirect((await needsSetup()) ? "/setup" : "/login"); }

/* Signing up and getting back in, on a service */

/** Signs out and comes back to the page of a link, for somebody who is signed in with another account than the link is for. */
export async function signOutTo(next: string, endpoint?: unknown): Promise<Result> {
  const result = await run(async () => { onlyHosted(); await forgetDevice(endpoint).catch(() => {}); await endSession(); });
  if (result.ok) redirect(ownPath(next) ?? "/login");
  return result;
}

type Asked = Result<{ email: string }>;
export const askForSignup = async (_: Asked | null, form: FormData): Promise<Asked> => run(async () => { onlyHosted(); return { email: askToSignUp({ email: form.get("email"), trap: form.get("topic"), headers: await headers() }, after) }; });
export const askForReset = async (_: Asked | null, form: FormData): Promise<Asked> => run(async () => { onlyHosted(); return { email: askForPassword({ email: form.get("email"), headers: await headers() }, after) }; });
export async function welcome(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => {
    onlyHosted();
    const made = await signUp({ token: form.get("token"), password: form.get("password"), invitation: form.get("invitation"), company: form.get("company"), country: form.get("country"), accepts: form.get("accepts") === "on", headers: await headers() });
    await startSession(made.member); to = await wayIn(made.member.id, made.workspace, made.opens);
  });
  if (result.ok) redirect(to);
  return result;
}
export async function reset(_: Result | null, form: FormData): Promise<Result> {
  const result = await run(async () => { onlyHosted(); await startSession(await newPassword({ token: form.get("token"), password: form.get("password"), headers: await headers() })); });
  if (result.ok) redirect("/");
  return result;
}
export async function joinWorkspace(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => { onlyHosted(); const joined = await join({ token: form.get("token"), password: form.get("password"), headers: await headers() }); await startSession(joined.member); to = await wayIn(joined.member.id, joined.workspace, joined.opens); });
  if (result.ok) redirect(to);
  return result;
}
/** With the link of the invitation, or from the list on the page of a link for signing up. */
export const declineWithLink = async (which: { token: string } | { id: string; signup: string }) => run(async () => { onlyHosted(); await decline(undefined, which); });
