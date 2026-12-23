/**
 * Brings the copies of the address lists up to date that come with the code, for a release: node scripts/bot-lists.ts
 * It asks every maker for its list. One that does not answer keeps the copy it has, with its day.
 */
import { writeFileSync } from "node:fs";
import { LISTS } from "../lib/bots/data.ts";
import { fetchList, isFetched } from "../lib/bots/fetched.ts";
import { COPIES } from "../lib/bots/lists/copies.ts";

const today = new Date().toISOString().slice(0, 10), copies: typeof COPIES = {};
for (const [id, list] of Object.entries(LISTS)) {
  if (!isFetched(list)) continue;
  const before = COPIES[id], old = new Set(before?.blocks.split(/\s+/).filter(Boolean));
  try {
    const blocks = await fetchList(id), now = new Set(blocks);
    copies[id] = { at: today, blocks: blocks.join(" ") };
    console.log(`${id}: ${blocks.length} blocks, ${blocks.filter(block => !old.has(block)).length} new, ${[...old].filter(block => !now.has(block)).length} gone`);
  } catch (error) {
    if (before) copies[id] = before;
    console.error(`${id}: ${error instanceof Error ? error.message : error}${before ? ` The copy from ${before.at} stays.` : " There is no copy."}`);
    process.exitCode = 1;
  }
}

/** Lines of about 160 letters, so that a change can be read. */
const lines = (blocks: string) => blocks.split(/\s+/).reduce<string[]>((all, block) => { if (all.length && all.at(-1)!.length + block.length < 160) all.push(`${all.pop()} ${block}`); else all.push(block); return all; }, []).join("\n");
writeFileSync(new URL("../lib/bots/lists/copies.ts", import.meta.url), `/**
 * The lists of addresses as the makers of the bots published them on the day in \`at\`. Written by scripts/bot-lists.ts and never
 * by hand. An install that fetches lists uses these only until it has newer ones.
 */
export const COPIES: Record<string, { at: string; blocks: string }> = {
${Object.entries(copies).map(([id, { at, blocks }]) => `  ${JSON.stringify(id)}: { at: ${JSON.stringify(at)}, blocks: \`${lines(blocks)}\` },`).join("\n")}
};
`);
