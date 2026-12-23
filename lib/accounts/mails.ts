import type { Role } from "../auth/rights.ts";
import { checkEmail, mailKey, signInPath } from "../auth/rules.ts";
import { INVITE_DAYS, LINK_HOURS, RESET_HOURS } from "../billing/plans.ts";
import { publicUrl } from "../core/env.ts";
import { limits } from "../ingest/ratelimit.ts";
import { mailReady, sendMail, type Mail } from "../mail.ts";
import { supportEmail } from "../operator.ts";
import { tellOperator } from "../operator-notes.ts";

/**
 * Every mail about an account, and how it leaves. Each goes to one address. It begins with what this is, then says what to do,
 * and ends with why it came and what to do when it was somebody else.
 */

/**
 * An address from a form, without the signs in it that nobody sees, which come along when one is copied. The database leaves a
 * zero byte out, and a mail server can stop reading at it. So a link for one account would go to the address of somebody else.
 */
export const givenAddress = (value: unknown) => checkEmail(String(value ?? "").replace(/(?!\s)\p{C}/gu, ""));

/** "Try again later, or write to support@example.com." Whatever we refuse for now ends with a way out. */
export const orWrite = (first: string) => `${first}${supportEmail() ? `, or write to ${supportEmail()}` : ""}.`;
const hours = (count: number) => (count === 1 ? "one hour" : `${count} hours`);

/**
 * What a customer typed, as nothing but text. Mail programs guess at web addresses and phone numbers and make links of them, so
 * after every sign and digit stands a mark that nobody sees and that ends such a guess. A quotation mark would end the ones around it.
 */
