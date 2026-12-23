import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { readAim } from "../aim.ts";
import type { Color } from "../colors.ts";
import { sha256 } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { cleanName, cleanText, looksPersonal, scrubPath } from "../ingest/privacy.ts";
import type { Step } from "../query/conditions.ts";
import { parseFunnel, type FunnelDraft } from "../query/funnels.ts";
import { isoDate, localMidnight } from "../query/range.ts";
import { countryCode } from "./clean.ts";
import { askDatafast, datafast, FIRST, NO_ID, tagLine, tagsOf, within } from "./datafast.ts";
import { originFrom, type Came } from "./origins.ts";
import { countOf, isPause, listIn, Pause, plainly, type Asking, type Given } from "./reader.ts";
import { isDay, moveDay } from "./rows.ts";

/**
 * What else comes along from DataFast with the same key: where customers came from, and how the website was set up. All of it is
 * given back as data, and whoever takes it over stores it the way a person would have. Like the reader of the numbers it was
 * written from their documents alone.
 */
const asking = (site: Site, now: Date, signal?: AbortSignal): Asking => ({ timezone: site.timezone, now, signal, memory: new Map() });

/* Where customers came from */

/** What stands for a visitor of DataFast here. Their id is not kept, and nobody can turn this back into it. */
export const visitorKey = (id: unknown): string | null => (typeof id === "string" && /^[\w-]{8,128}$/.test(id.trim()) ? sha256(id.trim()) : null);
/** The same out of what a shop wrote on a payment for DataFast: `metadata` at Stripe, Polar and Dodo, `custom_data` at Paddle and Lemon Squeezy. Null when there is nothing. */
export const visitorIn = (metadata: unknown): string | null => visitorKey((metadata as { datafast_visitor_id?: unknown } | null | undefined)?.datafast_visitor_id);

export interface CustomersRead { rows: Came[]; /** Where it goes on. Without it these were the last ones. */ cursor?: unknown; /** How many of them it has been through, and how many there are. */ done: number; of: number }
/**
 * First everybody who was there up to yesterday, because nothing in that list moves any more while it is read, and then whoever
 * was there since. Who is in both comes twice, and the first time counts.
 */
interface Place { last: string; offset: number; since?: true; head?: string; of?: number }
const placeIn = (cursor: unknown): Place | null => { const place = cursor as Place | null | undefined; return place && isDay(place.last) && Number.isInteger(place.offset) && place.offset >= 0 ? place : null; };
const AT_ONCE = 250, ENOUGH = 100_000;

/** Of a visitor of theirs only this is kept. Country, city, browser and the page they were on end here. */
function cameFrom(row: any, { timezone, now }: Asking): Came | null {
  const who = visitorKey(row?.visitorId), seen = typeof row?.visitorFirstSeenAt === "string" ? Date.parse(row.visitorFirstSeenAt) : NaN, first = seen > 0 && seen <= now.getTime() ? isoDate(new Date(seen), timezone) : null;
  const origin = originFrom({ referrer: row?.acquisition?.referrer, ...tagLine(tagsOf(row?.acquisition)) });
  return who && (first || origin) ? { who, first, origin } : null;
}
/** One question for customers. Null when DataFast does not understand it. */
export async function customersStep(key: string, at: Asking, cursor?: unknown): Promise<CustomersRead | null> {
  const today = isoDate(at.now, at.timezone), place: Place = placeIn(cursor) ?? { last: moveDay(today, -1), offset: 0 }, { last, offset, since } = place;
  const said = await askDatafast(key, "/visitors", { isCustomer: "true", ...within(since ? { first: moveDay(last, 1), last: today } : { first: FIRST, last }, at.timezone), limit: AT_ONCE, offset }, at, { doubtful: true });
  if (!said) return null;
  const rows = listIn(said.data), { total, hasMore } = said.pagination ?? {}, head = visitorKey(rows[0]?.visitorId) ?? "", next = offset + rows.length;
  // The same page once more would never come to an end.
  const more = rows.length > 0 && next < ENOUGH && !(offset && head === place.head) && (typeof hasMore === "boolean" ? hasMore : typeof total === "number" ? next < total : rows.length >= AT_ONCE);
  const of = since ? countOf(place.of) : Math.max(countOf(total), next), after: Place | null = more ? { last, offset: next, head, of, ...(since ? { since } : {}) } : since ? null : { last, offset: 0, since: true, of };
  return { rows: rows.flatMap(row => cameFrom(row, at) ?? []), done: since ? of : next, of, ...(after ? { cursor: after } : {}) };
}
/**
 * The customers of DataFast for a page that somebody looks at, as many as fit into `forMs`. It is called again with the `cursor` of
 * the answer until there is none. In the background `startReading` with `customers` does the same.
 */
