import { one } from "../core/db.ts";
import { decrypt, encrypt } from "../core/secret.ts";
import type { Site } from "../core/sites.ts";
import { hostAllowed } from "../ingest/origin.ts";
import { printable } from "../operator-notes.ts";
import { datafast } from "./datafast.ts";
import { google } from "./google.ts";
import type { Look } from "./look.ts";
import { customersStep } from "./moving.ts";
import { isPause, Pause, plainly, type Asking, type Choice, type Given, type Read, type Reader } from "./reader.ts";
import { SOURCES, type Days, type Source } from "./rows.ts";
import { beginImport, daysOf, finishImport, giveKey, keepAnswer, keepCustomers, noteTrouble, settleDays, takeBack, type KeepCustomers, type Progress, type Stored } from "./store.ts";

/**
 * Imports from a tool that is asked with the customer's own key: what a page shows before anything is stored, and the reading
 * itself, which goes on in the background when the page is closed. The key is sealed while it is needed, and gone afterwards.
 */
export const READERS = { datafast, google } as const satisfies Partial<Record<Source, Reader>>;
export type ByKey = keyof typeof READERS;
export const isByKey = (value: unknown): value is ByKey => typeof value === "string" && Object.hasOwn(READERS, value);

const asking = (site: Site, now: Date, signal?: AbortSignal): Asking => ({ timezone: site.timezone, now, signal, memory: new Map() });

