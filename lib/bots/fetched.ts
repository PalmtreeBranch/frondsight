import { one } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { callOut } from "../core/outside.ts";
import { Blocks, readList } from "./addresses.ts";
import { BOTS, LISTS, type Bot, type Fetched } from "./data.ts";
import { COPIES } from "./lists/copies.ts";
import { checkSignature, readKeys, type PublicKey, type Signed } from "./signature.ts";

/**
 * The lists of addresses and the public keys that the makers of bots keep up to date. A copy of the lists comes with the code. A
 * chore fetches newer ones, and leaves them in its row for every process of the install. Nothing about anybody's visitors goes
 * out with that: it is a request for a file that is the same for everybody.
 */
export const CHORE = "bot-lists";
/** On when others are hosted here, and for everybody who switches it on. Without it the copies hold, and no signature can be checked. */
export const fetchesLists = () => hosted() || process.env.BOT_LISTS?.trim().toLowerCase() === "on";

/** What the chore leaves behind. Times are texts, such as 2026-12-23T10:00:00.000Z. */
export interface Found {
  /** `left`: blocks that are not in the list any more, and since when. They hold for another week, because a log can come late. */
  lists?: Record<string, { at: string; blocks: string; left?: Record<string, string> }>;
  keys?: Record<string, { at: string; keys: PublicKey[] }>;
  /** Files that could not be fetched or read, by the id of the list or the address of the keys. */
  failing?: Record<string, { since: string; tried: string; why: string; /** Whoever runs the install has heard of it. */ told?: true }>;
}
const HOUR = 3_600_000;
export const isFetched = (list: (typeof LISTS)[string] | undefined): list is Fetched => !!list && "url" in list;
/** Everything there is to fetch, and after how many hours again. */
export const SOURCES: readonly { id: string; kind: "list" | "keys"; hours: number }[] = [
  ...Object.entries(LISTS).flatMap(([id, list]) => (isFetched(list) ? [{ id, kind: "list" as const, hours: list.hours ?? 24 }] : [])),
  ...[...new Set(BOTS.flatMap(bot => bot.keys ?? []))].map(id => ({ id, kind: "keys" as const, hours: 24 })),
];

/** The address stands in our code, and so does everywhere it may lead. */
const fetchFile = async (url: string, hosts: string[], follow: number, signal?: AbortSignal) => {
  const answer = await callOut(url, { ours: true, hosts, follow, most: 2_000_000, timeout: 10_000, signal });
  if (answer.status !== 200) throw new Error(`It answered with ${answer.status}.`);
  return answer.text();
};
/** The blocks of a list as they are now. Throws when it cannot be reached or is no list. */
export async function fetchList(id: string, signal?: AbortSignal): Promise<string[]> {
  const list = LISTS[id];
  if (!isFetched(list)) throw new Error(`There is no list ${id} to fetch.`);
  return readList(await fetchFile(list.url, [new URL(list.url).host, ...(list.leads ? [list.leads] : [])], 3, signal), list);
}
/** The keys of a directory as they are now. */
export const fetchKeys = async (url: string, signal?: AbortSignal): Promise<PublicKey[]> => readKeys(await fetchFile(url, [new URL(url).host], 0, signal));

const WEEK = 7 * 24 * HOUR;
/** The blocks that a list had until now, as they stand in the state, or in the copy when that is newer. */
export const blocksOf = (id: string, found: Found): { at: string; blocks: string[]; left: Record<string, string> } => {
  const kept = found.lists?.[id], copy = COPIES[id] ?? { at: "", blocks: "" };
  return kept && kept.at > copy.at ? { at: kept.at, blocks: kept.blocks.split(" "), left: kept.left ?? {} } : { at: copy.at, blocks: copy.blocks.split(/\s+/).filter(Boolean), left: {} };
};
/** The next state of a list: the new blocks, and what left it within a week. */
export function nextList(id: string, found: Found, blocks: string[], now: Date): NonNullable<Found["lists"]>[string] {
  const before = blocksOf(id, found), there = new Set(blocks), left = Object.entries(before.left).filter(([block, since]) => !there.has(block) && now.getTime() - Date.parse(since) < WEEK);
  for (const block of before.blocks) if (!there.has(block)) left.push([block, now.toISOString()]);
  return { at: now.toISOString(), blocks: blocks.join(" "), ...(left.length ? { left: Object.fromEntries(left) } : {}) };
}

// Pages and routes each have a copy of this file.
interface Held { found: Found; /** The run that left it behind, by the time it was done. */ seen?: Date; asked: number; blocks: Map<string, { at: string; blocks: Blocks }>; tries: Map<string, number>; running: Map<string, Promise<unknown>> }
const holder = globalThis as unknown as { __frondsightBotLists?: Held };
const held = (): Held => (holder.__frondsightBotLists ??= { found: {}, asked: -Infinity, blocks: new Map(), tries: new Map(), running: new Map() });

