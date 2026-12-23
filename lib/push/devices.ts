import { sql, tx, isUuid } from "../core/db.ts";
import { decrypt, encrypt, hmac } from "../core/secret.ts";
import { hosted } from "../core/env.ts";
import { cleanText } from "../ingest/privacy.ts";
import { parseUa } from "../ingest/client.ts";
import { limits } from "../ingest/ratelimit.ts";
import type { Outcome } from "../hooks/outcome.ts";
import { pushProblem, readPushAddress, sendPush, type Address, type PushOptions, type Words } from "./send.ts";

/**
 * The phones and browsers of a person. A device belongs to somebody and to no site: whether they may see a site is asked when a
 * message goes out. What a browser gave us to reach it is encrypted, a hash with a key of the install finds the row, and
 * nothing here ever gives it out again.
 */
export interface Device {
  id: string; name: string; /** Says only that there is something new, because others can read a locked screen. */ short: boolean;
  createdAt: Date; /** When it last took a message. */ okAt: Date | null; /** Nothing has arrived there since then. */ failedSince: Date | null;
}
const MOST = 10, COLUMNS = `id, name, short, created_at as "createdAt", ok_at as "okAt", failed_since as "failedSince"`;
const hashOf = (endpoint: string) => hmac(endpoint, "push device");
const nameOf = (value: unknown) => cleanText(typeof value === "string" ? value.slice(0, 200) : "", 200).replace(/\s+/g, " ").trim().slice(0, 60).toWellFormed().trim();

/** What a device is called until somebody gives it a name, such as "Chrome on Android". */
export function deviceName(userAgent: string | null | undefined): string {
  const { browser, os } = parseUa(userAgent ?? "");
  if (/iPhone|iPod/.test(userAgent ?? "")) return "iPhone";
  if (/iPad/.test(userAgent ?? "")) return "iPad";
  return browser === "Other" ? (os === "Other" ? "Browser" : `Browser on ${os}`) : os === "Other" ? browser : `${browser} on ${os}`;
}

/** Adds the browser somebody sits at, when they switch messages on there. Whoever does that at the same browser later takes it over. */
export async function addDevice(memberId: string, { address, name, userAgent, short }: { address: unknown; name?: unknown; userAgent?: string | null; short?: boolean }): Promise<Device> {
  const problem = pushProblem();
  if (problem) throw new Error(hosted() ? "Messages to devices cannot be sent right now." : problem);
  const to = readPushAddress(address), hash = hashOf(to.endpoint), called = nameOf(name) || null;
  return tx(async db => {
    // It holds the person, so two at once cannot both take the last place.
    if (!(await db.query("select 1 from frondsight.members where id = $1 for no key update", [memberId])).rows.length) throw new Error("Sign in again first.");
    const [mine] = (await db.query("select member_id = $2 as mine from frondsight.push_devices where endpoint_hash = $1", [hash, memberId])).rows;
    if (!mine?.mine && (await db.query("select count(*)::int as n from frondsight.push_devices where member_id = $1", [memberId])).rows[0].n >= MOST) throw new Error(`${MOST} devices are the most there can be. Take one away that you no longer use.`);
    // What the last person called it is not for the next one. `created_at` says how old the address is, so it stays.
    return (await db.query(
      `insert into frondsight.push_devices as d (member_id, endpoint_hash, address_enc, name, short) values ($1, $2, $3, coalesce($4, $5), coalesce($6, false))
       on conflict (endpoint_hash) do update set address_enc = excluded.address_enc, member_id = excluded.member_id, name = case when d.member_id = excluded.member_id then coalesce($4, d.name) else excluded.name end,
         short = case when d.member_id = excluded.member_id then coalesce($6, d.short) else excluded.short end, failed_since = case when d.member_id = excluded.member_id then d.failed_since end, ok_at = case when d.member_id = excluded.member_id then d.ok_at end
       returning ${COLUMNS}`, [memberId, hash, encrypt(JSON.stringify(to)), called, deviceName(userAgent), short ?? null])).rows[0] as Device;
  });
}

