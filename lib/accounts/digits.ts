import { randomInt } from "node:crypto";
import { CODE_TRIES } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hmac, safeEqual } from "../core/secret.ts";
import { several } from "../format.ts";
import type { About } from "./links.ts";

/**
 * The six digits in a mail, for whoever reads it on another device than the one they sit at. There are only a million of them,
 * so they count for one browser or one person alone, for a few minutes, and for five tries.
 */
export const sixDigits = (): string => String(randomInt(1_000_000)).padStart(6, "0");
/** `whose` is what the digits belong to, and whoever reads the database does not find it there. */
export const digitsHash = (digits: string, whose: string): string => hmac(`${whose}:${digits}`, "digits");

/** People copy them with a space in the middle, or with the point that ended a sentence. */
const bare = (value: unknown) => String(value ?? "").replace(/[\s.\-\u2010-\u2015]/g, "");
export const areDigits = (value: unknown): boolean => /^\d{6}$/.test(bare(value));
function read(value: unknown): string {
  if (!areDigits(value)) throw new Error("Write the six digits from the mail.");
  return bare(value);
}
export interface Tried { id: string; email: string; member_id: string | null; about: About }
/** Counts one try at the digits of the one mail that `which` finds, and gives the mail back when they are right. What is used up, or wrong once too often, reads as `gone` says. */
export async function tryDigits(given: unknown, whose: string, which: string, values: unknown[], gone: string): Promise<Tried> {
  const digits = read(given);
  // One statement counts, so two at the same moment are two tries.
  const mail = await one<Tried>(`update frondsight.mail_links l set about = jsonb_set(l.about, '{tries}', to_jsonb(coalesce((l.about->>'tries')::int, 0) + 1)) where ${which} and l.expires_at > now() returning l.id, l.email, l.member_id, l.about`, values);
  if (!mail) throw new Error("These digits were used already, or they are too old. Ask for a new mail.");
  const left = CODE_TRIES - mail.about.tries!;
  if (left >= 0 && safeEqual(digitsHash(digits, whose), mail.about.digits ?? "")) return mail;
  throw new Error(left > 0 ? `That is not it. ${several(left, "try", "tries")} left.` : `Too many tries. ${gone}`);
}
