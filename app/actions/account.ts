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
import { onlyHosted } from "@/lib/auth/access.ts";
import { confirmPassword, setPassword } from "@/lib/auth/password.ts";
import * as prefs from "@/lib/auth/prefs.ts";
import { checkPassword } from "@/lib/auth/rules.ts";
import { endSession, requireMember, startSession } from "@/lib/auth/session.ts";
import { run, type Result } from "./run.ts";

/** One's own account, whichever workspaces somebody is in. */

export const changePassword = async (form: FormData) => run(async () => {
  const me = await requireMember();
  await confirmPassword(me.id, form.get("current"));
  await startSession((await setPassword(me.id, checkPassword(form.get("next"))))!);
});

/** The order that somebody gives their sites is theirs alone. */
export const orderSites = async (ids: string[]) => run(async () => { const me = await requireMember(); await prefs.orderSites(me.id, ids); refresh(); });

/* On a service */

export const changeAddress = async (form: FormData) => run(async () => { onlyHosted(); const me = await requireMember(); return { email: await askForAddress(me.id, { email: form.get("email"), password: form.get("current") }, after) }; });
export const confirmNewAddress = async (token: string) => run(async () => { onlyHosted(); const me = await requireMember(); return confirmAddress(me.id, { token, headers: await headers() }, after); });
/** No refresh(): the page leads on to `to`, and would show an invitation that is gone until then. */
export const acceptInvitation = async (which: { token: string } | { id: string }) => run(async () => { onlyHosted(); const me = await requireMember(), { workspace, opens } = await accept(me.id, which); return { to: await wayIn(me.id, workspace, opens) }; });
export const declineInvitation = async (which: { token: string } | { id: string }) => run(async () => { onlyHosted(); const me = await requireMember(); await decline(me.id, which); refresh(); });
export const stopMessages = async (siteId: string) => run(async () => { onlyHosted(); const me = await requireMember(); await mine.stopMessages(me.id, siteId); refresh(); });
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
  const result = await run(async () => { onlyHosted(); const me = await requireMember(); await mine.deleteAccount(me.id, form.get("current"), after); await endSession(); });
  if (result.ok) redirect("/");
  return result;
}
