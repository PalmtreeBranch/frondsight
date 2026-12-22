import { headers } from "next/headers";
import { clientIp } from "../ingest/client.ts";
import { allow } from "../ingest/ratelimit.ts";

/** Slows down guessing. The address limit stops one machine, and the email limit stops many machines on one account. */
export async function allowSignIn(email: string): Promise<boolean> {
  const byAddress = allow(`login:${clientIp(await headers())}`, 10, 20);
  return allow(`login:${email}`, 5, 10) && byAddress;
}
