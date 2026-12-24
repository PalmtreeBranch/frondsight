import { setPassword } from "../auth/password.ts";
import { googleReady } from "../auth/google.ts";
import { one, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import type { Signed } from "./people.ts";
import { linkReady } from "./signin.ts";

/** The ways in that somebody has. Any of them can be taken away but the last one. */
export interface Ways { password: boolean; /** Since when a Google account opens this one. */ google: Date | null; /** A mail can always bring them in, as far as this install can send one. */ link: boolean }
const WAYS = "select m.password_hash is not null as password, (select max(l.created_at) from frondsight.member_logins l where l.member_id = m.id and l.provider = 'google') as google from frondsight.members m where m.id = $1";
export const waysOf = async (memberId: string): Promise<Ways> => ({ ...(await one<Omit<Ways, "link">>(WAYS, [memberId]))!, link: linkReady() });

export type Taken = "password" | "google";
/** Why one of them has to stay, or nothing when it can go. */
export function whyStay(ways: Ways, what: Taken): string | undefined {
  if (ways.link) return undefined;
  if (what === "password") return "This install sends no mail, so nothing else could show that it is you, and it stays.";
  return ways.password ? undefined : "This is your only way in, so it stays.";
}
/**
 * Whether only our mail would let them in after that, and nobody knows yet that it reaches them. On an install of one's own an
 * admin has written the address down, and it can be a made-up one. On a service it was confirmed with a link.
 */
export const mustReach = (ways: Ways, what: Taken): boolean => what === "password" && !hosted() && !(ways.google && googleReady());
/** Takes a way in away. Without a password every other device is signed out, as with a new one. Gives back what a new session is made of. */
export const takeAway = (memberId: string, what: Taken): Promise<Signed> => tx(async (db: Queryable) => {
  // Held, so that two at the same moment do not take away both.
  await db.query("select 1 from frondsight.members where id = $1 for no key update", [memberId]);
  const why = whyStay({ ...(await db.query(WAYS, [memberId])).rows[0], link: linkReady() }, what);
  if (why) throw new Error(why);
  if (what === "password") return (await setPassword(memberId, null, db))!;
  await db.query("delete from frondsight.member_logins where member_id = $1 and provider = 'google'", [memberId]);
  return (await db.query("select id, email, session_epoch from frondsight.members where id = $1", [memberId])).rows[0];
});
