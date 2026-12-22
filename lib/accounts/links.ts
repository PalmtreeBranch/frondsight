import { RESET_HOURS } from "../billing/plans.ts";
import { one } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { randomToken, sha256 } from "../core/secret.ts";

/** A link for a new password, for the operator. Undefined when nobody signs in with this address. Only the hash of the token is stored. Stub: accounts writes the other links and the pages behind them. */
export async function resetLink(email: string): Promise<string | undefined> {
  if (!hosted()) return undefined;
  const token = randomToken(32), made = await one("insert into frondsight.mail_links (kind, email, member_id, token_hash, expires_at) select 'reset', email, id, $2, now() + $3::int * interval '1 hour' from frondsight.members where email = $1 returning 1", [email.trim().toLowerCase(), sha256(token), RESET_HOURS]);
  return made && `${publicUrl()}/reset?token=${token}`;
}
