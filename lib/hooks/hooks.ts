import { randomBytes } from "node:crypto";
import { isUuid, one, sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { OutsideProblem, publicAddresses } from "../core/outside.ts";
import { decrypt, encrypt } from "../core/secret.ts";
import { limitKey, Limiter, limits } from "../ingest/ratelimit.ts";
import { cleanName } from "../ingest/privacy.ts";
import { billingReady, supportEmail } from "../operator.ts";
import { standing, standingOf, WORKSPACE, type WorkspaceRow } from "../workspace/standing.ts";
import { nextTry } from "./outcome.ts";
import { readHook, sendChat, sendOwn, type Address, type Kind, type Sent } from "./send.ts";
import type { Note } from "./shapes.ts";

/**
 * Where the messages of a site go besides mail: channels in Slack, Discord and Teams, and programs of the customer's own. Whoever
 * knows such an address can post there, so it lies encrypted and is never given out again, and nor is the secret of a signature.
 */
export interface Hook {
  id: string; name: string; kind: Kind; /** All that is shown of the address. */ host: string; enabled: boolean;
  /** It took a message at least once. Before that it gets nothing but tests, so nobody can have us call a stranger all day. */ works: boolean;
  lastAt: Date | null; failingSince: Date | null; /** What went wrong the last time, in our words. */ error: string | null; createdAt: Date;
  /** Who put the address there. Empty when their account is gone. */ madeBy: string | null;
}
/** Who does it. On an install of one's own only an admin may name an address inside the own network. */
export interface By { id: string; admin: boolean }

interface Row { id: string; site_id: string; name: string; url_enc: string; secret_enc: string; enabled: boolean; failing_since: Date | null; last_at: Date | null; last_error: string | null; created_by: string | null; created_at: Date }
const ask = async <T>(db: Queryable, text: string, values: unknown[]) => (await db.query(text, values)).rows as T[];
/** Behind the address stands whether an admin vouched for it. An address has no spaces. */
const open = (row: Pick<Row, "url_enc">) => { const [url, inside] = (decrypt(row.url_enc) ?? "").split(" "); return { url, inside: inside === "inside" }; };
const LOST = "The address was saved with another APP_SECRET and cannot be read any more. Put it in again.";
function shape(row: Row): Hook {
  let to: Address | undefined;
  const { url } = open(row);
  try { to = readHook(url); } catch { /* It says so below. */ }
  return { id: row.id, name: row.name, kind: to?.kind ?? "own", host: to?.host ?? "", enabled: row.enabled, works: row.last_at !== null, lastAt: row.last_at, failingSince: row.failing_since, error: url ? row.last_error : LOST, createdAt: row.created_at, madeBy: row.created_by };
}
/** Those of a site, the oldest first. `maker` is the mail address of whoever put it there, as long as they are in the workspace. */
export const listHooks = async (siteId: string): Promise<(Hook & { maker: string | null })[]> => (await sql<Row & { maker: string | null }>(`select h.*, m.email as maker from frondsight.hooks h join frondsight.sites s on s.id = h.site_id
  left join frondsight.workspace_members p on p.workspace_id = s.workspace_id and p.member_id = h.created_by left join frondsight.members m on m.id = p.member_id where h.site_id = $1 order by h.created_at, h.id`, [siteId])).map(row => ({ ...shape(row), maker: row.maker }));
export interface MadeHook { id: string; name: string; kind: Kind; host: string; site_id: string; site: string; made_by: string | null }
/** The addresses of all sites of a workspace. They go on getting messages when whoever put them there goes, so the question before that names them beside the keys. */
export const hooksOf = async (workspaceId: string): Promise<MadeHook[]> => (await sql<Row & { site: string }>("select h.*, s.name as site from frondsight.hooks h join frondsight.sites s on s.id = h.site_id where s.workspace_id = $1 and s.closed_at is null order by s.created_at, s.id, h.created_at, h.id", [workspaceId]))
  .map(row => { const { id, name, kind, host, madeBy } = shape(row); return { id, name, kind, host, site_id: row.site_id, site: row.site, made_by: madeBy }; });

/** The address, once it is known that this person may have it called. */
async function allowed(address: unknown, by: By): Promise<Address & { stored: string }> {
  const to = readHook(address);
  if (hosted() || to.kind !== "own") return { ...to, stored: encrypt(to.url) };
  if (by.admin) return { ...to, stored: encrypt(`${to.url} inside`) };
  try { await publicAddresses(new URL(to.url).hostname); }
  catch (error) { throw error instanceof OutsideProblem && error.why === "private" ? new Error("This address leads into your own network. Ask an admin to add it.") : error; }
  return { ...to, stored: encrypt(to.url) };
}
const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;
/** The secret in use, and for a day the one before it. */
const secretsOf = (row: Row, now = Date.now()): string[] => { const [secret, old, until] = (decrypt(row.secret_enc) ?? "").split(" "); return [secret, ...(old && Number(until) > now ? [old] : [])].filter(Boolean); };

const BY_SITE = 10, BY_WORKSPACE = 20, IN_TRIAL = 5, A_DAY = 2_000;
/** Holds the site, and on a hosted install its workspace, so that two at once cannot both take the last place or add the same address. */
async function room(siteId: string, url: string, db: Queryable, except?: string) {
  if (!(await ask(db, "select 1 from frondsight.sites where id = $1 for no key update", [siteId])).length) throw new Error("This site no longer exists.");
  const rows = await ask<Row>(db, "select * from frondsight.hooks where site_id = $1 and id is distinct from $2::uuid", [siteId, except ?? null]), same = rows.find(row => open(row).url === url);
  if (same) throw new Error(`This address is on the list already, as "${same.name}".`);
  if (except || !hosted()) return;
  const out = `Remove what you no longer need${supportEmail() ? `, or write to ${supportEmail()}` : ""}.`;
  if (rows.length >= BY_SITE) throw new Error(`A site has room for ${BY_SITE} addresses for messages. ${out}`);
  const home = "(select workspace_id from frondsight.sites where id = $1)", [row] = await ask<WorkspaceRow>(db, `${WORKSPACE} where w.id = ${home} for no key update of w`, [siteId]), trial = standingOf(row, row, billingReady()).state === "trial", most = trial ? IN_TRIAL : BY_WORKSPACE;
  const [{ n }] = await ask<{ n: number }>(db, "select count(*)::int as n from frondsight.hooks h join frondsight.sites s on s.id = h.site_id where s.workspace_id = $1 and s.closed_at is null", [row?.id]);
  if (n >= most) throw new Error(trial ? `During the trial a workspace has room for ${most} addresses for messages. Choose a plan to add more.` : `A workspace has room for ${most} addresses for messages. ${out}`);
}

/** Adds an address. `secret` comes only with an address of one's own and only this once. Send a test next: until one arrives, nothing else goes there. */
export async function addHook(siteId: string, by: By, given: { name?: unknown; address: unknown }): Promise<{ hook: Hook; secret?: string }> {
  const to = await allowed(given.address, by), secret = newSecret(), name = cleanName(given.name) ?? { slack: "Slack", discord: "Discord", teams: "Teams", own: to.host.slice(0, 80) }[to.kind];
  const row = await tx(async db => {
    await room(siteId, to.url, db);
    return (await ask<Row>(db, "insert into frondsight.hooks (site_id, name, url_enc, secret_enc, created_by) values ($1, $2, $3, $4, $5) returning *", [siteId, name, to.stored, encrypt(secret), by.id]))[0];
  });
  return { hook: shape(row), ...(to.kind === "own" ? { secret } : {}) };
}
const missing = () => new Error("This address is no longer on the list. Reload the page.");
/** Another name or address, or on and off. A new address has to take a test first, and one that becomes a program of one's own gets a new secret. */
export async function changeHook(siteId: string, id: string, by: By, change: { name?: unknown; address?: unknown; enabled?: boolean }): Promise<{ hook: Hook; secret?: string }> {
  if (!isUuid(id)) throw missing();
  const name = change.name === undefined ? null : cleanName(change.name), to = change.address === undefined ? null : await allowed(change.address, by);
  if (change.name !== undefined && !name) throw new Error("Give the address a name. An email address or a phone number is none.");
  return tx(async db => {
    if (to) await room(siteId, to.url, db, id);
    const [row] = await ask<Row>(db, "select * from frondsight.hooks where site_id = $1 and id = $2 for update", [siteId, id]);
    if (!row) throw missing();
    const other = to && open(row).url !== to.url, secret = other && to.kind === "own" && shape(row).kind !== "own" ? newSecret() : null, on = change.enabled ?? (other ? true : null);
    const [now] = await ask<Row>(db, `update frondsight.hooks set name = coalesce($3, name), url_enc = coalesce($4, url_enc), secret_enc = coalesce($5, secret_enc), enabled = coalesce($6, enabled), last_at = case when $7 then null else last_at end, created_by = case when $7 then $8::uuid else created_by end,
        failing_since = case when $7 or ($6 and not enabled) then null else failing_since end, last_error = case when $7 or ($6 and not enabled) then null else last_error end where site_id = $1 and id = $2 returning *`,
      [siteId, id, name, to ? to.stored : null, secret && encrypt(secret), on, Boolean(other), by.id]);
    return { hook: shape(now), ...(secret ? { secret } : {}) };
  });
}
/** A new secret for the signatures. For a day each message is signed with the old one too, so none is lost while it is put in over there. */
export async function renewSecret(siteId: string, id: string, now = Date.now()): Promise<string> {
  if (!isUuid(id)) throw missing();
  return tx(async db => {
    const [row] = await ask<Row>(db, "select * from frondsight.hooks where site_id = $1 and id = $2 for update", [siteId, id]), secret = newSecret();
    if (!row) throw missing();
    const [old] = secretsOf(row, now);
    await db.query("update frondsight.hooks set secret_enc = $2 where id = $1", [id, encrypt(old ? `${secret} ${old} ${now + 86_400_000}` : secret)]);
    return secret;
  });
}
export async function removeHook(siteId: string, id: string): Promise<void> { if (isUuid(id)) await sql("delete from frondsight.hooks where site_id = $1 and id = $2", [siteId, id]); }

/** One message. `id` stays the same for each try, so the other side can tell what it has already. */
export interface Delivery { id: string; /** Such as `alert.payment`. */ type: string; /** When it happened, not when it is sent. */ at: Date; /** What is known, by its names: account, amount, currency, plan. Only a program of one's own gets it. */ about?: Record<string, unknown> }
async function send(row: Row, site: { id: string; name: string }, note: Note | undefined, what: Delivery): Promise<Sent> {
  const { url, inside } = open(row);
  let to: Address;
  try { to = readHook(url); } catch { return { state: "refused", why: LOST }; }
  if (to.kind !== "own") return note ? sendChat(url, note) : { state: "refused", why: "A chat gets nothing without words." };
  // On a hosted install the call itself makes sure of this.
  if (!hosted() && !inside) try { await publicAddresses(new URL(url).hostname); } catch (error) { if (error instanceof OutsideProblem && error.why === "private") return { state: "refused", why: "This address leads into your own network now. An admin has to put it in again." }; }
  const secrets = secretsOf(row);
  return secrets.length ? sendOwn(url, secrets, what.id, { ...what, site }, note) : { state: "refused", why: LOST };
}

export interface Tested { ok: boolean; /** What the other side answered, when it did. */ status?: number; /** How long it took. */ ms: number; /** What to show. */ text: string }
/** Sends a test and says what came of it, for the page where the address stands. */
export async function testHook(site: { id: string; name: string; workspace_id: string }, id: string): Promise<Tested> {
  const row = isUuid(id) ? await one<Row>("select * from frondsight.hooks where site_id = $1 and id = $2", [site.id, id]) : undefined;
  if (!row) throw missing();
  if (!limits.connect.allow(limitKey(site))) throw new Error("That was a lot of tests. Wait a minute, then try again.");
  const { kind, host } = shape(row), started = performance.now(), note: Note = { subject: `Messages from FrondSight about ${site.name}`, intro: "This is a test. Whatever you choose to hear about arrives here from now on.", lines: [] };
  const sent = await send(row, site, note, { id: `test_${randomBytes(12).toString("hex")}`, type: "hook.test", at: new Date() }), ms = Math.round(performance.now() - started), ok = sent.state === "sent";
  if (ok) await sql("update frondsight.hooks set last_at = now(), failing_since = null, last_error = null where id = $1 and url_enc = $2", [id, row.url_enc]);
  else await sql("update frondsight.hooks set last_error = $3 where id = $1 and url_enc = $2", [id, row.url_enc, sent.why]);
  const took = { slack: "Slack took the test. Look into the channel.", discord: "Discord took the test. Look into the channel.", teams: "Teams took the test. Look into the channel: only there you see whether the workflow posted it.", own: `${host} took the test.` };
  return { ok, ...(sent.status ? { status: sent.status } : {}), ms, text: sent.state === "sent" ? took[kind] : sent.why };
}

const holder = globalThis as unknown as { __frondsightHooksADay?: Limiter };
const daily = (holder.__frondsightHooksADay ??= new Limiter(A_DAY / 1_440, A_DAY));
const FIVE_DAYS = 5 * 86_400_000;
/** Whether this message arrived, and once, when the address was switched off for good, what to tell the admins. */
export type Delivered = Sent & { off?: { key: string; subject: string; lines: string[] } };
/**
 * Sends one message to one address of a site. `tried` is how often it was tried before, as `sent.attempts` counts it. After
 * five days in which nothing arrived the address is switched off, but only once a message had its whole day of tries, so one
 * bad minute after a quiet month does no harm. Whoever says that it is gone for good is switched off at once.
 */
export async function sendToHook(siteId: string, id: string, note: Note | undefined, what: Delivery, tried = 0): Promise<Delivered> {
  const no = (why: string): Sent => ({ state: "refused", why });
  const row = isUuid(id) ? await one<Row & { site_name: string; workspace_id: string }>(`select h.*, s.name as site_name, s.workspace_id from frondsight.hooks h join frondsight.sites s on s.id = h.site_id join frondsight.workspaces w on w.id = s.workspace_id
    where h.site_id = $1 and h.id = $2 and s.closed_at is null and w.closed_at is null`, [siteId, id]) : undefined;
  if (!row) return no("This address is no longer on the list.");
  if (!row.enabled) return no("This address is switched off.");
  if (!row.last_at) return no("Nothing goes there until a test has arrived. Send one.");
  // A trial has a tenth of it.
  if (hosted() && !daily.allow(row.workspace_id, (await standing(row.workspace_id)).state === "trial" ? 10 : 1)) return { state: "later", why: "This workspace sent as many messages to web addresses as a day has room for.", wait: 3_600_000 };
  const sent = await send(row, { id: siteId, name: row.site_name }, note, what);
  if (sent.state === "sent") { await sql("update frondsight.hooks set last_at = now(), failing_since = null, last_error = null where id = $1 and url_enc = $2", [id, row.url_enc]); return sent; }
  // All of it only while the address is still the one that was called.
  const [now] = await sql<{ failing_since: Date }>("update frondsight.hooks set failing_since = coalesce(failing_since, now()), last_error = $3 where id = $1 and url_enc = $2 returning failing_since", [id, row.url_enc, sent.why]);
  const gone = sent.state === "gone", over = now && !nextTry(sent, tried + 1) && Date.now() - now.failing_since.getTime() >= FIVE_DAYS;
  if (!gone && !over) return sent;
  // Only one of two that find it out at the same moment gets the row, so the admins hear it once.
  const [off] = await sql("update frondsight.hooks set enabled = false where id = $1 and url_enc = $2 and enabled returning id", [id, row.url_enc]);
  return off ? { ...sent, off: { key: `hook ${id} off`, subject: `Messages to "${row.name}" are switched off`, lines: [gone ? `"${row.name}" takes no more messages about ${row.site_name}.` : `Nothing arrived at "${row.name}" for five days, so no more messages about ${row.site_name} go there.`, sent.why, "When it is right again, send a test and switch it on."] } } : sent;
}
