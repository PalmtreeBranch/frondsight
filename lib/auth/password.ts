import { hashPassword, verifyPassword } from "../core/secret.ts";
import { one, tx, type Queryable } from "../core/db.ts";
import { limits } from "../ingest/ratelimit.ts";
import { forgetDevices } from "../push/devices.ts";

/**
 * Sets a password and closes what the old one opened: devices that were signed in, apps that were connected, devices
 * that get messages, and links that are still on their way by mail. With `db` it joins a transaction that is running already.
 */
export async function setPassword(id: string, password: string, db?: Queryable): Promise<{ id: string; email: string; session_epoch: number } | undefined> {
  const hash = await hashPassword(password), save = async (db: Queryable) => {
    const member = (await db.query("update frondsight.members set password_hash = $2, session_epoch = session_epoch + 1 where id = $1 returning id, email, session_epoch", [id, hash])).rows[0];
    if (!member) return undefined;
    await db.query("delete from frondsight.oauth_grants where member_id = $1", [id]);
    await db.query("delete from frondsight.mail_links where member_id = $1", [id]);
    await forgetDevices(id, db);
    return member;
  };
  return db ? save(db) : tx(save);
}

/** Asks somebody who is signed in for their password once more, before something that a stranger at their desk must not do. */
export async function confirmPassword(memberId: string, given: unknown): Promise<void> {
  if (!limits.password.allow(memberId)) throw new Error("Too many tries. Wait a minute and try again.");
  const password = typeof given === "string" && given.length <= 200 ? given : "";
  const member = await one("select password_hash from frondsight.members where id = $1", [memberId]);
  if (!member || !(await verifyPassword(password, member.password_hash))) throw new Error("The current password is wrong.");
}