export async function customersOf(site: Site, given: Given, cursor?: unknown, { forMs = 10_000, now = new Date(), signal }: { forMs?: number; now?: Date; signal?: AbortSignal } = {}): Promise<CustomersRead> {
  const key = datafast.keyOf(given), at = asking(site, now, signal), until = performance.now() + forMs, rows: Came[] = [];
  let step: CustomersRead | null = null;
  do {
    let next: CustomersRead | null;
    try { next = await customersStep(key, at, step?.cursor ?? cursor); } catch (error) { if (rows.length && isPause(error)) break; throw plainly(error, "datafast"); }
    if (!next) throw new Error("DataFast did not understand the question for its customers.");
    rows.push(...next.rows); step = next;
  } while (step.cursor && performance.now() < until);
  return { ...step!, rows };
}

/* The set-up */

/** One part of it. `why` is the sentence for what is missing, and then `found` can still hold the rest. */
export interface Part<T> { found: T | null; why: string | null }
export interface Settings {
  timezone: string | null; currency: string | null; /** For `sites.aim`. */ aim: string | null; /** Whether renewals count as revenue. False is "Without renewals". */ renewals: boolean | null;
  /** For `leave_out`, in the form of `sites.left_out`. */ leftOut: { paths: string[]; addresses: string[]; countries: string[]; hosts: string[] }; /** What is left out there and cannot be said here, as it was written. */ unread: string[];
}
/** An event with a name, a note or a colour of its own, for `name_event` and `hide_event`. */
export interface NamedEvent { event: string; title: string | null; note: string | null; color: Color | null; hidden: boolean }
/** For `save_funnel`, or the reason why it cannot be taken over. */
export interface MovedFunnel { name: string; draft: FunnelDraft | null; why: string | null }
/** For `add_note`. The key makes sure that none comes twice. */
export interface MovedNote { key: string; text: string; /** A note about a day has this. */ day?: string; /** And one about a moment has this. */ at?: string }
export interface SetUp {
  /** Everything but `customers` and a part of the settings wants the id of the website, and nobody has given it. */ needsId: boolean;
  settings: Part<Settings>; events: Part<NamedEvent[]>; funnels: Part<MovedFunnel[]>; notes: Part<{ notes: MovedNote[]; /** So many hold a number of somebody, or cannot be read. */ left: number }>; /** How many customers there are. */ customers: Part<number>;
}

/** A line of words that people wrote for each other. */
function wordsIn(value: unknown, most: number, guard: boolean): string | null {
  const text = typeof value === "string" ? cleanText(cleanText(value, 4_000).replace(/\s+/g, " ").trim(), most).trim() : "";
  return text && !(guard && looksPersonal(text)) ? text : null;
}
const isZone = (text: string) => { try { new Intl.DateTimeFormat("en", { timeZone: text }); return true; } catch { return false; } };
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

const HUES: [below: number, color: Color][] = [[15, "red"], [40, "orange"], [65, "yellow"], [155, "green"], [195, "teal"], [250, "blue"], [290, "purple"], [345, "pink"], [361, "red"]];
/** The one of our eight colours that comes nearest to one of theirs. A grey is none of them. */
export function colorNear(hex: unknown): Color | null {
  const [, ...parts] = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(String(hex ?? "").trim()) ?? [], [r, g, b] = parts.map(part => parseInt(part, 16) / 255), most = Math.max(r, g, b), range = most - Math.min(r, g, b);
  if (!parts.length || range < .08) return null;
  const hue = ((most === r ? (g - b) / range : most === g ? 2 + (b - r) / range : 4 + (r - g) / range) * 60 + 360) % 360;
  return HUES.find(([below]) => hue < below)![1];
}

