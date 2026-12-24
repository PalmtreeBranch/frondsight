import { cookies, headers } from "next/headers";
import { CODE_MINUTES, GOOGLE_MINUTES, KNOWN_MONTHS, KNOWN_PEOPLE } from "../billing/plans.ts";
import { publicUrl } from "../core/env.ts";
import { hmac } from "../core/secret.ts";
import { mailKey } from "./rules.ts";
import { startSession } from "./session.ts";
import { cookieOf, seal, unseal } from "./ticket.ts";

/** What a browser keeps beside the session, on the pages where somebody comes in. */

/** How somebody comes in. */
export type Way = "password" | "link" | "google";
/** They asked for a mail to sign in with. Only a hash of `browser` is stored, and only with it do the digits in that mail count. */
export interface Ask {
  browser: string; email: string; next?: string; site?: string; /** When, in milliseconds. */ at: number;
  /** The number of the Google account that they came with. It opens the account from then on. */ google?: string; /** Google does not vouch for this address. */ unproven?: boolean;
}
/** They are on the way to Google. Whoever comes back without this did not start here. */
export interface Away { state: string; nonce: string; verifier: string; next?: string; site?: string; /** Whose account Google is to be joined to. They were asked for a proof before they left. */ join?: string }
/** They are back, and the address that Google vouches for has an account. That takes a proof once. */
export interface Back { subject: string; email: string; next?: string; /** The account has one, so it can be asked for. */ password: boolean }
/** Who has come in here before, as keyed hashes, and how it was done last. */
export interface Known { way: Way; people: string[] }
interface Kept { ask: Ask; away: Away; back: Back; known: Known }

const WHERE: Record<keyof Kept, [name: string, seconds: number]> = {
  ask: ["frondsight_ask", CODE_MINUTES * 60], away: ["frondsight_google", GOOGLE_MINUTES * 60], back: ["frondsight_google", GOOGLE_MINUTES * 60], known: ["frondsight_known", Math.round((KNOWN_MONTHS * 365) / 12) * 86_400],
};
/** What a browser takes for a name with its value. A longer one it drops without a word, and nobody would come in. */
const LONGEST = 4_096;
export async function keep<K extends keyof Kept>(what: K, value: Kept[K]): Promise<void> {
  const [name, seconds] = WHERE[what], x = Date.now() + seconds * 1_000, all = seal(what, { ...value, x });
  // Only the page that they wanted can be that long, such as one with many filters. Then they come in without it, and land on the first one.
  (await cookies()).set(name, name.length + all.length <= LONGEST ? all : seal(what, { ...value, next: undefined, x }), cookieOf(await headers(), publicUrl(), seconds));
}
export async function kept<K extends keyof Kept>(what: K): Promise<Kept[K] | undefined> {
  const found = unseal<Kept[K] & { x: number }>(what, (await cookies()).get(WHERE[what][0])?.value);
  return found && found.x > Date.now() ? found : undefined;
}
export const drop = async (what: keyof Kept) => { (await cookies()).delete(WHERE[what][0]); };

const hashOf = (email: string) => hmac(mailKey(email), "known").slice(0, 22);
/** Whether somebody with this address has signed in here before. The limits then count this browser apart, so that no stranger can use them up. */
export const knows = async (email: string): Promise<boolean> => !!(await kept("known"))?.people.includes(hashOf(email));
export const lastWay = async (): Promise<Way | undefined> => (await kept("known"))?.way;

/** Signs somebody in, once they have shown who they are. */
export async function enter(member: { id: string; email: string; session_epoch: number }, way: Way): Promise<void> {
  const me = hashOf(member.email), others = ((await kept("known"))?.people ?? []).filter(one => one !== me);
  await startSession(member); await keep("known", { way, people: [me, ...others].slice(0, KNOWN_PEOPLE) });
  await drop("ask"); await drop("back");
}
