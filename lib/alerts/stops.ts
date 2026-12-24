import { isUuid, one, sql, type Queryable } from "../core/db.ts";
import { publicUrl } from "../core/env.ts";
import { hmac, safeEqual } from "../core/secret.ts";
import { mailKey } from "../auth/rules.ts";

/**
 * Every mail about a site ends with a link to get no more of its kind. Opening the link changes nothing, because programs that
 * look for viruses open every link: it shows a button. The button and the "Unsubscribe" of a mail program send something there,
 * and that stops the mails, without signing in. Of the address only a mark is kept, which means nothing without APP_SECRET.
 */
export const STOPPABLE = { alerts: "alerts", weekly: "the summary of each week", monthly: "the summary of each month" } as const;
export type StopKind = keyof typeof STOPPABLE;
/** Which mails, and whose. The numbers of every morning belong to a person and to no site, so there `site` is the id of that person. */
export interface Stop { site: string; kind: StopKind | typeof MORNING; hash: string }
const MORNING = "morning";

const isKind = (kind: string): kind is StopKind => Object.hasOwn(STOPPABLE, kind), isAny = (kind: string): kind is Stop["kind"] => kind === MORNING || isKind(kind);
/** For somebody who is signed in and changes it for their own address. Otherwise it comes out of the link. */
export const stopOf = (siteId: string, kind: Stop["kind"], address: string): Stop => ({ site: siteId, kind, hash: hmac(mailKey(address), "mail stop") });
const sign = ({ site, kind, hash }: Stop) => hmac(JSON.stringify([site, kind, hash]), "stop link").slice(0, 27);

const linkFor = (stop: Stop): string => (publicUrl() ? `${publicUrl()}/api/unsubscribe?t=${encodeURIComponent([stop.site, stop.kind, stop.hash, sign(stop)].join("."))}` : "");
/** The link for one kind of mail about one site to one address. Empty without PUBLIC_URL, because then nobody knows where this install is. */
export const stopLink = (siteId: string, kind: StopKind, address: string): string => linkFor(stopOf(siteId, kind, address));
/** The same for the numbers of every morning. */
export const stopMorningLink = (memberId: string, address: string): string => linkFor(stopOf(memberId, MORNING, address));
/** What a link says, or null when it is not one of ours. */
export function readStop(token: unknown): Stop | null {
  if (typeof token !== "string" || token.length > 300) return null;
  const [, site, kind, hash, signed] = /^(.{1,100})\.([a-z]{1,20})\.([\w-]{43})\.([\w-]{27})$/s.exec(token) ?? [];
  if (!site || !isAny(kind)) return null;
  const stop = { site, kind, hash };
  return safeEqual(signed, sign(stop)) ? stop : null;
}
/** For the head of the mail. A mail program shows its own button for it, and asks for https. */
export const stopHeaders = (link: string): Record<string, string> => (link.startsWith("https://") ? { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {});

/** Whoever still has the address that a link about the morning was made for. An old address, which somebody else may read by now, ends nothing. */
const personBehind = async ({ site, hash }: Stop): Promise<boolean> => { const person = isUuid(site) && (await one<{ email: string }>("select email from frondsight.members where id = $1", [site])); return !!person && stopOf("", MORNING, person.email).hash === hash; };
/** No more of these, or all of them again. Twice is the same as once, and a site that is gone sends nothing anyway. What somebody chose for their mornings goes, so that cannot be taken back here. */
export async function setStop(stop: Stop, stopped: boolean): Promise<void> {
  const { site, kind, hash } = stop;
  if (kind === MORNING) return void (stopped && (await personBehind(stop)) && (await sql("delete from frondsight.mornings where member_id = $1", [site])));
  if (stopped) await sql("insert into frondsight.mail_stops (site_id, kind, address_hash) select id, $2, $3 from frondsight.sites where id = $1 on conflict do nothing", [site, kind, hash]);
  else await sql("delete from frondsight.mail_stops where site_id = $1 and kind = $2 and address_hash = $3", [site, kind, hash]);
}
/** Those of the addresses that still want this kind of mail. Ask it right before a mail goes out. */
export async function stillWant(siteId: string, kind: StopKind, addresses: string[]): Promise<string[]> {
  if (!addresses.length) return [];
  const hashes = addresses.map(address => stopOf(siteId, kind, address).hash), stopped = new Set((await sql("select address_hash from frondsight.mail_stops where site_id = $1 and kind = $2 and address_hash = any($3)", [siteId, kind, hashes])).map(row => row.address_hash));
  return addresses.filter((_, i) => !stopped.has(hashes[i]));
}
/** Whether this one is stopped. */
export const isStopped = async (stop: Stop): Promise<boolean> => (stop.kind === MORNING ? !((await personBehind(stop)) && (await sql("select 1 from frondsight.mornings where member_id = $1", [stop.site])).length) : isStoppedAt(stop));
const isStoppedAt = async ({ site, kind, hash }: Stop): Promise<boolean> => (await sql("select 1 from frondsight.mail_stops where site_id = $1 and kind = $2 and address_hash = $3", [site, kind, hash])).length > 0;
/** What each of the addresses stopped, for the page where they are chosen, so that nobody wonders why somebody gets nothing. */
export async function stoppedBy(siteId: string, addresses: string[]): Promise<Record<string, StopKind[]>> {
  const rows = addresses.length ? await sql("select kind, address_hash from frondsight.mail_stops where site_id = $1 and address_hash = any($2) order by kind", [siteId, addresses.map(address => stopOf(siteId, "alerts", address).hash)]) : [];
  return Object.fromEntries(addresses.map(address => [address, rows.filter(row => row.address_hash === stopOf(siteId, "alerts", address).hash && isKind(row.kind)).map(row => row.kind)]));
}
/** The same the other way round, for the page of one's own account: what this address stopped at each of these sites. */
export async function stoppedAt(address: string, siteIds: string[]): Promise<Record<string, StopKind[]>> {
  const rows = siteIds.length ? await sql("select site_id, kind from frondsight.mail_stops where site_id = any($1) and address_hash = $2 order by kind", [siteIds, stopOf("", "alerts", address).hash]) : [];
  return Object.fromEntries(siteIds.map(id => [id, rows.filter(row => row.site_id === id && isKind(row.kind)).map(row => row.kind)]));
}
/** Somebody has a new address and still does not want what they stopped. The old address keeps its stops, because somebody else may read it. */
export const copyStops = (from: string, to: string, db: Queryable): Promise<unknown> => db.query("insert into frondsight.mail_stops (site_id, kind, address_hash) select site_id, kind, $2 from frondsight.mail_stops where address_hash = $1 on conflict do nothing", [from, to].map(address => stopOf("", "alerts", address).hash));