/** Pages are kept without the ids in them, so one single page with an id is nothing that can be asked for here. */
const pageIn = (text: string): string | null => { const path = scrubPath(text); return /:(?:id|redacted)\b/.test(path) && !/:(?:id|redacted)\b/.test(text) ? null : path; };
/** A path or a pattern of one. What would leave everybody out was never meant. */
function pathIn(text: string): string | null {
  const path = pageIn(text), stars = (path ?? "").split("*").length - 1;
  return !path || stars > 5 || path.length > 200 || (stars && /^\/?\**$/.test(path)) ? null : path;
}
function addressIn(text: string): string | null {
  const [address, bits, ...rest] = text.toLowerCase().split("/"), kind = isIP(address);
  return !kind || rest.length || (bits !== undefined && !(/^\d{1,3}$/.test(bits) && +bits >= 1 && +bits <= (kind === 4 ? 32 : 128))) ? null : text.toLowerCase();
}
function hostIn(text: string): string | null {
  const host = domainToASCII(text.toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "").replace(/^www\./, ""));
  return /^(?:[a-z\d-]+\.)*[a-z\d-]+$/.test(host) && host.length <= 200 ? host : null;
}
const LISTS = { paths: ["excludedPaths", pathIn], addresses: ["excludedIps", addressIn], countries: ["excludedCountries", countryCode], hosts: ["excludedHostnames", hostIn] } as const;

/** The main figure is a goal, or money, and money is all of it or what comes back every month. */
function aimIn(kpi: unknown, metric: unknown, signup: string): string | null {
  const money = (word: unknown) => (word === "mrr" ? "recurring" : word === "revenue" ? "revenue" : null), word = String(kpi ?? "").trim().toLowerCase(), event = cleanName(kpi);
  if (!word || money(word)) return word === "mrr" ? "recurring" : money(String(metric ?? "").trim().toLowerCase()) ?? money(word);
  return event === signup ? "signups" : readAim(event && `event:${event}`);
}
function settingsIn(one: any, site: Site): Settings {
  const zone = String(one?.timezone ?? "").trim(), currency = String(one?.currency ?? "").trim().toUpperCase(), unread: string[] = [];
  const leftOut = Object.fromEntries(Object.entries(LISTS).map(([name, [theirs, read]]) => [name, [...new Set(listIn(one?.[theirs]).filter(text => typeof text === "string" && text.trim()).slice(0, 200).flatMap((text: string) => { const ours = read(text.trim()); if (!ours) unread.push(cleanText(text.trim(), 100)); return ours ?? []; }))]])) as Settings["leftOut"];
  return {
    timezone: zone && isZone(zone) ? zone : null, currency: CURRENCIES.has(currency) ? currency : null,
    aim: aimIn(one?.kpi, one?.revenueMetric, site.signup_event),
    renewals: typeof one?.includeRenewalRevenue === "boolean" ? one.includeRenewalRevenue : null, leftOut, unread: unread.slice(0, 20),
  };
}

function namedIn(row: any, guard: boolean): NamedEvent[] {
  const event = cleanName(row?.goalName ?? row?.name), title = wordsIn(row?.displayName, 80, guard), note = wordsIn(row?.description, 300, guard), color = colorNear(row?.color), hidden = row?.hidden === true;
  const own = title === event ? null : title;
  return event && (own || note || color || hidden) ? [{ event, title: own, note, color, hidden }] : [];
}

