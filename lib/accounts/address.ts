import { copyStops } from "../alerts/stops.ts";
import { prove } from "../auth/proof.ts";
import { checkEmail } from "../auth/rules.ts";
import { one, tx } from "../core/db.ts";
import { forgetSite } from "../core/sites.ts";
import { limits } from "../ingest/ratelimit.ts";
import { sendMail } from "../mail.ts";
import { countTry, dead, lookAt, makeLink, mustBeHosted, takeLink } from "./links.ts";
import { afterAnswer, changedMail, confirmMail, countMail, mustSend, orWrite, takenMail, type Later } from "./mails.ts";
import { holdMine, swapAddress } from "./people.ts";
import { trialHash } from "./signup.ts";

/** Another address for the same account. It counts once its owner has opened a link that went there. */

/**
 * Asks for the change. It takes a proof, so an open browser is not enough to take an account over. When the new address has an
 * account already, its owner hears of it, and whoever asks reads the same as always.
 */
export async function askForAddress(memberId: string, given: { email: unknown; proof: unknown }, later: Later): Promise<string> {
  mustBeHosted(); mustSend();
  const email = checkEmail(given.email), me = await one<{ email: string }>("select email from frondsight.members where id = $1", [memberId]);
  if (me?.email === email) throw new Error("This is your address already.");
  await prove(memberId, "address", given.proof);
  // Somebody with an account could write to many strangers this way, so an account may ask as often as an address is written to.
  if (!limits.mailTo.allow(memberId)) throw new Error(`You asked for several addresses today. ${orWrite("Try again tomorrow")}`);
  countMail(email);
  afterAnswer(later, async () => sendMail(email, (await one("select 1 from frondsight.members where email = $1", [email])) ? takenMail() : confirmMail(await makeLink("email", email, memberId))));
  return email;
}

export interface ConfirmPage {
  email: string;
  /** Only whoever asked can confirm. For anybody else the page says to sign in, or to sign in with the account that asked, and not which one that is. */
  step: "confirm" | "sign-in" | "sign-out";
  /** A Google account signs them in today, and it stops with the old address. */
  google?: boolean;
}
/** What the link shows, without using it up. Undefined when it no longer works. */
export async function confirmPage(token: unknown, memberId?: string): Promise<ConfirmPage | undefined> {
  const link = await lookAt("email", token);
  if (link && memberId && memberId === link.member_id) return { email: link.email, step: "confirm", google: !!(await one("select 1 from frondsight.member_logins where member_id = $1", [memberId])) || undefined };
  return link && { email: link.email, step: memberId ? "sign-out" : "sign-in" };
}

/** Changes the address everywhere the old one counts, and tells the old one. */
export async function confirmAddress(memberId: string, given: { token: unknown; headers: Headers }, later: Later): Promise<{ email: string }> {
  mustBeHosted(); countTry(given.headers);
  const page = await confirmPage(given.token, memberId);
  if (!page) throw dead("email");
  if (page.step !== "confirm") throw new Error("Another account asked for this address. Sign in with that one, then open the link again.");
  const { email } = page, taken = () => new Error(`There is another account with ${email} already, so your address stays as it is. Sign in with that one, or delete it first.`);
  const { before, sites } = await tx(async db => {
    const { email: before, workspaces } = await holdMine(db, memberId);
    // Two who want the same address wait for each other here. The link of the other one is void after that.
    await db.query("update frondsight.members set email = $2 where id = $1", [memberId, email]);
    await copyStops(before, email, db);
    await takeLink(db, "email", given.token as string);
    // Every link of this account, wherever it went. The Google account goes too, because it was that of the old address.
    await db.query("delete from frondsight.mail_links where member_id = $1", [memberId]);
    await db.query("delete from frondsight.member_logins where member_id = $1", [memberId]);
    // A trial that was used stays used.
    await db.query("insert into frondsight.trials (address_hash, used_at) select $2, used_at from frondsight.trials where address_hash = $1 on conflict do nothing", [trialHash(before), trialHash(email)]);
    // Whoever is inside needs no invitation.
    await db.query("delete from frondsight.invitations where email = $1 and workspace_id = any($2::uuid[])", [email, workspaces]);
    return { before, sites: await swapAddress(db, workspaces, before, email) };
  }).catch(error => { throw error?.code === "23505" ? taken() : error; });
  sites.forEach(forgetSite);
  afterAnswer(later, () => sendMail(before, changedMail(email)));
  return { email };
}
