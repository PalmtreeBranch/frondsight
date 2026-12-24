import { SESSION_DAYS } from "../billing/plans.ts";
import { hmac, safeEqual } from "../core/secret.ts";

/**
 * What a browser keeps for us: who is signed in, and between two pages what the next one has to know. It is signed, so nobody
 * can write one, and each only counts for what it was made for. Whoever has the browser can read it. Nothing in here knows
 * Next, because `proxy.ts` asks it for every page.
 */
const DAY = 86_400_000;
export const seal = (what: string, value: object): string => { const body = Buffer.from(JSON.stringify(value)).toString("base64url"); return `${body}.${hmac(body, what)}`; };
export function unseal<T>(what: string, text: string | undefined): T | undefined {
  const [body, signature, more] = (text ?? "").split(".");
  if (!body || !signature || more !== undefined || !safeEqual(signature, hmac(body, what))) return undefined;
  try { return JSON.parse(Buffer.from(body, "base64url").toString()) as T; } catch { return undefined; }
}

export const SESSION = "frondsight_session";
/** The person, the number that a new password raises, and the end. */
interface Ticket { m: string; e: number; x: number }
export const ticket = (member: { id: string; session_epoch: number }, now = Date.now()): string => seal("session", { m: member.id, e: member.session_epoch, x: now + SESSION_DAYS * DAY });
export function readTicket(text: string | undefined, now = Date.now()): Ticket | undefined { const found = unseal<Ticket>("session", text); return found && found.x > now ? found : undefined; }
/** Once a day whoever uses FrondSight gets their days anew, so whoever looks at it every day is never asked again. The person and the number stay, and the page still asks whether they count. */
export function renewed(text: string | undefined, now = Date.now()): string | undefined { const found = readTicket(text, now); return found && found.x - now < (SESSION_DAYS - 1) * DAY ? ticket({ id: found.m, session_epoch: found.e }, now) : undefined; }
/** What a cookie of ours is like. No page can read it, and it comes along when a link from elsewhere leads to us. */
export const cookieOf = (headers: Headers, own: string, seconds: number) => ({ httpOnly: true, sameSite: "lax" as const, secure: headers.get("x-forwarded-proto")?.split(",")[0].trim() === "https" || own.startsWith("https://"), path: "/", maxAge: seconds });