/** What a step can say once `lib/query/conditions.ts` knows it: how a page is compared, on which host, and that something did not happen. */
interface Wanted extends Step { match?: "not" | "has" | "ends"; host?: string; absent?: true }
const below = (text: string): string | null => { const page = pageIn(text || "/"); return page && (page === "/" ? "/*" : text.endsWith("/") ? `${page}/*` : `${page}*`); };
const NO_PAGE = "is about one page with an id, and ids of pages are not kept here", SOMEBODY = "names somebody";
/** A step in our words, or how the sentence goes on that says why there is none. */
function stepIn(one: any): Wanted | string {
  const absent = one?.goalCompletionType === "not_completed" ? { absent: true as const } : {}, url = String(one?.url ?? "").trim(), said = one?.urlMatchType || "equals";
  if (one?.type === "goal") { const event = cleanName(one.goalName); return event ? { event, ...absent } : "names no goal"; }
  if (!url) return "names no page";
  const given = String(one.hostname ?? "").trim(), host = given && hostIn(given), more = { ...(host ? { host } : {}), ...absent }, word = cleanText(url, 200), way = said === "equals" && url.includes("*") ? "wildcard" : said;
  if (given && !host) return "is about a host that cannot be read";
  const on = (page: string | null, match?: Wanted["match"]): Wanted | string => (page ? { page, ...(match ? { match } : {}), ...more } : NO_PAGE), some = (page: string, match: Wanted["match"]) => (looksPersonal(page) ? SOMEBODY : on(page, match));
  if (way === "equals") return on(pageIn(url));
  if (way === "not_equals") return on(pageIn(url), "not");
  if (way === "starts_with") return on(below(url));
  if (way === "contains") return some(word, "has");
  if (way === "ends_with") return some(word, "ends");
  if (way !== "wildcard") return `compares its page with "${wordsIn(String(way).replaceAll("_", " "), 30, true) ?? "?"}", and a step here cannot say that`;
  const [, before, inside, after] = /^(\*?)([^*]*)(\*?)$/.exec(word) ?? [];
  if (inside === undefined) return "has a * in the middle of its page, and a step here cannot say that";
  return !inside ? on("/*") : !before ? on(after ? below(inside) : pageIn(inside)) : some(inside, after ? "has" : "ends");
}
const LOST: [name: "match" | "page" | "host" | "absent", words: (step: Wanted) => string][] = [
  ["match", ({ match, page }) => `is about pages that ${match === "not" ? "are not" : match === "has" ? "contain" : "end with"} "${page}"`], ["page", ({ page }) => `is about pages with "${page}"`],
  ["host", ({ host }) => `is about ${host} alone`], ["absent", () => "is about something that did not happen"],
];
/** `parse` is what saves a funnel. Whatever it leaves out of a step cannot be said here, and without it the funnel would count something else. */
function funnelIn(row: any, guard: boolean, parse: (input: unknown) => FunnelDraft): MovedFunnel {
  const name = wordsIn(row?.name, 80, guard) ?? "A funnel without a name", not = (why: string): MovedFunnel => ({ name, draft: null, why }), steps: Wanted[] = [], titled = (i: number) => steps[i]?.label ?? `Step ${i + 1}`;
  for (const [i, one] of listIn(row?.steps).entries()) {
    const label = wordsIn(one?.name, 60, guard), step = stepIn(one);
    if (typeof step === "string") return not(`"${label ?? `Step ${i + 1}`}" ${step}.`);
    if (step.absent && !i) return not("It begins with something that did not happen, and a funnel here begins with something that did.");
    steps.push({ ...step, ...(label ? { label } : {}) });
  }
  let draft: FunnelDraft;
  // They give a visitor all the time there is. Here somebody without an account is another one on another day.
  const account = steps.some(({ event }) => event);
  try { draft = parse({ name, entity: account ? "mixed" : "visitor", ordering: "sequential", window_hours: account ? 720 : 24, steps }); } catch (error) { return not((error as Error).message); }
  for (const [i, step] of steps.entries()) { const lost = LOST.find(([part]) => step[part] !== undefined && (draft.steps[i] as Wanted | undefined)?.[part] !== step[part]); if (lost) return not(`"${titled(i)}" ${lost[1](step)}, and a step here cannot say that.`); }
  return { name, draft, why: null };
}

/** A note from midnight over there belongs to the whole day, because that is how one without a time comes back. */
function noteIn(row: any, zone: string, guard: boolean, now: Date): MovedNote | null {
  const moment = typeof row?.timestamp === "string" ? Date.parse(row.timestamp) : NaN, given = guard && typeof row?.text === "string" ? row.text.slice(0, 600).replace(/\S*@\S*/g, "…") : row?.text, text = wordsIn(given, 500, guard);
  if (!text || !(moment > Date.UTC(2000, 0, 2) && moment < now.getTime() + 365 * 86_400_000)) return null;
  const at = new Date(moment), day = isoDate(at, zone), [year, month, date] = day.split("-").map(Number), id = String(row.id ?? "");
  return { key: `datafast:${/^[\w-]{1,100}$/.test(id) ? id : sha256(`${moment} ${text}`).slice(0, 40)}`, text, ...(localMidnight(year, month, date, zone).getTime() === moment ? { day } : { at: at.toISOString() }) };
}
/** A site holds so many notes, and the newest ones come first. */
const MOST_NOTES = 5_000, NOTES_AT_ONCE = 1_000;