export type Found = { /** The key is good for several websites, and one has to be chosen. `text` says why the list is empty. */ choices: Choice[]; text: string | null } | { look: Look };
/** What there is over there, before anything is stored. It takes up to half a minute, and throws a sentence for the page. */
export async function lookByKey(site: Site, source: ByKey, given: Given, { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {}): Promise<Found> {
  const reader: Reader = READERS[source], key = reader.keyOf(given), at = asking(site, now, signal);
  if (reader.isOpen(key)) {
    try { const choices = await reader.choices(key, at); return { choices, text: choices.length ? null : `This key opens no ${source === "google" ? "property" : "website"} yet.` }; }
    // Whoever does not want to give this right as well types the number.
    catch (error) { if (isPause(error) && error.minutes === null) return { choices: [], text: error.message }; throw plainly(error, source); }
  }
  let look: Look;
  try { look = await reader.look(key, at); } catch (error) { throw plainly(error, source); }
  const elsewhere = look.name?.includes(".") && site.hostnames.length > 0 && !hostAllowed(site, look.name);
  return { look: elsewhere ? { ...look, notes: [`This is ${look.name} over there, and that is no host of this site. Check that it is the right one.`, ...(look.notes ?? [])] } : look };
}

/** From an address or a form nobody knows, so a mark is only taken when it looks like one. */
const isMark = (value: unknown): value is string => typeof value === "string" && /^[\w.-]{1,140}$/.test(value);
/**
 * Seals the key and lets the background work begin. `days` and `take` are the ones of the plan that the page showed, `mark` and
 * `timezone` those of the look. With `customers` it asks DataFast first where they came from, and `importChore` has to know who
 * stores that.
 */
export async function startReading(site: Site, { source, given, days, mark, timezone, take, by, customers }: { source: ByKey; given: Given; days: Days; mark: string; timezone?: string | null; take?: number[]; by?: string | null; customers?: boolean }, now = new Date()): Promise<{ id: number; days: Days }> {
  const reader: Reader = READERS[source], key = reader.keyOf(given);
  if (reader.isOpen(key) || !isMark(mark) || !mark.startsWith(`${source}.`)) throw new Error("Look at what there is first, and then bring it in.");
  const { id, days: mine } = await beginImport(site, { source, days, mark, timezone, take, by, secret: encrypt(key), state: { name: mark.slice(source.length + 1), ...(customers && source === "datafast" ? { customers: {} } : {}) } }, now);
  return { id, days: mine };
}
/** Another key for an import that has stopped, because the first one was deleted or had too few rights. It has to be for the same website. */
export async function newKey(site: Site, id: number, given: Given, { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {}): Promise<void> {
  const there = await stored(site, id), source = there?.source;
  if (!there || !isByKey(source) || there.ready || !there.secret_enc) throw new Error("This import needs no key any more. Load the page again.");
  const reader: Reader = READERS[source], old = decrypt(there.secret_enc), website = given.website || (source === "google" ? there.state.mark?.slice(source.length + 1) : old ? (JSON.parse(old) as Given).website : undefined), key = reader.keyOf({ ...given, website });
  if (reader.isOpen(key)) throw new Error("This key is good for several websites. Give the id of the one that this import is about as well.");
  let mark: string;
  try { mark = await reader.markOf(key, asking(site, now, signal)); } catch (error) { throw plainly(error, source); }
  if (mark !== there.state.mark) throw new Error("This key is for another website than the one that this import is about.");
  await giveKey(site, id, encrypt(key));
}

const stored = (site: Site, id: number) => one<Stored>("select * from frondsight.imports where id = $1 and site_id = $2 and source <> 'own'", [id, site.id]);
/** So many times in a row it waits by itself, which is about four days. After that somebody has to look at it. */
const TRIES = 20, LONGEST = 6 * 60;
/** What became of an import: all of it counts, it waits by itself, somebody has to do something, there is more to do at once, or it is gone. */
export type Outcome = "ready" | "waiting" | "stopped" | "more" | "gone";

/**
 * Goes on with an import for a while, wherever it is: reads with a key, makes the last sums, or takes it back. Two that do so at
 * the same moment ask twice, and only one of them stores what it heard. It holds no connection to the database while it asks.
 */
export async function goOn(site: Site, id: number, { forMs = 15_000, clock = () => new Date(), signal, keep }: { forMs?: number; clock?: () => Date; signal?: AbortSignal; /** Stores customers that come along. */ keep?: KeepCustomers } = {}): Promise<Outcome> {
  const until = performance.now() + forMs, left = () => Math.max(0, until - performance.now()), at = asking(site, clock(), signal);
  for (;;) {
    const there = await stored(site, id);
    if (!there) return "gone";
    if (there.state.leaving) return (await takeBack(site, id, { forMs: left() })) ? "gone" : "more";
    if (there.ready) return "ready";
    if (there.state.all !== undefined) return (await finishImport(site, id, { forMs: left(), now: clock() })).ready ? "ready" : "more";
    // Its pieces come from a page, so there is nothing to ask.
    if (!there.secret_enc || !isByKey(there.source)) return "waiting";
    if (there.state.wait) { if (Date.parse(there.state.wait) > clock().getTime()) return "waiting"; } else if (there.error) return "stopped";
    const key = decrypt(there.secret_enc), stop = async (text: string | null, wait?: Date): Promise<Outcome> => { await noteTrouble(site, id, text, wait, clock()); return wait ? "waiting" : "stopped"; };
    if (key === null) return stop("The key of this import cannot be read any more, because APP_SECRET of this server has changed. Paste the key once more.");
    try {
      if (there.state.customers) {
        if (!keep) throw new Error("Customers come along with this import, and nobody has said who stores them");
        const step = await customersStep(key, at, there.state.customers.at);
        await keepCustomers(site, id, step?.rows ?? [], step?.cursor, { from: there.state.step ?? 0, keep, note: step ? undefined : `${SOURCES[there.source]} did not understand the question for your customers, so where they came from is missing.` });
        if (signal?.aborted || !left()) return "more";
        continue;
      }
      const { lines, cursor, done, of, whole, open, drop, full, notes = [] }: Read = await (READERS[there.source] as Reader).next(key, { ...at, days: daysOf(there), cursor: there.state.cursor ?? null, until });
      const state: Progress = { cursor, done, of, ...(whole ? { whole, open: open ?? [] } : {}), ...(notes.length ? { notes: [...new Set([...(there.state.notes ?? []), ...notes])].slice(0, 30) } : {}) };
      if (await keepAnswer(site, id, lines, state, { from: there.state.step ?? 0, drop }) && full) await settleDays(site, id, ...full);
    } catch (caught) {
      // Our own time is up, so nobody over there did anything wrong.
      if (signal?.aborted) return "more";
      // A mistake of ours, or an answer that nobody thought of. The page says that it stands still, and the log says why.
      if (!isPause(caught)) console.error(`[frondsight] import ${id}: ${printable(String((caught as Error)?.stack ?? caught)).slice(0, 1_000)}`);
      const error = isPause(caught) ? caught : new Pause("Something went wrong here while reading. It is tried again by itself.", 15, true), tries = there.state.tries ?? 0, minutes = error.minutes === null || (error.grows && tries >= TRIES) ? null : error.grows ? Math.min(LONGEST, error.minutes * 2 ** tries) : error.minutes;
      return stop(error.message || null, minutes === null ? undefined : new Date(clock().getTime() + minutes * 60_000));
    }
    if (signal?.aborted || !left()) return "more";
  }
}
