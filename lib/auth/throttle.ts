import { headers } from "next/headers";
import { guardedIp } from "../ingest/client.ts";
import { addressGroup, limits } from "../ingest/ratelimit.ts";

const address = async () => addressGroup(guardedIp(await headers()));

/**
 * Slows down guessing. The address limit stops one machine. The limit per email stops many machines on one account, and is
 * wide enough that a stranger cannot keep the owner out. A browser that has signed somebody in with it before (`known`) is
 * counted apart. Both words stand before the address, because somebody can type "known" in front of it as well.
 */
export async function allowSignIn(email: string, known = false): Promise<boolean> {
  return limits.signInAddress.allow(await address()) && limits.signInEmail.allow(`${known ? "known" : "new"} ${email}`);
}
export const allowSetup = async () => limits.setup.allow(await address());