/**
 * How the website was set up at DataFast, for a page that shows each part with a tick before anything of it is taken over. Every
 * part is asked for by itself, so a right that the key does not have costs only that one. `parse` is what `save_funnel` reads a
 * funnel with.
 */
export async function setUpOf(site: Site, given: Given, { now = new Date(), signal, parse = parseFunnel }: { now?: Date; signal?: AbortSignal; parse?: (input: unknown) => FunnelDraft } = {}): Promise<SetUp> {
  const key = datafast.keyOf(given), { website } = JSON.parse(key) as Given, at = asking(site, now, signal), today = isoDate(now, site.timezone), guard = site.privacy_guard;
  if (datafast.isOpen(key)) throw new Error("This key is good for several websites. Choose one of them first.");
  const part = async <T>(work: () => Promise<T>): Promise<Part<T>> => { try { return { found: await work(), why: null }; } catch (error) { if (!isPause(error)) throw error; return { found: null, why: plainly(error, "datafast").message }; } };
  const ask = async (path: string, what: string, right: string, params: Record<string, string | number> = {}) => { if (!website) throw new Pause(NO_ID); return askDatafast(key, `/admin/websites/${website}${path}`, params, at, { what, right }); };
  const whole = (said: Record<string, any>) => settingsIn(listIn(said.data)[0] ?? said.data, site);

  let settings = await part(async () => whole(await ask("", "settings", "settings:read")));
  // Every key may know the time zone, the currency and the main figure.
  if (!settings.found) settings = { found: (await part(async () => whole(await askDatafast(key, "/analytics/metadata", {}, at)))).found, why: settings.why };
  const zone = settings.found?.timezone ?? site.timezone;
  const [events, funnels, notes, customers] = await Promise.all([
    part(async () => {
      let rows: any[];
      try { rows = listIn((await ask("/goals/customizations", "goals", "goals:read")).data); }
      // Their list of rights has no goals:read. The goals themselves say the same, and that takes another right.
      catch (error) { if (!isPause(error)) throw error; const other = await part(() => ask("/goals", "goals", "settings:read")); if (!other.found) throw error; rows = listIn(other.found.data); }
      const found = new Map<string, NamedEvent>();
      for (const one of rows.flatMap(row => namedIn(row, guard))) if (!found.has(one.event)) found.set(one.event, one);
      return [...found.values()].slice(0, 500);
    }),
    part(async () => listIn((await ask("/funnels", "funnels", "funnels:read")).data).filter(row => row?.isActive !== false).slice(0, 100).map(row => funnelIn(row, guard, parse))),
    part(async () => {
      const found = new Map<string, MovedNote>();
      let left = 0;
      // Without days only the last thirty come.
      for (let offset = 0; offset < MOST_NOTES;) {
        const { data, pagination } = await ask("/notes", "notes", "notes:read", { ...within({ first: FIRST, last: today }, site.timezone), limit: NOTES_AT_ONCE, offset, order: "desc" }), rows = listIn(data), before = found.size + left;
        for (const row of rows) { const note = noteIn(row, zone, guard, now); if (!note) left++; else if (!found.has(note.key)) found.set(note.key, note); }
        offset += rows.length;
        if (!rows.length || found.size + left === before || !(typeof pagination?.hasMore === "boolean" ? pagination.hasMore : typeof pagination?.total === "number" ? offset < pagination.total : rows.length >= NOTES_AT_ONCE)) break;
      }
      return { notes: [...found.values()].slice(0, MOST_NOTES), left };
    }),
    part(async () => {
      const count = async (limit: number) => { const { data, pagination } = await askDatafast(key, "/visitors", { isCustomer: "true", ...within({ first: FIRST, last: today }, site.timezone), limit, offset: 0 }, at); return { total: pagination?.total, rows: listIn(data).length }; }, { total, rows } = await count(1);
      return typeof total === "number" ? countOf(total) : rows && (await count(AT_ONCE)).rows;
    }),
  ]);
  return { needsId: !website, settings, events, funnels, notes, customers };
}