/**
 * At every start of the app: browsers give out a new address without a word. `was` is the one that the page saved last. Null
 * says that the browser has to let go of its address, because the device was taken away on another one, or because somebody
 * else is signed in now. So nobody goes on getting messages at a browser that others use, and nothing comes back by itself.
 */
export async function renewDevice(memberId: string, { address, was }: { address: unknown; was?: unknown }): Promise<Device | null> {
  const to = readPushAddress(address), hash = hashOf(to.endpoint), known = [hash, ...(typeof was === "string" ? [hashOf(was)] : [])];
  return tx(async db => {
    const rows: { id: string; mine: boolean; now: boolean }[] = (await db.query("select id, member_id = $2 as mine, endpoint_hash = $3 as now from frondsight.push_devices where endpoint_hash = any ($1) order by id for update", [known, memberId, hash])).rows;
    const keep = rows.find(row => row.mine && row.now) ?? rows.find(row => row.mine), others = rows.filter(row => row !== keep).map(row => row.id);
    if (others.length) await db.query("delete from frondsight.push_devices where id = any ($1)", [others]);
    return keep ? ((await db.query(`update frondsight.push_devices set endpoint_hash = $2, address_enc = $3, created_at = case when $4 then created_at else now() end where id = $1 returning ${COLUMNS}`, [keep.id, hash, encrypt(JSON.stringify(to)), keep.now])).rows[0] as Device) : null;
  });
}

export const listDevices = (memberId: string) => sql<Device>(`select ${COLUMNS} from frondsight.push_devices where member_id = $1 order by created_at, id`, [memberId]);
/** Which of a person's devices is the browser with this address. Nothing for one that is not on the list. */
export const deviceHere = async (memberId: string, endpoint: unknown): Promise<string | undefined> => (typeof endpoint === "string" ? (await sql<{ id: string }>("select id from frondsight.push_devices where member_id = $1 and endpoint_hash = $2", [memberId, hashOf(endpoint)]))[0]?.id : undefined);

/** Gives a device another name, or changes how much its messages say. */
export async function changeDevice(memberId: string, id: string, { name, short }: { name?: unknown; short?: boolean }): Promise<Device> {
  const called = name === undefined ? null : nameOf(name);
  if (called === "") throw new Error("Give the device a name.");
  const [device] = isUuid(id) ? await sql<Device>(`update frondsight.push_devices set name = coalesce($3, name), short = coalesce($4, short) where member_id = $1 and id = $2 returning ${COLUMNS}`, [memberId, id, called, short ?? null]) : [];
  if (!device) throw new Error("This device is not on the list any more. Reload the page.");
  return device;
}
/** Takes one device away. It is no mistake when it was gone already. */
export async function removeDevice(memberId: string, id: string): Promise<void> { if (isUuid(id)) await sql("delete from frondsight.push_devices where member_id = $1 and id = $2", [memberId, id]); }
/** For signing out: the browser somebody sits at. Without a member it goes whoever it belongs to, because whoever knows the address sits there. */
export async function forgetDevice(endpoint: unknown): Promise<void> { if (typeof endpoint === "string") await sql("delete from frondsight.push_devices where endpoint_hash = $1", [hashOf(endpoint)]); }
/** All devices of a person: for a new password, and for "Sign out everywhere". Give it the transaction that does the rest. */
export async function forgetDevices(memberId: string, db: { query(text: string, values: unknown[]): Promise<unknown> } = { query: sql }): Promise<void> { await db.query("delete from frondsight.push_devices where member_id = $1", [memberId]); }

