import { hashPassword } from "../core/secret.ts";
import { tx } from "../core/db.ts";

/** Sets a password and closes what the old one opened: devices that were signed in, and apps that were connected. */
export async function setPassword(id: string, password: string): Promise<{ id: string; email: string; session_epoch: number } | undefined> {
  const hash = await hashPassword(password);
  return tx(async db => {
    const member = (await db.query("update frondsight.members set password_hash = $2, session_epoch = session_epoch + 1 where id = $1 returning id, email, session_epoch", [id, hash])).rows[0];
    if (member) await db.query("delete from frondsight.oauth_grants where member_id = $1", [id]);
    return member;
  });
}
