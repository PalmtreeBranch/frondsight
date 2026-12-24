"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { decline, join } from "@/lib/accounts/invitations.ts";
import { TOO_MANY } from "@/lib/accounts/links.ts";
import { askForPassword, newPassword } from "@/lib/accounts/password.ts";
import { wayIn, type Signed } from "@/lib/accounts/people.ts";
import { askForSignIn, joinGoogle, signInWithDigits, signInWithLink, tellOfGoogle } from "@/lib/accounts/signin.ts";
import { askToSignUp, signUp } from "@/lib/accounts/signup.ts";
import { one, tx } from "@/lib/core/db.ts";
import { hashPassword, randomToken, safeEqual, verifyPassword } from "@/lib/core/secret.ts";
import { NO_WEBSITE, websiteOf } from "@/lib/core/website.ts";
import { onlyHosted, onlySelfHosted } from "@/lib/auth/access.ts";
import { enter, keep, kept, knows, type Ask } from "@/lib/auth/browser.ts";
import { endSession, needsSetup } from "@/lib/auth/session.ts";
import { allowSetup, allowSignIn } from "@/lib/auth/throttle.ts";
import { run, type Result } from "./run.ts";
import { checkEmail, checkPassword, ownPath } from "@/lib/auth/rules.ts";
import { homeWorkspace } from "@/lib/workspace/workspaces.ts";
import { forgetDevice } from "@/lib/push/devices.ts";

/** Something to compare a password with where there is none. Nobody knows what it is, because everybody can read this file. */
const DECOY = hashPassword(randomToken());
/** Whoever has this address and this password. */
async function withPassword(email: string, password: string, wrong: string): Promise<Signed> {
  if (!(await allowSignIn(email, await knows(email)))) throw new Error(TOO_MANY);
  if (password.length > 200) throw new Error(wrong);
  const member = await one<Signed & { password_hash: string | null }>("select id, email, password_hash, session_epoch from frondsight.members where email = $1", [email]);
  // An unknown address takes as long as a wrong password, so the answer does not tell which addresses exist.
  const right = await verifyPassword(password, member?.password_hash ?? (await DECOY));
  if (!member?.password_hash || !right) throw new Error(wrong);
  return member;
}
/** Sends a link and digits to an address, and has this browser remember that they were asked for here. */
async function askByMail(email: string, more: Pick<Ask, "next" | "site" | "google" | "unproven"> = {}): Promise<void> {
  const { unproven, ...asking } = more, browser = askForSignIn({ email, known: await knows(email), headers: await headers(), before: (await kept("ask"))?.browser, ...asking }, after);
  await keep("ask", { browser, email, at: Date.now(), ...more });
}

/** The form has two buttons: one signs in with the password, and the other one (`way` is "link") sends a mail to sign in with. */
export async function signIn(_: Result | null, form: FormData): Promise<Result> {
  const next = ownPath(form.get("next")), mail = form.get("way") === "link";
  const result = await run(async () => {
    if (mail) return askByMail(checkEmail(form.get("email")), { next });
    // Without the signs that nobody sees. The database leaves a zero byte out, so each number of them would be one more address for the limit, and the same account.
    const email = String(form.get("email") ?? "").replace(/\p{C}/gu, "").trim().toLowerCase().slice(0, 200);
    await enter(await withPassword(email, String(form.get("password") ?? ""), "The email or password is wrong."), "password");
  });
  if (result.ok) redirect(mail ? "/login/code" : next ?? "/");
  return result;
}
/** Another mail to the same address. */
export const askAgain = async () => run(async () => {
  const ask = await kept("ask");
  if (!ask) throw new Error("This took too long. Begin once more.");
  const { email, next, site, google, unproven } = ask;
  await askByMail(email, { next, site, google, unproven });
});
export async function signInWithCode(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => {
    const ask = await kept("ask");
    if (ask && !(await allowSignIn(ask.email, await knows(ask.email)))) throw new Error(TOO_MANY);
    const { member, next, joined } = await signInWithDigits({ digits: form.get("digits"), browser: ask?.browser });
    if (joined) tellOfGoogle(member.email, member.email, after);
    await enter(member, ask?.google ? "google" : "link"); to = next ?? "/";
  });
  if (result.ok) redirect(to);
  return result;
}
/** Opening the link does nothing yet, because mail programs do that too. This is the button behind it. */
export async function signInByLink(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => {
    const { member, next, joined } = await signInWithLink({ token: form.get("token"), browser: (await kept("ask"))?.browser, headers: await headers() });
    if (joined) tellOfGoogle(member.email, member.email, after);
    await enter(member, joined ? "google" : "link"); to = next ?? "/";
  });
  if (result.ok) redirect(to);
  return result;
}
/** The address that Google vouches for has an account already, so whoever comes proves once that it is theirs too. */
export async function signInAndJoin(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => {
    const back = await kept("back");
    if (!back) throw new Error("This took too long. Begin with Google once more.");
    if (form.get("way") === "link") { await askByMail(back.email, { next: back.next, google: back.subject }); to = "/login/code"; return; }
    const member = await withPassword(back.email, String(form.get("password") ?? ""), "That is not the password of this account.");
    if (await tx(db => joinGoogle(db, member.id, back.subject))) tellOfGoogle(member.email, back.email, after);
    await enter(member, "google"); to = ownPath(back.next) ?? "/";
  });
  if (result.ok) redirect(to);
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
    await enter({ ...member, email }, "password");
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
export const askForSignup = async (_: Asked | null, form: FormData): Promise<Asked> => run(async () => {
  onlyHosted(); const site = websiteOf(form.get("site"));
  if (!site && String(form.get("site") ?? "").trim()) throw new Error(NO_WEBSITE);
  return { email: askToSignUp({ email: form.get("email"), trap: form.get("topic"), site, headers: await headers() }, after) };
});
export const askForReset = async (_: Asked | null, form: FormData): Promise<Asked> => run(async () => { onlyHosted(); return { email: askForPassword({ email: form.get("email"), headers: await headers() }, after) }; });
export async function welcome(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => {
    onlyHosted();
    const made = await signUp({ token: form.get("token"), password: form.get("password"), browser: (await kept("ask"))?.browser, invitation: form.get("invitation"), company: form.get("company"), country: form.get("country"), accepts: form.get("accepts") === "on", headers: await headers() });
    await enter(made.member, made.google ? "google" : "password"); to = await wayIn(made.member.id, made.workspace, made.opens, made.site);
  });
  if (result.ok) redirect(to);
  return result;
}
export async function reset(_: Result | null, form: FormData): Promise<Result> {
  const result = await run(async () => { onlyHosted(); await enter(await newPassword({ token: form.get("token"), password: form.get("password"), alone: form.get("alone") === "on", headers: await headers() }), "password"); });
  if (result.ok) redirect("/");
  return result;
}
export async function joinWorkspace(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => { onlyHosted(); const joined = await join({ token: form.get("token"), password: form.get("password"), headers: await headers() }); await enter(joined.member, "password"); to = await wayIn(joined.member.id, joined.workspace, joined.opens); });
  if (result.ok) redirect(to);
  return result;
}
/** With the link of the invitation, or from the list on the page of a link for signing up. */
export const declineWithLink = async (which: { token: string } | { id: string; signup: string }) => run(async () => { onlyHosted(); await decline(undefined, which); });
