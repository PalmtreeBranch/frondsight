import { setPassword } from "../auth/password.ts";
import { googleReady } from "../auth/google.ts";
import { one, tx, type Queryable } from "../core/db.ts";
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
  if (what === "google") return ways.password ? undefined : "This is your only way in. Set a password first.";
  return ways.google && googleReady() ? undefined : googleReady() ? "This is your only way in. Join Google first." : "This is your only way in, so it stays.";
}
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
