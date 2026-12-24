import { CODE_MINUTES, LINK_HOURS, RESET_HOURS } from "../billing/plans.ts";
import { one, sql, type Queryable } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { randomToken, safeEqual, sha256 } from "../core/secret.ts";
import { guardedIp } from "../ingest/client.ts";
import { addressGroup, limits } from "../ingest/ratelimit.ts";
import { NOT_OFFERED } from "../workspace/workspaces.ts";

/**
 * The links in our mails. Whoever holds one can read the mail of that address, and that is all it proves. Only the hash of
 * the token is stored. Opening a link uses nothing up, because mail programs open them before their reader does: what a page
 * shows comes from `lookAt`, and only a button or a form takes the link.
 */
export type Kind = "signup" | "reset" | "email" | "signin";
const MINUTES = { signup: LINK_HOURS * 60, reset: RESET_HOURS * 60, email: LINK_HOURS * 60, signin: CODE_MINUTES }, PAGES = { signup: "welcome", reset: "reset", email: "confirm", signin: "login/link" };
/** What goes along with a link, for whoever opens it. */
export interface About {
  /** Where to go after it. */ next?: string; /** The website that somebody wrote down before they signed up. */ site?: string;
  /** The number of a Google account that opens the account from then on. */ google?: string;
  /** The hash of the digits in the same mail, and how often somebody tried. */ digits?: string; tries?: number;
  /** The one step that the digits are for. */ what?: string;
}
/** The same for a link that was used, one that is too old and one that never was. The answer to a form can get lost on its way, so each also says what to do when the first try worked. */
export const DEAD = {
  signup: "This link was used already, or it is too old. If you have set your password, sign in with it. Otherwise ask for a new link.",
  reset: "This link was used already, or it is too old. If you have set a new password, sign in with it. Otherwise ask for a new link.",
  email: "This link was used already, or it is too old. Your account shows which address counts. If it is still the old one, ask for a new link there.",
  signin: "This link was used already, or it is too old. If you are not signed in yet, ask for a new one.",
  invitation: "This invitation no longer works. It was answered or withdrawn, a newer mail took its place, or it is too old. If you have accepted it, sign in. Otherwise ask whoever invited you for a new one.",
};
export const dead = (kind: keyof typeof DEAD) => new Error(DEAD[kind]);

/** Stands at the beginning of everything in this folder that an install for one team does not have. */
export function mustBeHosted(): void { if (!hosted()) throw new Error(NOT_OFFERED); }
/** Limits count the address somebody comes from. */
export const network = (headers: Headers) => addressGroup(guardedIp(headers));
export const TOO_MANY = "Too many tries. Wait a minute and try again.";
/** Nobody guesses 32 random bytes, but every password that is set costs work. */
export function countTry(headers: Headers): void { if (!limits.link.allow(network(headers))) throw new Error(TOO_MANY); }

export const isToken = (value: unknown): value is string => typeof value === "string" && /^[\w-]{43}$/.test(value);
export const pageLink = (page: string, token: string) => `${publicUrl()}/${page}?token=${token}`;
export async function makeLink(kind: Kind, email: string, memberId: string | null = null, more: { about?: About; /** The one that asked. Its digits count nowhere else. */ browser?: string } = {}): Promise<string> {
  const token = randomToken(32);
  await sql("insert into frondsight.mail_links (kind, email, member_id, token_hash, expires_at, about, browser_hash) values ($1, $2, $3, $4, now() + $5::int * interval '1 minute', $6, $7)", [kind, email, memberId, sha256(token), MINUTES[kind], more.about ? JSON.stringify(more.about) : null, more.browser ? sha256(more.browser) : null]);
  return pageLink(PAGES[kind], token);
}
/** A service does this with everything else that it keeps for a time. */
export const dropOldLinks = () => sql("delete from frondsight.mail_links where expires_at < now()");
/** A link for a new password, also for the operator. Undefined when nobody signs in with this address. */
export async function resetLink(email: string): Promise<string | undefined> {
  const member = hosted() ? await one("select id, email from frondsight.members where email = $1", [email.trim().toLowerCase()]) : undefined;
  return member && makeLink("reset", member.email, member.id);
}

export interface Found { email: string; /** Whose account it is about. Empty for signing up. */ member_id: string | null; about: About; /** The hash of the browser that asked, for a mail that somebody asked for on a page where they come in. */ browser: string | null }
/** A link that opens an account also ends with the address it went to: one can be on its way to the old address while the new one is confirmed. */
const LIVE = "l.token_hash = $1 and l.kind = $2 and l.expires_at > now() and (l.kind not in ('reset', 'signin') or l.email = (select m.email from frondsight.members m where m.id = l.member_id))", FOUND = "l.email, l.member_id, coalesce(l.about, '{}') as about, l.browser_hash as browser";
/** What a link is about, without using it up. An install of one's own only sends links to sign in with. */
export const lookAt = async (kind: Kind, token: unknown): Promise<Found | undefined> => ((hosted() || kind === "signin") && isToken(token) ? one<Found>(`select ${FOUND} from frondsight.mail_links l where ${LIVE}`, [sha256(token), kind]) : undefined);
/**
 * The Google account that a link brings along, but only in the browser that came from Google with it. The mail went to the
 * address that this account names, and that can be somebody else's by now, who did not ask for anything.
 */
export const googleOf = ({ about, browser }: Found, here?: string): string | undefined => (!browser || (here && safeEqual(sha256(here), browser)) ? about.google : undefined);
/**
 * Uses a link up, for one of two who press at the same moment, and voids the others of its kind for that address. The other one
 * reads that it is gone. Call it after the statement that lets one of two go first, or each holds the link that the other voids.
 */
export async function takeLink(db: Queryable, kind: Kind, token: string): Promise<Found> {
  const [link] = (await db.query(`delete from frondsight.mail_links l where ${LIVE} returning ${FOUND}`, [sha256(token), kind])).rows;
  if (!link) throw dead(kind);
  await db.query("delete from frondsight.mail_links where kind = $1 and email = $2", [kind, link.email]);
  return link;
}
