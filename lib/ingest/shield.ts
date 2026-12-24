import { runSoon } from "../chores/soon.ts";
import { sql } from "../core/db.ts";
import { forgetSite, type Site } from "../core/sites.ts";
import { clock, date, dateTime, several } from "../format.ts";
import { NOWHERE, passedOn } from "./client.ts";
import type { BrowserHit } from "./names.ts";
import { addressGroup } from "./ratelimit.ts";
import { skip } from "./skipped.ts";

/**
 * Made-up visits that arrive in a rush. While the shield is on, the script is asked to send once more what it says, as soon as
 * somebody really looks at the page. Whoever only sends does not hear of it. It goes on by itself when far more visits begin than
 * usual, nearly all of them from one place and none of them with a second sign of life, and off again six hours later.
 *
 * All of it is counted in memory, by each process for itself, because a shared count would cost a question for every page view.
 */
export const MODES = { auto: { label: "Automatic", hint: "Goes on by itself in a rush, and off again when it is over." }, on: { label: "On", hint: "Stays on until somebody switches it off." }, off: { label: "Off", hint: "Counts whatever arrives." } } as const;
export type Mode = keyof typeof MODES;
export const isMode = (value: unknown): value is Mode => typeof value === "string" && Object.hasOwn(MODES, value);
/** The word under which it is counted in `skipped`. */
export const RUSH = "rush";
type Shielded = Pick<Site, "shield" | "shield_until">;
export const shieldOn = ({ shield, shield_until: until }: Shielded, now = new Date()): boolean => shield === "on" || (shield === "auto" && !!until && until > now);

const MINUTE = 60_000, WINDOW = 10 * MINUTE, HOUR = 60 * MINUTE;
/** How long it stays on by itself, and with how much of that left it is prolonged. */
export const HOURS = 6;
/** So many visits in ten minutes, and so many times what is usual, are a rush. Without a usual hour it takes more. */
export const LEAST = 300, TIMES = 8, UNKNOWN = 3_000;
/** So large a part of them has the same source, and gives no second sign. */
const MOST = 0.8;
/** So many visits a group of addresses begins in ten minutes while the shield is on. */
export const GROUP = 20;
const SITES = 2_000, GROUPS = 50_000, IDS = 5_000, SOURCES = 200;

interface Slot { at: number; opened: number; sources: Map<string, number>; /** Visits of which nothing more was heard. */ silent: Set<string>; held: number }
interface Own { sites: Map<string, { slots: Slot[]; asked: number }>; groups: Map<string, { opened: number; until: number }> }
// Pages and routes each have a copy of this file.
const holder = globalThis as unknown as { __frondsightShield?: Own };
const own = (): Own => (holder.__frondsightShield ??= { sites: new Map(), groups: new Map() });

function watched(siteId: string, now: number) {
  const { sites } = own(), found = sites.get(siteId) ?? { slots: [], asked: 0 }, at = Math.floor(now / MINUTE) * MINUTE;
  sites.delete(siteId); sites.set(siteId, found);
  if (sites.size > SITES) sites.delete(sites.keys().next().value!);
  if (found.slots[0]?.at !== at) { found.slots.unshift({ at, opened: 0, sources: new Map(), silent: new Set(), held: 0 }); found.slots = found.slots.filter(slot => slot.at > now - WINDOW); }
  return found;
}
/** Which hour of a week it is, in UTC, for `sites.usual`. */
export const hourOfWeek = (at: number): number => Math.floor(at / HOUR) % 168;
/** So many visits in ten minutes are a rush for this site at this hour. */
export const rushFrom = ({ usual }: Pick<Site, "usual">, now: number): number => (usual ? Math.max(LEAST, TIMES * (usual[hourOfWeek(now)] ?? 0)) : UNKNOWN);

/** A visit begins. True when so many begin that this is a rush of made-up ones. */
export function opened(site: Pick<Site, "id" | "usual"> & Shielded, sessionId: string, source: string, at: Date): boolean {
  const now = at.getTime(), watch = watched(site.id, now), [slot] = watch.slots;
  slot.opened++;
  if (slot.silent.size < IDS) slot.silent.add(sessionId);
  if (slot.sources.has(source) || slot.sources.size < SOURCES) slot.sources.set(source, (slot.sources.get(source) ?? 0) + 1);
  if (site.shield !== "auto" || shieldOn(site, at) || now - watch.asked < 1_000 || sum(watch.slots, slot => slot.opened) <= rushFrom(site, now)) return false;
  watch.asked = now;
  // Whoever came a moment ago may still read. A page that is left behind says so.
  const old = watch.slots.filter(slot => slot.at + MINUTE <= now - MINUTE / 2), kept = sum(old, slot => Math.min(slot.opened, IDS)), sources = new Map<string, number>();
  if (kept < LEAST / 3) return false;
  for (const slot of old) for (const [name, n] of slot.sources) sources.set(name, (sources.get(name) ?? 0) + n);
  return sum(old, slot => slot.silent.size) >= MOST * kept && Math.max(...sources.values()) >= MOST * sum(old, slot => slot.opened);
}
const sum = (slots: Slot[], of: (slot: Slot) => number) => slots.reduce((all, slot) => all + of(slot), 0);
/** Something more was heard of a visit, so somebody is there. */
export function wentOn(siteId: string, sessionId: string): void { for (const slot of own().sites.get(siteId)?.slots ?? []) if (slot.silent.delete(sessionId)) return; }

