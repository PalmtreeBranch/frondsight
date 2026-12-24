import type { Ask, Away, Back } from "../auth/browser.ts";
import { GOOGLE_SAID, GoogleProblem, whoIs, type GoogleWhy } from "../auth/google.ts";
import { ownPath } from "../auth/rules.ts";
import { one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { randomToken, safeEqual, sha256 } from "../core/secret.ts";
import { limits } from "../ingest/ratelimit.ts";
import { mailReady, sendMail } from "../mail.ts";
import { signupOpen, signupReady } from "../operator.ts";
import { digitsHash, sixDigits, tryDigits } from "./digits.ts";
import { invitationsFor } from "./invitations.ts";
import { countTry, dead, googleOf, lookAt, makeLink, network, takeLink, TOO_MANY, type Found } from "./links.ts";
import { afterAnswer, countMail, googleMail, mustSend, signInMail, signupMail, type Later } from "./mails.ts";
import type { Signed } from "./people.ts";

/**
 * Coming in without a password: with a link and six digits by mail, or with Google. Also on an install of one's own. No answer
 * in here tells a stranger whether an address has an account, neither in its words nor by the time it takes.
 */

/** Whether a mail can bring somebody in. The address in it has to be one that whoever runs this has set, because a stranger can make a request name any other. */
export const linkReady = (): boolean => mailReady() && !!publicUrl();

/** Somebody who has come in, and where they wanted to go. */
export interface Entered { member: Signed; next?: string; /** The Google account that they came with opens the account from now on. */ joined?: boolean }

/** Whether somebody without an account can make one now: everybody while signing up is open, and as long as nothing is missing whoever was invited. */
const maySignUp = async (email: string): Promise<boolean> => signupOpen() || (signupReady() && (await invitationsFor(email)).length > 0);

interface Asking { email: string; /** This browser has signed somebody in with it before. */ known: boolean; headers: Headers; next?: string; site?: string; /** What the browser got for the mail before, which is void then. */ before?: string; /** The Google account that opens the account from then on. */ google?: string }
/** Asks for the mail, and gives back what the browser has to keep for its digits to count. Whether there is an account is looked up once the answer is out. */
export function askForSignIn(given: Asking, later: Later): string {
  mustSend();
  if (!limits.signupAddress.allow(network(given.headers))) throw new Error(TOO_MANY);
  countMail(given.email, given.known ? "sign in, known" : "sign in");
  const browser = randomToken(32);
  afterAnswer(later, () => write(given, browser));
  return browser;
}
async function write({ email, before, next, site, google }: Asking, browser: string): Promise<void> {
  // The one that this browser asked for before. One that somebody else asked for stays, or a stranger could void what its owner waits for.
  if (before) await sql("delete from frondsight.mail_links where kind = 'signin' and browser_hash = $1", [sha256(before)]);
  const member = await one<{ id: string }>("select id from frondsight.members where email = $1", [email]);
  if (member) {
    const digits = sixDigits();
    return sendMail(email, signInMail(await makeLink("signin", email, member.id, { browser, about: { digits: digitsHash(digits, browser), tries: 0, next, google } }), digits, email));
  }
  // Nothing fits this one, and it holds no address. With it, tries at digits are counted and answered as for everybody else.
  await makeLink("signin", "", null, { browser, about: { digits: "", tries: 0 } });
  if (google && hosted() && (await maySignUp(email))) await sendMail(email, signupMail(await makeLink("signup", email, null, { browser, about: { site, google } }), true));
}

/** Lets whoever has shown that this mailbox is theirs in. The account is held before its link, as everywhere else that ends links. */
async function come(db: Queryable, link: Pick<Found, "member_id" | "email">): Promise<Signed> {
  // Whoever runs a service has to be able to tell somebody who has been here from an account that was made for nobody yet.
  const [member] = (await db.query("update frondsight.members set prefs = case when password_hash is null then prefs || '{\"came\": true}' else prefs end where id = $1 and email = $2 returning id, email, session_epoch", [link.member_id, link.email])).rows;
  if (!member) throw dead("signin");
  return member;
}

/** The address that a link signs in, without using it up. `browser` is what this one keeps when it asked. Undefined when the link no longer works. */
export const linkPage = async (token: unknown, browser?: string): Promise<{ email: string; /** It joins the Google account that this browser came with, too. */ google: boolean } | undefined> => { const found = await lookAt("signin", token); return found && { email: found.email, google: !!googleOf(found, browser) }; };
export async function signInWithLink(given: { token: unknown; /** What this browser keeps, when it asked. */ browser?: string; headers: Headers }): Promise<Entered> {
  countTry(given.headers);
  const link = await lookAt("signin", given.token);
  if (!link) throw dead("signin");
  return tx(async db => {
    const member = await come(db, link), taken = await takeLink(db, "signin", given.token as string), google = googleOf(taken, given.browser);
    return { member, next: ownPath(taken.about.next), joined: !!google && (await joinGoogle(db, member.id, google)) };
  });
}
/** The digits count in the browser that asked, and nowhere else. Whoever gets hold of them over the phone still cannot use them. */
export async function signInWithDigits(given: { digits: unknown; browser?: string }): Promise<Entered> {
  if (!given.browser) throw new Error("These digits only work where you asked for them. Open the link in the mail instead.");
  const mail = await tryDigits(given.digits, given.browser, "l.kind = 'signin' and l.browser_hash = $1", [sha256(given.browser)], "Use the link in the mail, or ask for a new one.");
  return tx(async db => {
    const member = await come(db, mail);
    if (!(await db.query("delete from frondsight.mail_links where id = $1 returning 1", [mail.id])).rows.length) throw dead("signin");
    await db.query("delete from frondsight.mail_links where kind = 'signin' and member_id = $1", [member.id]);
    return { member, next: ownPath(mail.about.next), joined: !!mail.about.google && (await joinGoogle(db, member.id, mail.about.google)) };
  });
}

/* Google */

/** From now on this Google account opens the account, and one that was joined before no longer does. False when it did already. */
export async function joinGoogle(db: Queryable, memberId: string, subject: string): Promise<boolean> {
  // Held, so that two different ones at the same moment do not both stay.
  await db.query("select 1 from frondsight.members where id = $1 for no key update", [memberId]);
  const made = (await db.query("insert into frondsight.member_logins (provider, subject, member_id) values ('google', $1, $2) on conflict (provider, subject) do nothing returning 1", [subject, memberId])).rows.length > 0;
  if (!made && !(await db.query("select 1 from frondsight.member_logins where provider = 'google' and subject = $1 and member_id = $2", [subject, memberId])).rows.length) throw new Error(GOOGLE_SAID.other);
  if (made) await db.query("delete from frondsight.member_logins where provider = 'google' and member_id = $1 and subject <> $2", [memberId, subject]);
  return made;
}
/** Tells whoever the account belongs to, when this install can. */
export const tellOfGoogle = (email: string, google: string, later: Later): void => { if (linkReady()) afterAnswer(later, () => sendMail(email, googleMail(google))); };

/** What becomes of somebody who is back from Google. */
export type Arrival =
  | { as: "member"; member: Signed; next?: string }
  /** Google vouches for the address, and it has an account. That takes a proof once. */ | { as: "back"; back: Back }
  /** Google does not vouch for it, so our own mail comes first, and nothing is said about the address until then. */ | { as: "asked"; ask: Ask }
  | { as: "page"; to: string };

/** Reads what Google sent the browser back with. `me` is whoever is signed in there. */
export async function arrive(query: URLSearchParams, away: Away | undefined, given: { me?: Signed; headers: Headers; known: (email: string) => Promise<boolean> }, later: Later): Promise<Arrival> {
  const next = away?.next, from = away?.join ? "/account" : "/login", no = (why: GoogleWhy): Arrival => ({ as: "page", to: `${from}?${new URLSearchParams({ ...(next ? { next } : {}), google: why })}` });
  if (!away || !safeEqual(query.get("state") ?? "", away.state)) return no("strange");
  const problem = query.get("error"), code = query.get("code");
  if (problem) return no(problem === "access_denied" ? "stopped" : "silent");
  if (!code || code.length > 2_000) return no("strange");
  if (!limits.link.allow(network(given.headers))) return no("many");
  let who; try { who = await whoIs(code, away); } catch (error) { if (error instanceof GoogleProblem) return no(error.why); throw error; }
  const { subject, email, proven } = who;

  if (away.join) {
    // They proved who they are before they left. Meanwhile somebody else can have signed in here.
    const me = given.me?.id === away.join ? given.me : undefined;
    if (!me) return no("strange");
    try { if (await tx(db => joinGoogle(db, me.id, subject))) tellOfGoogle(me.email, email, later); } catch (error) { if ((error as Error).message === GOOGLE_SAID.other) return no("other"); throw error; }
    return { as: "page", to: "/account?google=joined" };
  }
  const member = await one<Signed>("select m.id, m.email, m.session_epoch from frondsight.member_logins l join frondsight.members m on m.id = l.member_id where l.provider = 'google' and l.subject = $1", [subject]);
  if (member) return { as: "member", member, next };
  if (!proven) {
    if (!linkReady()) return no("unproven");
    const known = await given.known(email);
    try { return { as: "asked", ask: { browser: askForSignIn({ email, known, headers: given.headers, next, site: away.site, google: subject }, later), email, next, site: away.site, at: Date.now(), google: subject, unproven: true } }; }
    catch (error) { return no((error as Error).message === TOO_MANY ? "many" : "mails"); }
  }
  const theirs = await one<{ password: boolean }>("select password_hash is not null as password from frondsight.members where email = $1", [email]);
  if (theirs) return { as: "back", back: { subject, email, next, password: theirs.password } };
  if (!hosted()) return no("nobody");
  if (!(await maySignUp(email))) return no("closed");
  if (!limits.signupAddress.allow(network(given.headers))) return no("many");
  // Google has shown that the address is theirs, as our own mail would. So the link goes to nobody else.
  return { as: "page", to: await makeLink("signup", email, null, { about: { site: away.site, google: subject } }) };
}
