import { checkEmail, checkPassword, mailKey } from "../auth/rules.ts";
import { isUuid, one, tx } from "../core/db.ts";
import { hashPassword, hmac } from "../core/secret.ts";
import { limits } from "../ingest/ratelimit.ts";
import { sendMail } from "../mail.ts";
import { billingReady, signupOpen, signupReady } from "../operator.ts";
import { checkParty, makeWorkspace, type Party } from "../workspace/workspaces.ts";
import { COUNTRIES } from "./countries.ts";
import { goIn, invitationsFor, type Arrived, type Asked } from "./invitations.ts";
import { countTry, dead, googleOf, lookAt, makeLink, mustBeHosted, network, takeLink, TOO_MANY } from "./links.ts";
import { afterAnswer, countMail, knownMail, orWrite, signupMail, type Later } from "./mails.ts";
import { hasAccount, holdMe, newMember, type Signed } from "./people.ts";
import { joinGoogle } from "./signin.ts";

/** Signing up: an address, a link to it, then a password with a company or with an invitation. And one more workspace for somebody who is signed in. */

/** A link that somebody holds works as long as nothing is missing, also while strangers cannot ask for one. */
function mustBeOpen(open = signupReady()): void { if (!open) throw new Error(`Signing up is not open yet. ${orWrite("Try again later")}`); }

/**
 * Asks for the link. The answer is the address as it was understood, or a sentence that is the same for every address: what is
 * known about it is looked up once the answer is out. `trap` is the field that people do not see and scripts fill in.
 */
export function askToSignUp(given: { email: unknown; trap?: unknown; /** The website that they wrote down first. It goes along with the link. */ site?: string; headers: Headers }, later: Later): string {
  mustBeHosted(); mustBeOpen(signupOpen());
  const email = checkEmail(given.email);
  if (!limits.signupAddress.allow(network(given.headers))) throw new Error(TOO_MANY);
  if (given.trap) return email;
  countMail(email);
  if (!limits.mailAll.allow("all")) throw new Error(`Many people are signing up right now. ${orWrite("Try again in an hour")}`);
  afterAnswer(later, async () => sendMail(email, (await one("select 1 from frondsight.members where email = $1", [email])) ? knownMail() : signupMail(await makeLink("signup", email, null, { about: { site: given.site } }))));
  return email;
}

/** How a new workspace of this address begins: with a trial, with choosing a plan because the trial was used before, or without any end because nothing is sold here. */
export type Begins = "trial" | "plan" | "free";
export const beginsWith = async (email: string): Promise<Begins> => (!billingReady() ? "free" : (await one("select 1 from frondsight.trials where address_hash = $1", [trialHash(email)])) ? "plan" : "trial");
/** As `makeWorkspace` remembers it. */
export const trialHash = (email: string) => hmac(mailKey(email), "trial");

export interface WelcomePage { email: string; /** Somebody set up this address since. The page leads to signing in. */ taken: boolean; begins: Begins; invitations: Asked[]; /** The Google account that they come with. It opens the account from then on, so no password is asked for. */ google?: string; site?: string }
/** What the link for signing up shows, without using it up. `browser` is what this one keeps when it asked for a mail. Undefined when the link no longer works. */
export async function welcomePage(token: unknown, browser?: string): Promise<WelcomePage | undefined> {
  const link = await lookAt("signup", token);
  if (!link) return undefined;
  const [member, begins, invitations] = await Promise.all([one("select 1 from frondsight.members where email = $1", [link.email]), beginsWith(link.email), invitationsFor(link.email)]);
  return { email: link.email, taken: !!member, begins, invitations, google: googleOf(link, browser), site: link.about.site };
}

/** The company, its country and the box, in the order in which the form asks for them. Whoever sends it accepts with their address. */
interface Company { company?: unknown; country?: unknown; accepts?: unknown }
function agreed(given: Company, email: string, headers: Headers): Party {
  const party = checkParty({ company: given.company as string, country: given.country as string, acceptedBy: email });
  // It stands in the agreement, and a browser can send anything.
  if (!COUNTRIES.includes(party.country)) throw new Error("Choose the country of your company.");
  if (given.accepts !== true) throw new Error("Tick the box to accept the terms and the data processing agreement.");
  if (!limits.workspaces.allow(network(headers))) throw new Error(`Several workspaces were made from your network today. ${orWrite("Try again tomorrow")}`);
  return party;
}

/**
 * Makes the account that a link for signing up stands for, together with a workspace for the company, or inside the one of an
 * `invitation`, given by its id. All of it or nothing: a mistake in the form leaves the link as it is. Of two who press at the
 * same moment, one wins.
 */
export async function signUp(given: { token: unknown; password: unknown; browser?: string; headers: Headers; invitation?: unknown } & Company): Promise<Arrived<Signed> & { google: boolean; site?: string }> {
  mustBeHosted(); mustBeOpen(); countTry(given.headers);
  const page = await welcomePage(given.token, given.browser), token = given.token as string;
  if (!page) throw dead("signup");
  if (page.taken) throw hasAccount(page.email);
  const { email, google, site } = page, password = google ? null : checkPassword(given.password), party = given.invitation ? undefined : agreed(given, email, given.headers), hash = password === null ? null : await hashPassword(password);
  const arrived = await tx(async db => {
    const become = async () => { const member = await newMember(db, email, hash); await takeLink(db, "signup", token); if (google) await joinGoogle(db, member.id, google); return member; };
    if (!party) return goIn(db, { id: isUuid(given.invitation) ? given.invitation : undefined, email }, become);
    const member = await become();
    return { member, workspace: await makeWorkspace(db, { memberId: member.id, email, party }), opens: null };
  });
  return { ...arrived, google: !!google, site };
}

export interface NewWorkspacePage { begins: Begins; invitations: Asked[]; /** In no workspace at all, for example because somebody has just taken them out of the last one. */ alone: boolean }
/** What somebody who is signed in sees before they make one more workspace. */
export async function newWorkspacePage(memberId: string): Promise<NewWorkspacePage> {
  mustBeHosted();
  const me = await one<{ email: string; alone: boolean }>("select m.email, not exists (select 1 from frondsight.workspace_members p join frondsight.workspaces w on w.id = p.workspace_id where p.member_id = m.id and w.closed_at is null) as alone from frondsight.members m where m.id = $1", [memberId]);
  if (!me) throw new Error("Sign in again.");
  const [begins, invitations] = await Promise.all([beginsWith(me.email), invitationsFor(me.email)]);
  return { begins, invitations, alone: me.alone };
}
/** One more workspace. `makeWorkspace` refuses it to somebody with several that have no plan, and to an admin of a suspended one. */
export async function newWorkspace(memberId: string, given: { headers: Headers } & Company): Promise<{ workspace: string }> {
  mustBeHosted(); mustBeOpen();
  return { workspace: await tx(async db => { const email = await holdMe(db, memberId); return makeWorkspace(db, { memberId, email, party: agreed(given, email, given.headers) }); }) };
}
