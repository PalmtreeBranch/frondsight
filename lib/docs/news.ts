/** What is new: `CHANGELOG.md` with one entry for each version that is out, the newest first. What stands below "Next" is not out yet. */
import { parse, plain, type Block } from "./markdown.ts";
import { read } from "./read.ts";

export interface Release { version: string; /** As in "2027-01-14". */ day: string; /** The same in words. */ when: string; /** What belongs together, with its name. Holes that were closed come first. */ parts: { title?: string; blocks: Block[] }[]; /** The names of those that say something. */ names: string[]; /** One sentence for lists and search engines. */ about: string }

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "14 January 2027" as "2027-01-14". Empty for anything else. */
const dayIn = (when: string) => { const [, day, month, year] = /^(\d{1,2}) ([A-Z][a-z]+) (\d{4})$/.exec(when) ?? [], at = MONTHS.indexOf(month); return at < 0 ? "" : `${year}-${String(at + 1).padStart(2, "0")}-${day.padStart(2, "0")}`; };

export function releasesIn(text: string): Release[] {
  const all: Release[] = [];
  let open: Release | null = null;
  for (const block of parse(text).blocks) {
    if (block.kind === "heading" && block.level <= 2) {
      const [, version, when = ""] = /^(\d+\.\d+\.\d+)(?:, (.+))?$/.exec(plain(block.words)) ?? [];
      open = version ? { version, when, day: dayIn(when), parts: [], names: [], about: "" } : null;
      if (open) all.push(open);
    } else if (open) {
      const [word] = block.kind === "text" && block.words.length === 1 ? block.words : [];
      if (typeof word === "object" && "strong" in word) open.parts.push({ title: plain(word.strong), blocks: [] });
      else { if (!open.parts.length) open.parts.push({ blocks: [] }); open.parts.at(-1)!.blocks.push(block); }
    }
  }
  for (const one of all) {
    one.parts.sort((a, b) => Number(b.title === "Security") - Number(a.title === "Security")); one.names = one.parts.flatMap(({ title }) => (title && title !== "Also new" ? [title] : []));
    let said = one.names.length ? `What came with FrondSight ${one.version}: ${one.names[0]}` : `Everything that changed in version ${one.version} of FrondSight, for whoever uses it and whoever runs it`;
    for (const name of one.names.slice(1)) { if (said.length + name.length > 140) break; said += `, ${name}`; }
    one.about = `${said}.`;
  }
  return all;
}
const holder = globalThis as unknown as { __frondsightNews?: Release[] };
export const releases = (): Release[] => (process.env.NODE_ENV === "development" ? releasesIn(read("CHANGELOG.md")) : (holder.__frondsightNews ??= releasesIn(read("CHANGELOG.md"))));

/** Whether one version came after another, so that 0.10.0 is newer than 0.9.1. */
export function newer(a: string, b: string): boolean {
  const [one, two] = [a, b].map(version => version.split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((one[i] || 0) !== (two[i] || 0)) return (one[i] || 0) > (two[i] || 0);
  return false;
}
