import { headers } from "next/headers";
import { guardedIp } from "../ingest/client.ts";
import { addressGroup, limits } from "../ingest/ratelimit.ts";

const address = async () => addressGroup(guardedIp(await headers()));

/**
 * Slows down guessing. The address limit stops one machine. The limit per email stops many machines on one account, and is
 * wide enough that a stranger cannot keep the owner out.
 */
export async function allowSignIn(email: string): Promise<boolean> {
  return limits.signInAddress.allow(await address()) && limits.signInEmail.allow(email);
}
export const allowSetup = async () => limits.setup.allow(await address());
