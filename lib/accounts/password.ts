import { setPassword } from "../auth/password.ts";
import { checkEmail, checkPassword } from "../auth/rules.ts";
import { one, tx } from "../core/db.ts";
import { limits } from "../ingest/ratelimit.ts";
import { sendMail } from "../mail.ts";
import { countTry, dead, lookAt, mustBeHosted, network, resetLink, takeLink, TOO_MANY } from "./links.ts";
import { afterAnswer, countMail, mustSend, resetMail, type Later } from "./mails.ts";
import type { Signed } from "./people.ts";

/** A new password for somebody who forgot theirs. */

/** Asks for the link. An address without an account gets no mail, and the answer is the same and as fast. */
export function askForPassword(given: { email: unknown; headers: Headers }, later: Later): string {
  mustBeHosted(); mustSend();
  const email = checkEmail(given.email);
  if (!limits.signupAddress.allow(network(given.headers))) throw new Error(TOO_MANY);
  countMail(email, "password");
  afterAnswer(later, async () => { const url = await resetLink(email); if (url) await sendMail(email, resetMail(url)); });
  return email;
}

/** What the link shows, without using it up. Undefined when it no longer works. */
export async function resetPage(token: unknown): Promise<{ email: string; /** There is no password yet, so nothing ends with a new one. */ first: boolean } | undefined> {
  const link = await lookAt("reset", token);
  return link && { email: link.email, first: !!(await one("select 1 from frondsight.members where id = $1 and password_hash is null", [link.member_id])) };
}

/** Sets the password and gives back who is signed in with it. Every other session, connection and link of the account ends. */
export async function newPassword(given: { token: unknown; password: unknown; headers: Headers }): Promise<Signed> {
  mustBeHosted(); countTry(given.headers);
  const link = await lookAt("reset", given.token);
  if (!link) throw dead("reset");
  const password = checkPassword(given.password);
  const { id, session_epoch } = await tx(async db => {
    // The account before the link, as everything else that ends links does it. Then two at once wait instead of stopping each other.
    await db.query("select 1 from frondsight.members where id = $1 for no key update", [link.member_id]);
    await takeLink(db, "reset", given.token as string);
    return (await setPassword(link.member_id!, password, db))!;
  });
  return { id, session_epoch };
}
