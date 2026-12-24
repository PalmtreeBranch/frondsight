import { digitsHash, sixDigits, tryDigits } from "../accounts/digits.ts";
import { countMail, mustSend, proofMail, sendNow } from "../accounts/mails.ts";
import { CODE_MINUTES } from "../billing/plans.ts";
import { one, sql } from "../core/db.ts";
import { randomToken, sha256, verifyPassword } from "../core/secret.ts";
import { limits } from "../ingest/ratelimit.ts";

/**
 * The steps that a stranger at somebody's desk must not take. Whoever is signed in shows once more who they are: with their
 * password, or with six digits by mail when they have none. Each stands as the mail says it after "You are about to".
 */
const STEPS = {
  address: "change the address of your account", password: "change your password", google: "change whether Google signs you in",
  delete: "delete your account", close: "delete a workspace", owner: "hand a workspace over",
} as const;
export type Step = keyof typeof STEPS;

const whose = (memberId: string, step: Step) => `${memberId} ${step}`;
/** Sends the digits for one step to somebody without a password, and gives back where they went. The ones before are void. */
export async function askForProof(memberId: string, step: unknown): Promise<string> {
  if (typeof step !== "string" || !Object.hasOwn(STEPS, step)) throw new Error("Open the page again, and try once more.");
  mustSend();
  const what = step as Step, me = await one<{ email: string; password: boolean }>("select email, password_hash is not null as password from frondsight.members where id = $1", [memberId]);
  if (!me) throw new Error("Sign in again.");
  if (me.password) throw new Error("Your account has a password now. Open the page again, and give that.");
  countMail(me.email, "proof");
  const digits = sixDigits();
  await sql("delete from frondsight.mail_links where kind = 'confirm' and member_id = $1 and about->>'what' = $2", [memberId, what]);
  // There is no link in this mail. The table wants a token for each, and nobody gets to know this one.
  await sql("insert into frondsight.mail_links (kind, email, member_id, token_hash, expires_at, about) values ('confirm', $1, $2, $3, now() + $4::int * interval '1 minute', $5)", [me.email, memberId, sha256(randomToken(32)), CODE_MINUTES, JSON.stringify({ what, tries: 0, digits: digitsHash(digits, whose(memberId, what)) })]);
  await sendNow(me.email, proofMail(digits, STEPS[what]));
  return me.email;
}

/** Whether somebody who is signed in has shown who they are, for this one step. `given` is their password, or the digits when they have none. */
export async function prove(memberId: string, step: Step, given: unknown): Promise<void> {
  if (!limits.password.allow(memberId)) throw new Error("Too many tries. Wait a minute and try again.");
  const member = await one<{ password_hash: string | null }>("select password_hash from frondsight.members where id = $1", [memberId]);
  if (!member) throw new Error("Sign in again.");
  if (member.password_hash !== null) {
    const password = typeof given === "string" && given.length <= 200 ? given : "";
    if (!(await verifyPassword(password, member.password_hash))) throw new Error("The current password is wrong.");
    return;
  }
  if (!given) throw new Error("Have a code sent to you first, and write its six digits here.");
  const mail = await tryDigits(given, whose(memberId, step), "l.id = (select n.id from frondsight.mail_links n where n.kind = 'confirm' and n.member_id = $1 and n.about->>'what' = $2 order by n.created_at desc limit 1)", [memberId, step], "Ask for a new mail.");
  // For one of two who press at the same moment.
  if (!(await one("delete from frondsight.mail_links where id = $1 returning 1", [mail.id]))) throw new Error("These digits were used already. Ask for a new mail.");
}
