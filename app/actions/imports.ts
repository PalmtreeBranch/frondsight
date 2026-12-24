"use server";
import { refresh } from "next/cache";
import { openSite, refusedText } from "@/lib/auth/access.ts";
import { can } from "@/lib/auth/roles.ts";
import { runSoon } from "@/lib/chores/soon.ts";
import { isByKey, lookByKey, newKey, startReading, type Found } from "@/lib/history/keys.ts";
import { isDay, type Days } from "@/lib/history/rows.ts";
import { beginImport, countAsIs, finishImport, takeBack, tryAgain, type Finish } from "@/lib/history/store.ts";
import { run, word } from "./run.ts";

/** The numbers that another tool counted before. A file is read in the browser, which sends sums by day in pieces, and a tool with a key is read in the background. */

export interface Wanted { /** Of the plan that the page showed. */ days: Days; mark: string; /** The imports that give way. */ take?: number[] }
/** Anybody can post anything here, so nothing of it is believed. */
function chosen(wanted: Wanted) {
  const days: unknown = wanted?.days, mark = word(wanted?.mark, 160), take: unknown = wanted?.take;
  if (!Array.isArray(days) || !days.length || days.length > 2_000 || !days.every(pair => Array.isArray(pair) && isDay(pair[0]) && isDay(pair[1]) && pair[0] <= pair[1]) || !/^[\w.-]{1,140}$/.test(mark)) throw new Error("Look at what there is first, and then bring it in.");
  return { days: days.map(([first, last]) => [first, last]) as Days, mark, take: (Array.isArray(take) ? take : []).slice(0, 100).filter(id => Number.isSafeInteger(id)) as number[] };
}
/** The number of an import. One that nobody could have is as unknown as one that is gone. */
const numbered = (value: unknown) => { const id = Number(value); return Number.isSafeInteger(id) && id > 0 && id < 2 ** 31 ? id : 0; };
const givenOf = (key: unknown, website: unknown) => ({ key: word(key, 64 * 1024 + 1), website: word(website, 200) });
const byKey = (source: unknown) => { if (!isByKey(source)) throw new Error("Choose the tool that your numbers come from."); return source; };
const FILES = ["plausible", "umami", "csv"] as const;

/** Makes room for a file, and says which pieces of it are there already. */
export const beginUpload = async (siteId: string, source: string, wanted: Wanted) => run<{ id: number; days: Days; pieces: number[] }>(async () => {
  const { member, site } = await openSite(siteId, "share"), tool = FILES.find(name => name === source);
  if (!tool) throw new Error("Choose the tool that your numbers come from.");
  return beginImport(site, { source: tool, ...chosen(wanted), by: member.id });
});
/** Adds up what has arrived, and says how far it is. The page asks again until it is ready. When it is closed before that, the background goes on. */
export const finishUpload = async (siteId: string, id: number, pieces: number) => run<{ end: Finish }>(async () => {
  const { site } = await openSite(siteId, "share");
  if (!Number.isInteger(pieces) || pieces < 1 || pieces > 20_000) throw new Error("This file has no number of pieces.");
  const end = await finishImport(site, numbered(id), { pieces, forMs: 8_000 });
  if (end.ready) refresh();
  return { end };
});

/** What there is over there, before anything is stored. It can take half a minute. */
export const lookAtTool = async (siteId: string, source: string, key: string, website: string) => run<{ found: Found }>(async () => { const { site } = await openSite(siteId, "share"); return { found: await lookByKey(site, byKey(source), givenOf(key, website)) }; });
/** Seals the key and has the numbers read in the background. */
export const readTool = async (siteId: string, source: string, key: string, website: string, wanted: Wanted, timezone?: string) => run(async () => {
  const { member, site } = await openSite(siteId, "share");
  await startReading(site, { source: byKey(source), given: givenOf(key, website), ...chosen(wanted), timezone: word(timezone, 60) || null, by: member.id });
  await runSoon("imports", site.id); refresh();
});

/** One that has stopped goes on, with another key when there is one. */
export const goOnImport = async (siteId: string, id: number, key?: string, website?: string) => run(async () => {
  const { site } = await openSite(siteId, "share"), number = numbered(id);
  if (word(key, 10)) await newKey(site, number, givenOf(key, website)); else await tryAgain(site, number);
  await runSoon("imports", site.id); refresh();
});
/** Lets an import count with the days that are whole by now. */
export const countImport = async (siteId: string, id: number) => run(async () => { const { site } = await openSite(siteId, "share"); await countAsIs(site, numbered(id)); await runSoon("imports", site.id); refresh(); });
/** Nothing of it counts from this moment on. A large one is deleted in the background. What counts already are numbers, so it takes the right to delete them. */
export const undoImport = async (siteId: string, id: number) => run(async () => {
  const { member, site } = await openSite(siteId, "share"), refused = can(member.role, "remove") ? undefined : await refusedText(site.workspace_id, "remove");
  if (!(await takeBack(site, numbered(id), { forMs: 5_000, refused }))) await runSoon("imports", site.id);
  refresh();
});