interface Row { id: string; address_enc: string; short: boolean; created_at: Date; failed_since: Date | null }
/** After so long with nothing but refusals a device is taken away. When nobody answers, the device cannot help it, so that does not count. */
const REFUSED_FOR = 7 * 86_400_000;
const UNREADABLE = "The device was saved with another APP_SECRET. Switch messages on again there.";
async function send(row: Row, words: Words, options?: PushOptions): Promise<Outcome> {
  const text = decrypt(row.address_enc), outcome: Outcome = text ? await sendPush(JSON.parse(text) as Address, words, row.created_at, options) : { state: "refused", why: UNREADABLE };
  // The address can have been renewed in the meantime, and what became of the old one says nothing about the new one.
  const same = "id = $1 and address_enc = $2", at = [row.id, row.address_enc];
  if (outcome.state === "sent") await sql(`update frondsight.push_devices set ok_at = now(), failed_since = null where ${same}`, at);
  else if (outcome.state === "gone" || (outcome.state === "refused" && row.failed_since && Date.now() - row.failed_since.getTime() > REFUSED_FOR)) await sql(`delete from frondsight.push_devices where ${same}`, at);
  else await sql(`update frondsight.push_devices set failed_since = coalesce(failed_since, now()) where ${same}`, at);
  return outcome;
}

/** Sends something to one device, so that somebody sees whether it arrives. It counts towards what one person can have us call. */
export async function testDevice(memberId: string, id: string): Promise<Outcome> {
  if (!limits.connect.allow(`device ${memberId}`)) throw new Error("That was a lot of tests. Wait a minute, then try again.");
  const [row] = isUuid(id) ? await sql<Row>("select id, address_enc, short, created_at, failed_since from frondsight.push_devices where member_id = $1 and id = $2", [memberId, id]) : [];
  if (!row) throw new Error("This device is not on the list any more. Reload the page.");
  return send(row, { title: "FrondSight", body: "Messages arrive on this device.", path: "/", tag: "test", again: true }, { ttl: 600, urgency: "high" });
}

/** The site a message is about, and what its people call it. */
export interface About { id: string; name: string; hostnames: string[] }
/**
 * Sends one message to all devices of one person, for a place `phone:<member>` of the table `sent`. Whether they may see the
 * site is asked here and now. It has arrived when one device took it. The words stand on a locked screen for whoever picks up
 * the phone: say what happened, with plan and amount, and leave the account to the page behind the tap.
 */
export async function tellPhones(site: About, memberId: string, words: Words, options?: PushOptions): Promise<Outcome> {
  const may = isUuid(memberId) && (await sql(
    `select 1 from frondsight.workspace_members p join frondsight.sites s on s.workspace_id = p.workspace_id join frondsight.workspaces w on w.id = s.workspace_id
     where s.id = $1 and p.member_id = $2 and s.closed_at is null and w.closed_at is null and (p.only_sites is null or s.id = any (p.only_sites))`, [site.id, memberId])).length;
  return may ? tellDevices(memberId, words, `Something new for ${site.hostnames[0] ?? site.name}`, options) : { state: "refused", why: pushProblem() ?? NO_DEVICE };
}
const NO_DEVICE = "This person has no device for messages, or may not see the site any more.";
/** The same for a message that belongs to the person and to no single site. `little` is all that a device shows that is to say only that there is something new. */
export async function tellDevices(memberId: string, words: Words, little: string, options?: PushOptions): Promise<Outcome> {
  const problem = pushProblem();
  if (problem) return { state: "refused", why: problem };
  const rows = await sql<Row>(`select id, address_enc, short, created_at, failed_since from frondsight.push_devices where member_id = $1 order by created_at limit ${MOST}`, [memberId]);
  if (!rows.length) return { state: "refused", why: NO_DEVICE };
  const outcomes = await Promise.all(rows.map(row => send(row, row.short ? { title: little, path: words.path, tag: words.tag, again: words.again } : words, options)));
  return outcomes.find(one => one.state === "sent") ?? outcomes.find(one => one.state === "later") ?? outcomes.find(one => one.state === "refused") ?? outcomes[0];
}