/** Looks at most every five minutes whether the chore has fetched something newer. Without an answer, what is there goes on. */
export async function readFound(now = Date.now()): Promise<void> {
  const own = held();
  if (now - own.asked < 5 * 60_000) return;
  own.asked = now;
  const row = await one<{ state: Found; ok_at: Date }>("select state, ok_at from frondsight.chores where id = $1 and site_id is null and ok_at is not null and ($2::timestamptz is null or ok_at <> $2)", [CHORE, own.seen ?? null]).catch(() => undefined);
  if (!row) return;
  own.seen = row.ok_at;
  // What this process fetched by itself in the meantime can be the newer one.
  const newer = <T extends { at: string }>(theirs: Record<string, T> = {}, mine: Record<string, T> = {}) => Object.fromEntries([...new Set([...Object.keys(theirs), ...Object.keys(mine)])].map(id => [id, !theirs[id] || mine[id]?.at > theirs[id].at ? mine[id] : theirs[id]]));
  own.found = { lists: newer(row.state.lists, own.found.lists), keys: newer(row.state.keys, own.found.keys), failing: row.state.failing };
}

function lookIn(id: string): Blocks {
  const own = held(), list = LISTS[id], known = own.blocks.get(id);
  if (!isFetched(list)) { if (known) return known.blocks; const blocks = new Blocks(list?.prefixes ?? []); own.blocks.set(id, { at: "", blocks }); return blocks; }
  const at = own.found.lists?.[id]?.at ?? "";
  if (known?.at === at) return known.blocks;
  const now = blocksOf(id, own.found), blocks = new Blocks([...now.blocks, ...Object.keys(now.left)]);
  own.blocks.set(id, { at, blocks });
  return blocks;
}
/** Whether one of the lists of a bot has this address. */
export const isListed = (bot: Bot, address: string): boolean => bot.lists?.some(id => lookIn(id).has(address)) ?? false;

/** Fetches one file for this process alone, once for all who ask at the same time, and not again for so many minutes, whatever came of it. */
async function again(id: string, minutes: number, run: () => Promise<void>): Promise<boolean> {
  const own = held(), running = own.running.get(id);
  if (running) { await running; return true; }
  if (Date.now() - (own.tries.get(id) ?? 0) < minutes * 60_000) return false;
  own.tries.set(id, Date.now());
  const work = run().catch(() => {}).finally(() => own.running.delete(id));
  own.running.set(id, work);
  await work;
  return true;
}
/** Some lists hold for one hour. Before a visit is called unproven, such a list is looked at again, at most every half hour. */
export async function isListedNow(bot: Bot, address: string): Promise<boolean> {
  if (isListed(bot, address)) return true;
  if (!fetchesLists()) return false;
  for (const id of bot.lists ?? []) {
    const list = LISTS[id], own = held();
    if (!isFetched(list) || (list.hours ?? 24) > 1 || Date.now() - Date.parse(blocksOf(id, own.found).at) < HOUR / 2) continue;
    await again(id, 30, async () => { const next = nextList(id, own.found, await fetchList(id), new Date()); own.found.lists = { ...own.found.lists, [id]: next }; });
  }
  return isListed(bot, address);
}

/** Whether a visit carries a signature of this bot that holds. Undefined when it cannot be told, because no keys could be had. */
export async function isSigned(bot: Bot, request: Signed, at: number): Promise<boolean | undefined> {
  const url = bot.keys;
  if (!url) return false;
  const own = held(), check = () => checkSignature(request, at, own.found.keys?.[url]?.keys ?? []);
  let verdict = check();
  // A key that nobody knows can be a new one: those of some makers live for nine days.
  if (verdict === "unknown" && fetchesLists() && await again(url, 5, async () => { const keys = await fetchKeys(url); own.found.keys = { ...own.found.keys, [url]: { at: new Date().toISOString(), keys } }; })) verdict = check();
  return verdict === "unknown" && !own.found.keys?.[url] ? undefined : verdict === "good";
}

/** For whoever runs the install: how old the oldest list is that is in use, and what could not be fetched for a while. */
export async function listsNow(): Promise<{ fetched: boolean; oldest: Date; failing: { id: string; since: Date; why: string }[] }> {
  await readFound();
  const { found } = held(), oldest = SOURCES.filter(source => source.kind === "list").map(source => blocksOf(source.id, found).at).sort()[0];
  return { fetched: fetchesLists(), oldest: new Date(oldest), failing: Object.entries(found.failing ?? {}).map(([id, { since, why }]) => ({ id, since: new Date(since), why })) };
}
