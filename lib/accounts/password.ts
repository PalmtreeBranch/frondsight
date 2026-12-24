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
export async function resetPage(token: unknown): Promise<{ email: string; /** There is no password yet, so nothing ends with a new one. */ first: boolean; /** A Google account opens it too, which a new password does not change. */ google: boolean } | undefined> {
  const link = await lookAt("reset", token), about = link && (await one<{ first: boolean; google: boolean }>("select password_hash is null as first, exists (select 1 from frondsight.member_logins l where l.member_id = m.id) as google from frondsight.members m where id = $1", [link.member_id]));
  return link && about && { email: link.email, ...about };
}

/** Sets the password and gives back who is signed in with it. Every other session, connection and link of the account ends, and with `alone` also the way in with Google. */
export async function newPassword(given: { token: unknown; password: unknown; alone?: boolean; headers: Headers }): Promise<Signed> {
  mustBeHosted(); countTry(given.headers);
  const link = await lookAt("reset", given.token);
  if (!link) throw dead("reset");
  const password = checkPassword(given.password);
  return tx(async db => {
    // The account before the link, as everything else that ends links does it. Then two at once wait instead of stopping each other.
    await db.query("select 1 from frondsight.members where id = $1 for no key update", [link.member_id]);
    await takeLink(db, "reset", given.token as string);
    if (given.alone) await db.query("delete from frondsight.member_logins where member_id = $1", [link.member_id]);
    return (await setPassword(link.member_id!, password, db))!;
  });
}
