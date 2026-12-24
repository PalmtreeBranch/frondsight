"use server";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import * as mine from "@/lib/accounts/account.ts";
import { askForAddress, confirmAddress } from "@/lib/accounts/address.ts";
import { accept, decline } from "@/lib/accounts/invitations.ts";
import { wayIn } from "@/lib/accounts/people.ts";
import { newWorkspace } from "@/lib/accounts/signup.ts";
import { mustReach, takeAway, waysOf, whyStay, type Taken } from "@/lib/accounts/ways.ts";
import { onlyHosted } from "@/lib/auth/access.ts";
import { drop, keep } from "@/lib/auth/browser.ts";
import { googleReady, toGoogle } from "@/lib/auth/google.ts";
import { endEverything, setPassword } from "@/lib/auth/password.ts";
import * as prefs from "@/lib/auth/prefs.ts";
import { askForProof, prove } from "@/lib/auth/proof.ts";
import { checkPassword } from "@/lib/auth/rules.ts";
import { endSession, requireMember, startSession } from "@/lib/auth/session.ts";
import { tx } from "@/lib/core/db.ts";
import { run, type Result } from "./run.ts";

/** One's own account, whichever workspaces somebody is in. */

/** Sends six digits to somebody without a password, for the one step that a page is about to take. */
export const askForCode = async (step: string) => run(async () => { const me = await requireMember(); return { email: await askForProof(me.id, step) }; });

/** Another password, or the first one. */
export const changePassword = async (form: FormData) => run(async () => {
  const me = await requireMember(), next = checkPassword(form.get("next"));
  await prove(me.id, "password", form.get("current"));
  await startSession((await setPassword(me.id, next))!); refresh();
});
const take = (what: Taken) => async (form: FormData) => run(async () => {
  const me = await requireMember(), ways = await waysOf(me.id), why = whyStay(ways, what);
  if (why) throw new Error(why);
  await prove(me.id, what, form.get("current"), mustReach(ways, what));
  await startSession(await takeAway(me.id, what)); refresh();
});
export const dropPassword = take("password");
export const dropGoogle = take("google");
/** Leads on to Google. Whoever comes back from there with an account has it joined to theirs. */
export const startGoogle = async (form: FormData) => run(async () => {
  const me = await requireMember();
  if (!googleReady()) throw new Error("This install does not offer that.");
  await prove(me.id, "google", form.get("current"));
  const { address, away } = toGoogle({ join: me.id });
  await keep("away", away);
  return { to: address };
});
export async function signOutEverywhere(): Promise<Result> {
  const result = await run(async () => { const me = await requireMember(); await tx(db => endEverything(me.id, db)); await endSession(); });
  if (result.ok) redirect("/login");
  return result;
}

/** The order that somebody gives their sites is theirs alone. */
export const orderSites = async (ids: string[]) => run(async () => { const me = await requireMember(); await prefs.orderSites(me.id, ids); refresh(); });

/* On a service */

export const changeAddress = async (form: FormData) => run(async () => { onlyHosted(); const me = await requireMember(); return { email: await askForAddress(me.id, { email: form.get("email"), proof: form.get("current") }, after) }; });
export const confirmNewAddress = async (token: string) => run(async () => { onlyHosted(); const me = await requireMember(); return confirmAddress(me.id, { token, headers: await headers() }, after); });
/** No refresh(): the page leads on to `to`, and would show an invitation that is gone until then. */
export const acceptInvitation = async (which: { token: string } | { id: string }) => run(async () => { onlyHosted(); const me = await requireMember(), { workspace, opens } = await accept(me.id, which); return { to: await wayIn(me.id, workspace, opens) }; });
export const declineInvitation = async (which: { token: string } | { id: string }) => run(async () => { onlyHosted(); const me = await requireMember(); await decline(me.id, which); refresh(); });
export async function makeWorkspace(_: Result | null, form: FormData): Promise<Result> {
  let to = "/";
  const result = await run(async () => {
    onlyHosted();
    const me = await requireMember(), made = await newWorkspace(me.id, { company: form.get("company"), country: form.get("country"), accepts: form.get("accepts") === "on", headers: await headers() });
    to = await wayIn(me.id, made.workspace);
  });
  if (result.ok) redirect(to);
  return result;
}
export async function deleteAccount(_: Result | null, form: FormData): Promise<Result> {
  const result = await run(async () => { onlyHosted(); const me = await requireMember(); await mine.deleteAccount(me.id, form.get("current"), after); await endSession(); await drop("known"); });
  if (result.ok) redirect("/");
  return result;
}