export const plain = (text: string) => text.replace(/\p{C}+/gu, "").replace(/["“”„‟«»]/g, "'").replace(/(?<=[\p{P}\p{N}])(?=[^\s\p{M}])/gu, "\u200c");
/** An ordinary address stays as it is, so it can be copied. */
const address = (email: string) => (/^(?!www\.)[\w.+-]+@[\p{L}\d.-]+$/u.test(email) ? email : plain(email));

export const signupMail = (url: string): Mail => ({
  subject: "Finish signing up for FrondSight", intro: "Choose a password and name your company, and your workspace is ready.",
  lines: [{ text: `The link works once, for ${hours(LINK_HOURS)}.` }], link: { label: "Finish signing up", url },
  why: "You get this because somebody, most likely you, wrote this address on our signup page. If it was not you, do nothing: without the link nothing is set up, and the address is deleted after a day.",
});
export const knownMail = (): Mail => ({
  subject: "You already have a FrondSight account", intro: "Somebody, most likely you, wanted to sign up with this address. It has an account already, so nothing was changed.",
  lines: [{ text: "Sign in", url: `${publicUrl()}/login` }, { text: "Set a new password, if you do not remember yours", url: `${publicUrl()}/forgot` }, { text: "Make another workspace", url: `${publicUrl()}${signInPath("/workspace/new")}` }],
  why: "You get this because this address was written on our signup page. If it was not you, you do not have to do anything.",
});
export const resetMail = (url: string): Mail => ({
  subject: "Set a new password for FrondSight", intro: "Somebody, most likely you, asked for a new password for this address.",
  lines: [{ text: `The link works once, for ${hours(RESET_HOURS)}.` }, { text: "With the new password your other devices are signed out, and the apps you connected have to connect again." }], link: { label: "Set a new password", url },
  why: "You get this because this address has an account here. If it was not you, do nothing: your password stays as it is.",
});
export const confirmMail = (url: string): Mail => ({
  subject: "Confirm your new address for FrondSight", intro: "Somebody, most likely you, wants to use this address for their FrondSight account from now on.",
  lines: [{ text: `Open the link where you are signed in. It works once, for ${hours(LINK_HOURS)}.` }, { text: "Until then your old address stays." }], link: { label: "Confirm this address", url },
  why: "You get this because this address was given as the new one of an account. If it was not you, do nothing: without the link nothing changes, and the address is deleted after a day.",
});
export const takenMail = (): Mail => ({
  subject: "This address already has a FrondSight account", intro: "Somebody, most likely you, wanted to move another account to this address. It has an account of its own already, so nothing was changed.",
  lines: [{ text: "To use it for the other account, sign in with this address first, and give this account another address or delete it", url: `${publicUrl()}${signInPath("/account")}` }],
  why: "You get this because this address was given as the new one of an account. If it was not you, you do not have to do anything.",
});
export const changedMail = (next: string): Mail => ({
  subject: "The address of your FrondSight account has changed", intro: `You sign in with ${address(next)} from now on. This address no longer opens your account.`,
  lines: supportEmail() ? [{ text: `If it was not you who changed it, write to ${supportEmail()} at once.` }] : [],
  why: "You get this because this was the address of your account until now.",
});
export const invitationMail = (given: { by: string; workspace: string; role: Role; url: string }): Mail => ({
  subject: "You are invited to a workspace on FrondSight", intro: `${address(given.by)} invites you to the workspace “${plain(given.workspace)}” on FrondSight, which shows how people use a website or an app.`,
  lines: [
    { text: given.role === "admin" ? "As an admin you can read every report of the workspace, and change its sites, its people and its plan." : "As a viewer you can read every report of the workspace." },
    { text: `The link works once, for ${INVITE_DAYS} days, and only for this address.` },
    { text: "If you did not expect this, do nothing. You are not in the workspace until you accept." },
  ], link: { label: "Answer the invitation", url: given.url },
  why: `You get this because ${address(given.by)} gave us your address to invite you. It is deleted at once when you decline, and after ${INVITE_DAYS} days without an answer.`,
});

/** Refuses in time, for everybody alike, while no mail can leave at all. */
export function mustSend(): void { if (!mailReady() || !publicUrl()) throw new Error(`We cannot send mail right now. ${orWrite("Try again later")}`); }
/**
 * Counts a mail that a stranger can make us write, whether one goes out or not. So this too reads the same for every address.
 * Links for a new password have a count of their own. Otherwise whoever asks for other mails to an address, again and again,
 * would keep its owner from ever getting back in.
 */
export function countMail(email: string, about: "password" | "" = ""): void { if (!limits.mailTo.allow(`${about} ${mailKey(email)}`)) throw new Error(`Several mails to ${email} were asked for today. ${orWrite("Look in the spam folder, try again tomorrow")}`); }

/** Whether the mail server is there and turned this one address away. */
export const refused = (error: unknown) => !!(error as { rejected?: unknown[] } | null)?.rejected?.length;
/** Tells the operator that mail does not go out, and nothing about whom it was for, because mail servers quote the address. One address that is turned away has a note of its own, so it never hides a mail server that is down. */
export const mailFailed = (error: unknown) => tellOperator(refused(error) ? "mail refused" : "mail", `A mail could not be sent. ${(error instanceof Error ? error.message : String(error)).replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, "(an address)")}`);
/** Sends while somebody waits, who then reads what went wrong. */
export async function sendNow(to: string, mail: Mail): Promise<void> {
  try { await sendMail(to, mail); }
  catch (error) {
    await mailFailed(error);
    throw new Error(refused(error) ? `The mail to ${to} was turned away. ${orWrite("Look whether the address is right")}` : `The mail could not be sent. ${orWrite("Try again in a few minutes")}`);
  }
}

/** Does something once the answer is out, such as Next's `after`. */
export type Later = (work: () => Promise<void>) => void;
/** Nobody waits for this work, so the time an answer takes tells nothing about an address. An error in it goes to the operator. */
export const afterAnswer = (later: Later, work: () => Promise<unknown>) => later(async () => { try { await work(); } catch (error) { await mailFailed(error); } });
