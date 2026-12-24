import { hashPassword } from "../core/secret.ts";
import { tx, type Queryable } from "../core/db.ts";
import { forgetDevices } from "../push/devices.ts";

interface Person { id: string; email: string; session_epoch: number }
/**
 * Signs somebody out everywhere: every browser, the apps that were connected, the devices that get messages, and what is still
 * on its way by mail. Keys go on, because servers use them. Whoever stays in needs a new session with what comes back.
 */
export async function endEverything(id: string, db: Queryable): Promise<Person | undefined> {
  const member = (await db.query("update frondsight.members set session_epoch = session_epoch + 1 where id = $1 returning id, email, session_epoch", [id])).rows[0];
  if (!member) return undefined;
  await db.query("delete from frondsight.oauth_grants where member_id = $1", [id]);
  await db.query("delete from frondsight.mail_links where member_id = $1", [id]);
  await forgetDevices(id, db);
  return member;
}

/** Sets a password, or with null takes it away, and closes what the old one opened. With `db` it joins a transaction that is running already. */
export async function setPassword(id: string, password: string | null, db?: Queryable): Promise<Person | undefined> {
  const hash = password === null ? null : await hashPassword(password), save = async (db: Queryable) => {
    await db.query("update frondsight.members set password_hash = $2 where id = $1", [id, hash]);
    return endEverything(id, db);
  };
  return db ? save(db) : tx(save);
}