/** Whether a group of addresses may begin one more visit. Those of whom nobody said an address are not one group. */
export function mayOpen(siteId: string, address: string, at: Date): boolean {
  if (address === NOWHERE) return true;
  const { groups } = own(), key = `${siteId} ${addressGroup(address)}`, now = at.getTime(), known = groups.get(key);
  if (known && known.until > now) return ++known.opened <= GROUP;
  groups.delete(key); groups.set(key, { opened: 1, until: now + WINDOW });
  if (groups.size > GROUPS) groups.delete(groups.keys().next().value!);
  return true;
}

/**
 * What the shield does with a message of a page: `again` asks for it once more, `drop` takes no notice of it. `g` says that
 * somebody has looked at the page by now. An app has no page that somebody could look at.
 */
export function heldBack(site: Site, hit: BrowserHit, headers: Headers, app: boolean, at: Date): "again" | "drop" | null {
  if (app || !shieldOn(site, at)) return null;
  const isPage = hit.n === "$pageview", junk = (!headers.get("accept-language") && !passedOn(headers)) || (typeof hit.w === "number" && !(hit.w > 0 && hit.w <= 20_000)), count = (n: number) => { if (isPage) { skip(site.id, RUSH, at, n); watched(site.id, at.getTime()).slots[0].held += n; } };
  if (!hit.g) { count(1); return "again"; }
  if (!junk && hit.g === 1) count(-1);
  if (junk && hit.g !== 1) count(1);
  return junk ? "drop" : null;
}
/** Somebody began too many visits, so this one is not counted. */
export const countHeld = (siteId: string, at: Date): void => skip(siteId, RUSH, at);

/** Whether a rush goes on and the shield would end before the next look. */
export const goesOn = (site: Site, at: Date): boolean => site.shield === "auto" && !!site.shield_until && site.shield_until > at && site.shield_until.getTime() - at.getTime() < (HOURS - 1) * HOUR
  && sum(own().sites.get(site.id)?.slots ?? [], slot => (slot.at > at.getTime() - WINDOW ? slot.held : 0)) > rushFrom(site, at.getTime());

/** Switches it on for a rush, or prolongs it. Several processes can notice the same one, and the first of them says so. */
export async function raiseShield(site: Pick<Site, "id">, at: Date): Promise<void> {
  const rows = await sql<{ fresh: boolean }>(`update frondsight.sites s set shield_since = case when old.runs then s.shield_since else $2 end, shield_until = $2::timestamptz + interval '${HOURS} hours'
    from (select id, coalesce(shield_until > $2, false) as runs from frondsight.sites where id = $1 for no key update) old where s.id = old.id and s.shield = 'auto' and s.closed_at is null returning not old.runs as fresh`, [site.id, at]);
  forgetSite(site.id);
  if (rows[0]?.fresh) await runSoon("shield", site.id);
}

/** Turns the switch. When the shield was on until now, it says so for another day, with the way to remove what came before. */
export async function setShield(siteId: string, mode: Mode, at = new Date()): Promise<void> {
  const runs = "(shield = 'on' or (shield = 'auto' and coalesce(shield_until > $3, false)))";
  await sql(`update frondsight.sites set shield = $2, shield_since = case when $2 = 'on' and not ${runs} then $3 else shield_since end,
    shield_until = case when $2 = 'on' then null when $2 = shield then shield_until when ${runs} then $3 else shield_until end where id = $1`, [siteId, mode, at]);
  forgetSite(siteId);
}

/** For the line on the overview and in the settings. */
// What was held back is kept by the day, so it is said by the day.
export function sayShield({ mode, on, since, until, held }: ShieldNow, timeZone: string, now = new Date()): string {
  const at = (time: Date) => (Math.abs(time.getTime() - now.getTime()) < 20 * HOUR ? clock(time, timeZone) : dateTime(time, timeZone)), rest = held ? ` ${several(held, "page view")} ${held === 1 ? "was" : "were"} held back ${since && date(since, "UTC") !== date(now, "UTC") ? `since ${date(since, "UTC")}` : "today"}.` : "";
  return `Spam protection ${!on ? `was on until ${at(until!)}` : mode === "on" ? `is on since ${at(since!)}` : `is on until ${at(until!)}`}.${rest}`;
}
export interface ShieldNow { mode: Mode; on: boolean; since: Date | null; until: Date | null; /** Page views that were held back on the days since then. */ held: number }
/** How it stands, for the pages. Null when there is nothing to tell: it is off and has been for a day. */
export async function shieldNow(site: Site, at = new Date()): Promise<ShieldNow | null> {
  const on = shieldOn(site, at), { shield: mode, shield_since: since, shield_until: until } = site;
  if (!since || (!on && !(until && until.getTime() > at.getTime() - 24 * HOUR))) return null;
  const [{ held }] = await sql<{ held: number }>("select greatest(coalesce(sum(hits), 0), 0)::float8 as held from frondsight.skipped where site_id = $1 and why = $2 and day >= ($3::timestamptz at time zone 'UTC')::date", [site.id, RUSH, since]);
  return { mode, on, since, until: mode === "on" ? null : until, held };
}

/** What ten minutes usually bring, for each hour of a week in UTC: the middle of the last four weeks, so one rush in them changes nothing. Null for a site of less than a week. */
export function usualOf(hours: { hour: number; n: number }[], weeks: number, end: number): number[] | null {
  if (weeks < 1) return null;
  const by = new Map(hours.map(({ hour, n }) => [hour, n])), usual = new Array<number>(168);
  for (let back = 1; back <= 168; back++) {
    const all = Array.from({ length: weeks }, (_, week) => by.get(end - back - week * 168) ?? 0).sort((a, b) => a - b), middle = (all[(weeks - 1) >> 1] + all[weeks >> 1]) / 2;
    usual[(end - back) % 168] = Math.round(middle / 6 * 10) / 10;
  }
  return usual;
}
