import { LINK_HOURS, RESET_HOURS } from "../billing/plans.ts";
import { one, sql, type Queryable } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { randomToken, sha256 } from "../core/secret.ts";
import { guardedIp } from "../ingest/client.ts";
import { addressGroup, limits } from "../ingest/ratelimit.ts";
import { NOT_OFFERED } from "../workspace/workspaces.ts";

/**
 * The links in our mails. Whoever holds one can read the mail of that address, and that is all it proves. Only the hash of
 * the token is stored. Opening a link uses nothing up, because mail programs open them before their reader does: what a page
 * shows comes from `lookAt`, and only a button or a form takes the link.
 */
export type Kind = "signup" | "reset" | "email";
const HOURS = { signup: LINK_HOURS, reset: RESET_HOURS, email: LINK_HOURS }, PAGES = { signup: "welcome", reset: "reset", email: "confirm" };
/** The same for a link that was used, one that is too old and one that never was. The answer to a form can get lost on its way, so each also says what to do when the first try worked. */
export const DEAD = {
  signup: "This link was used already, or it is too old. If you have set your password, sign in with it. Otherwise ask for a new link.",
  reset: "This link was used already, or it is too old. If you have set a new password, sign in with it. Otherwise ask for a new link.",
  email: "This link was used already, or it is too old. Your account shows which address counts. If it is still the old one, ask for a new link there.",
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
export async function makeLink(kind: Kind, email: string, memberId: string | null = null): Promise<string> {
  const token = randomToken(32);
  await sql("insert into frondsight.mail_links (kind, email, member_id, token_hash, expires_at) values ($1, $2, $3, $4, now() + $5::int * interval '1 hour')", [kind, email, memberId, sha256(token), HOURS[kind]]);
  return pageLink(PAGES[kind], token);
}
/** A link for a new password, also for the operator. Undefined when nobody signs in with this address. */
export async function resetLink(email: string): Promise<string | undefined> {
  const member = hosted() ? await one("select id, email from frondsight.members where email = $1", [email.trim().toLowerCase()]) : undefined;
  return member && makeLink("reset", member.email, member.id);
}

export interface Found { email: string; /** Whose account it is about. Empty for signing up. */ member_id: string | null }
/** A link for a new password also ends with the address it went to: one can be on its way to the old address while the new one is confirmed. */
const LIVE = "l.token_hash = $1 and l.kind = $2 and l.expires_at > now() and (l.kind <> 'reset' or l.email = (select m.email from frondsight.members m where m.id = l.member_id))";
/** What a link is about, without using it up. */
export const lookAt = async (kind: Kind, token: unknown): Promise<Found | undefined> => (hosted() && isToken(token) ? one<Found>(`select l.email, l.member_id from frondsight.mail_links l where ${LIVE}`, [sha256(token), kind]) : undefined);
/**
 * Uses a link up, for one of two who press at the same moment, and voids the others of its kind for that address. The other one
 * reads that it is gone. Call it after the statement that lets one of two go first, or each holds the link that the other voids.
 */
export async function takeLink(db: Queryable, kind: Kind, token: string): Promise<void> {
  const [link] = (await db.query(`delete from frondsight.mail_links l where ${LIVE} returning l.email`, [sha256(token), kind])).rows;
  if (!link) throw dead(kind);
  await db.query("delete from frondsight.mail_links where kind = $1 and email = $2", [kind, link.email]);
}
