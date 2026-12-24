/**
 * Looks through everything that `library()` holds, in memory. Each heading with the text below it is a place of its own, and a
 * place answers a question when it has all of its words. Nothing about a question is kept or written down.
 */
import { hosted } from "../core/env.ts";
import { shelf } from "../guides.ts";
import { plain, type Block } from "./markdown.ts";
import { library, OWN, type Sheet } from "./read.ts";
import { SMALL, WORDS } from "./words.ts";

/** A piece of a line, and whether it is what somebody looked for. */
export type Piece = [text: string, hit: boolean];
export interface Found { /** Its address. */ to: string; page: string; /** The part of the page, when it is not the beginning. */ heading?: string; line: Piece[] }

/** `first` is what stands in its title or heading, which says more about it than any line. */
interface Place { sheet: Sheet; id?: string; heading?: string; first: string; lines: string[]; code: string[]; /** All of its words in their order, to look for some that belong together. */ said: string; /** What stands above it, alone. */ called: string }
interface Index { places: Place[]; /** Every word with the places that have it, and how much it counts there. */ words: Map<string, Map<number, number>>; /** The same words in the order of their letters. */ vocabulary: string[] }

/** So many letters and words of a question are read. */
export const LONGEST = 200; const MOST = 24;
const TITLE = 9, NAME = 6, HEADING = 5, TERM = 3, normal = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
/** Words, and names such as `data-payments`, `frondsight.visit` and `/api/v1/events` as one word. */
const NAMES = /[\p{L}\p{N}]+(?:[-_./:][\p{L}\p{N}]+)*/gu, namesIn = (text: string) => normal(text).match(NAMES) ?? [], partsOf = (name: string) => name.split(/[-_./:]/);
/** The words of these lines, with something between them that is no word. */
const together = (lines: string[]) => lines.map(line => ` ${namesIn(line).join(" ")} `).join("|");
/** What stands before a colon belongs to the sentence after it, when it is only a name, and so does a single word such as "Limits." */
const sentences = (text: string) => text.split(/(?<=[.?:]) (?=[\p{Lu}`"])/u).reduce<string[]>((lines, part) => { const last = lines.at(-1); if (last && last.length < 70 && (last.endsWith(":") || !last.includes(" "))) lines[lines.length - 1] = `${last} ${part}`; else lines.push(part); return lines; }, []);
/** A row of a table as a sentence: what it is about, and what is said about it. */
const rowOf = (row: string[]) => row.filter(Boolean).reduce((said, cell, i) => (i ? said + (/[.?!:]$/.test(said) ? " " : i > 1 ? ", " : ": ") : "") + cell, "");
/** Every line somebody could read: a sentence, a row of a table, a line of code. What stands above a table says least, so it comes last there. Code is asked for on its own. */
const linesOf = (blocks: Block[], code = false): string[] => blocks.flatMap(block => (block.kind === "list" ? block.items.flatMap(item => linesOf(item, code)) : block.kind === "quote" ? linesOf(block.blocks, code) : code !== (block.kind === "code") ? [] : block.kind === "text" ? sentences(plain(block.words)) : block.kind === "table" ? [...block.rows, block.head].map(row => rowOf(row.map(plain))).filter(Boolean) : block.kind === "code" ? block.code.split("\n").map(line => line.trim()).filter(Boolean) : []));
/** What is explained beside it: the first cell of a row, and what a paragraph or a point begins with, in bold or as the name of a field. */
const termsOf = (blocks: Block[]): string[] => blocks.flatMap(block => {
  if (block.kind === "table") return block.rows.map(row => plain(row[0] ?? []));
  if (block.kind === "list") return block.items.flatMap(item => [...termsOf(item.slice(0, 1)), ...termsOf(item.slice(1).filter(({ kind }) => kind === "list"))]);
  const first = block.kind === "text" ? block.words[0] : ""; return typeof first !== "object" ? [] : "strong" in first ? [plain(first.strong)] : "code" in first ? [first.code] : [];
}).filter(term => term && term.length <= 60);

/** The page of all versions, the list of bots and, on a service, the guides and comparisons stand beside the docs, at addresses of their own, and are found like a chapter. */
const others = (): Sheet[] => [...(hosted() ? [...shelf("guides"), ...shelf("compare")].map(({ path, title, description, source, blocks }): Pick<Sheet, "path" | "title" | "name" | "about" | "source"> & Partial<Sheet> => ({ path, title, name: title, about: description, source, blocks })) : []),
  { path: "/news", title: "What is new", name: "What is new", about: "Every version of FrondSight with what it brought.", source: "CHANGELOG.md" },
  { path: "/bots", title: "Bots that read websites", name: "List of bots", about: "Who sends each bot, how to prove that it is the real one, and how to keep it out with robots.txt.", source: "lib/bots/data.ts" },
].map(one => ({ description: "", blocks: [], text: "", group: "", below: [], ...one }));

function build(): Index {
  const places: Place[] = [], words: Index["words"] = new Map();
  const count = (text: string, at: number, weight: number, whole = false) => { for (const name of namesIn(text)) for (const word of new Set([name, ...(whole ? [] : partsOf(name))])) { let where = words.get(word); if (!where) words.set(word, (where = new Map())); const now = where.get(at) ?? 0; where.set(at, weight > now ? weight : now + weight * .1); } };
  for (const sheet of [...library().all.values(), ...others()]) {
    // The guides for all platforms say the same below their first part, and one of them is enough to find it. The pages of the
    // API are for whoever looks for a report or a field by its name. A chapter answers everybody else.
    const guide = sheet.above === "install", worth = sheet.above === "api" ? .45 : guide ? .6 : sheet.group === OWN ? .6 : 1, parts: { heading?: Extract<Block, { kind: "heading" }>; blocks: Block[] }[] = [{ blocks: [] }];
    for (const block of sheet.blocks) if (block.kind === "heading") parts.push({ heading: block, blocks: [] }); else parts.at(-1)!.blocks.push(block);
    for (const { heading, blocks } of guide ? parts.slice(0, 1) : parts) {
      const said = heading && plain(heading.words), names = `${sheet.name} ${sheet.path.split("/").at(-1)}`, lines = linesOf(blocks), code = linesOf(blocks, true), first = said ?? `${sheet.title} ${names} ${sheet.about}`, at = places.push({ sheet, id: heading?.id, heading: said, first, lines, code, said: together([first, ...lines, ...code]), called: together([said ?? sheet.title]) }) - 1;
      count(sheet.title, at, (said ? 2 : TITLE) * worth); count(names, at, (said ? 1.5 : NAME) * worth); if (said) count(said, at, HEADING * worth); else count(sheet.about, at, 2 * worth);
      // The more words it has, the less it is about one of them.
      for (const term of termsOf(blocks)) count(term, at, (sheet.above === "api" ? TERM / 2 : TERM) * worth / Math.max(1, namesIn(term).length / 2), true);
      for (const line of lines) count(line, at, worth);
      // Lines to copy say one thing many times over, and are about it less than any sentence.
      for (const line of code) count(line, at, worth / 2);
    }
  }
  return { places, words, vocabulary: [...words.keys()].sort() };
}
const holder = globalThis as unknown as { __frondsightDocsIndex?: { of: object; index: Index } };
const index = (): Index => { const of = library().all; if (holder.__frondsightDocsIndex?.of !== of) holder.__frondsightDocsIndex = { of, index: build() }; return holder.__frondsightDocsIndex!.index; };

/** All words that begin like this. */
function beginning(stem: string, words: string[]): string[] { let from = 0, to = words.length; while (from < to) { const at = (from + to) >> 1; if (words[at] < stem) from = at + 1; else to = at; } while (to < words.length && words[to].startsWith(stem)) to++; return words.slice(from, to); }

/** Whether one word becomes the other, or the beginning of it, with so many wrong, missing, added or swapped letters. */
export function near(word: string, other: string, allowed: number): boolean {
  if (other.length < word.length - allowed) return false;
  const wide = Math.min(other.length, word.length + allowed); let before: number[] = [], row = Array.from({ length: wide + 1 }, (_, i) => i);
  for (let i = 1; i <= word.length; i++) {
    const next = [i];
    for (let j = 1; j <= wide; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (word[i - 1] === other[j - 1] ? 0 : 1), i > 1 && j > 1 && word[i - 1] === other[j - 2] && word[i - 2] === other[j - 1] ? before[j - 2] + 1 : Infinity);
    if (Math.min(...next) > allowed) return false;
    before = row; row = next;
  }
  // People look while they still type, so the other word may go on.
  return Math.min(...row.slice(Math.max(0, word.length - allowed))) <= allowed;
}

/** The words of our guides that somebody can mean by this one, and how sure that is. */
type Meant = Map<string, number>;
function meant(word: string, sure: number, { vocabulary, words }: Index, exactly = false, guess = true, longer = 99): Meant {
  const found: Meant = new Map(), add = (name: string, worth: number) => { if (worth * sure > (found.get(name) ?? 0)) found.set(name, worth * sure); };
  if (words.has(word)) add(word, 1);
  // 2 has nothing to do with 200 and 2026.
  if (/^\d+$/.test(word)) return found;
  // "refunds" and "refunded" are about a refund as well, and "country" about countries.
  const stems = [word]; if (word.length > 3 && /[^s]s$/.test(word)) stems.push(word.slice(0, -1)); if (word.length > 3 && /[^aeiou]y$/.test(word)) stems.push(`${word.slice(0, -1)}ies`); if (word.length > 5) { if (word.endsWith("ies")) stems.push(`${word.slice(0, -3)}y`); const end = /(?:ing|ed|es)$/.exec(word); if (end) stems.push(word.slice(0, end.index)); }
  if (exactly) { for (const stem of stems) if (words.has(stem)) add(stem, .7); return found; }
  // "Ad" and "id" are whole words, and "add" and "idea" have nothing to do with them.
  for (const stem of stems) if (stem.length > 1) for (const name of stem.length < 3 && words.has(stem) ? [stem, `${stem}s`].filter(one => words.has(one)) : beginning(stem, vocabulary)) if (name.length <= stem.length + longer) add(name, stem === word ? .8 - Math.min(.3, (name.length - stem.length) * .04) : .7);
  // "delete" is what "Deleting" does, which does not begin with it.
  if (word.length > 4 && word.endsWith("e") && words.has(`${word.slice(0, -1)}ing`)) add(`${word.slice(0, -1)}ing`, .7);
  // The first letter is the one that people get right.
  if (guess && !found.size && word.length > 3 && !/\d/.test(word)) for (const name of beginning(word[0], vocabulary)) if (near(word, name, word.length > 7 ? 2 : 1)) add(name, .5);
  return found;
}

const small = (word: string) => SMALL.has(word);
/** Small words stand everywhere, so they say nothing about a place. */
const telling = (words: readonly string[]) => { const told = words.filter(word => !small(word)); return told.length ? told : words; };
/** Words side by side. One alone is no phrase. "Ad blocker" stands there as well where it says "ad blockers". */
const phraseOf = (words: readonly string[]) => (words.length > 1 ? ` ${words.join(" ")} ` : "");
const beside = (said: string, phrase: string) => said.includes(phrase) || (phrase.length > 4 && said.includes(phrase.endsWith("s ") ? `${phrase.slice(0, -2)} ` : `${phrase.slice(0, -1)}s `));
const SAYS = WORDS.flatMap(([says, means]) => says.split(", ").map(namesIn).map(say => ({ say, parts: say.flatMap(partsOf), means: namesIn(means) }))).sort((a, b) => b.parts.length - a.parts.length);
/** How many words say this from here on, or 0. "Single-page app" says the same as "single page app". */
function saidAt(words: readonly string[], at: number, parts: readonly string[]): number { let said = 0, to = at; while (said < parts.length && to < words.length) for (const part of partsOf(words[to++])) if (part !== parts[said++]) return 0; return said === parts.length ? to - at : 0; }

/** One way to say something: every word of it has to be there. A place that has them side by side counts double, and one that is called exactly that three times. `whole` is a name, which means something else when its words are apart. */
interface Way { words: Meant[]; phrase: string; whole?: boolean }
/** What a question asks for. Each thing can be said in several ways, and one of them is enough. */
function thingsIn(question: string, all: Index): Way[][] {
  const things: Way[][] = [], way = (words: readonly string[], sure = 1, exactly = false, guess = true, longer?: number): Way => ({ words: telling(words).map(word => meant(word, sure, all, exactly, guess, longer)), phrase: phraseOf(words) }), known = ({ words }: Way) => words.every(word => word.size);
  let left = namesIn(question).slice(0, MOST);
  // "do not track" has nothing but small words, and "delete a user" one too many. So what belongs together is looked for with them, and then without.
  // What needs a small word is a way of speaking, and counts for what it means alone. What it means are words of ours, so nobody is still typing them: "app" there is no beginning of "application".
  for (const whole of [true, false]) { if (!whole) { const told = left.filter(word => !small(word)); if (told.length || things.length) left = told; }
    for (const { say, parts, means } of SAYS) for (let at = 0; at < left.length; at++) { const long = saidAt(left, at, parts); if (!long) continue; left.splice(at, long); const ways = [...(say.some(small) ? [] : [{ ...way(say, 1, false, false), whole: say.length > 1 }]), way(means, .9, false, false, 3)].filter(known); if (ways.length) things.push(ways); break; } }
  // A word that stands there twice is asked for once.
  for (const word of new Set(left)) { const one = way([word]), parts = partsOf(word); things.push([known(one) || parts.length === 1 ? one : way(parts, 1, true)]); }
  return things;
}

/** "Do you support Paddle?" is a question about Paddle, and not a call for help. So is "Does it work with Paddle?", and not one about how things work. */
const ABLE = /\b(?:(?:do|does|will|can) (?:you|it|this|they|frondsight)(?: also)? (?:support|(?:work|integrate) (?:with|on|for|in))|support for|supported|(?:works?|compatible|integrates?) with)\b/gi;

export function search(asks: string, limit = 10): Found[] {
  const typed = asks.slice(0, LONGEST).replace(/\be-mail/gi, "email"), about = typed.replace(ABLE, " "), question = namesIn(about).some(word => !small(word)) ? about : typed;
  const all = index(), things = thingsIn(question, all), worth = new Map<number, { score: number; things: number }>(); if (normal(question).replace(/[^\p{L}\p{N}]/gu, "").length < 2) return [];
  // "Add a site" is what a person does, and also what a page of the API is called. That one is meant by whoever writes add_site.
  const forPrograms = (at: number) => all.places[at].sheet.above === "api" && !typed.includes("_");
  for (const ways of things) {
    const best = new Map<number, number>();
    for (const { words, phrase, whole } of ways) {
      let together: Map<number, number> | undefined;
      for (const word of words) {
        const here = new Map<number, number>(); for (const [name, sure] of word) for (const [at, weight] of all.words.get(name)!) here.set(at, Math.max(here.get(at) ?? 0, weight * sure));
        const before = together; together = before ? new Map([...here].flatMap(([at, score]) => (before.has(at) ? [[at, before.get(at)! + score] as const] : []))) : here;
      }
      for (const [at, score] of together ?? []) { const side = phrase && beside(all.places[at].said, phrase); if (side || !whole) best.set(at, Math.max(best.get(at) ?? 0, score / words.length * (!side || forPrograms(at) ? 1 : all.places[at].called === phrase ? 3 : 2))); }
    }
    for (const [at, score] of best) { const now = worth.get(at) ?? { score: 0, things: 0 }; worth.set(at, { score: now.score + score, things: now.things + 1 }); }
  }
  // The label of a button or a figure is often typed as it stands there.
  const label = namesIn(question).slice(0, MOST); while (label.length && small(label[0])) label.shift(); while (label.length && small(label.at(-1)!)) label.pop();
  const phrase = phraseOf(label); if (phrase) for (const [at, one] of worth) if (!forPrograms(at) && beside(all.places[at].said, phrase)) one.score *= 2;
  // When no place has everything, those that have most of it are better than none. Less than half of a question is another question.
  const whole = Math.max(0, ...[...worth.values()].map(one => one.things)), many = new Map<Sheet, number>(); if (whole * 2 < things.length) return [];
  // For the line, what was typed counts beside what it means: "cancel my plan" is about the plan, and one line there is about cancelling.
  const asked = new Set(namesIn(question)), hits = [...things, ...[...new Set(telling(label))].map((word): Way[] => [{ words: [meant(word, 1, all)], phrase: "" }])].map(ways => ways.map(({ words }) => words.map(word => new Map([...word].filter(([name]) => !small(name) || asked.has(name)))).filter(word => word.size)).filter(words => words.length));
  return [...worth].filter(([, one]) => one.things === whole).sort(([a, one], [b, two]) => two.score - one.score || a - b).flatMap(([at]) => {
    const place = all.places[at], times = many.get(place.sheet) ?? 0; if (times === 3) return [];
    many.set(place.sheet, times + 1);
    return [{ to: `${place.sheet.path.startsWith("/") ? "" : "/docs/"}${place.sheet.path}${place.id ? `#${place.id}` : ""}`, page: place.sheet.title, ...(place.heading && { heading: place.heading }), line: lineOf(place, hits, [...asked].some(name => partsOf(name).length > 1)) }];
  }).slice(0, limit);
}

/** The line that says most about it, short enough for a list, with the words that were looked for. Code is for whoever asks for a `name` as it stands there, or when no sentence has a word of it. */
function lineOf({ sheet, heading, first, lines, code }: Place, hits: Meant[][][], name: boolean): Piece[] {
  const sure = (name: string, word: Meant) => Math.max(word.get(name) ?? 0, ...partsOf(name).map(part => word.get(part) ?? 0)), every = hits.flat(2), hit = (name: string) => every.some(word => sure(name, word)), about = sheet.about || sheet.description;
  // Of something that is said with several words, a line with all of them says more than one with the first.
  const worth = (line: string) => { const names = namesIn(line); return hits.reduce((sum, ways) => sum + Math.max(0, ...ways.map(words => words.reduce((most, word) => most + Math.max(0, ...names.map(name => sure(name, word))), 0) / words.length)), 0); };
  // The sentence about a chapter says best what is in it. A line has to have more of the question than the title to stand there instead.
  let best = heading ? lines[0] ?? about : about, most = heading ? worth(best) : worth(first); const better = (line: string) => { const now = worth(line); if (now > most + .01) { best = line; most = now; } };
  lines.forEach(better); if (name || !most) code.forEach(better);
  let from = 0; for (const match of best.matchAll(NAMES)) if (hit(normal(match[0]))) { from = match.index; break; }
  return pieces(best, from, hit);
}
function pieces(line: string, first: number, hit: (name: string) => boolean): Piece[] {
  const length = 150, from = line.length <= length || first < length * .6 ? 0 : line.indexOf(" ", first - 50) + 1, space = line.lastIndexOf(" ", from + length), end = from + length >= line.length ? line.length : space > from + length * .7 ? space : from + length, said = line.slice(from, end), found: Piece[] = [];
  const say = (text: string, isHit: boolean) => { const last = found.at(-1); if (last && last[1] === isHit) last[0] += text; else if (text) found.push([text, isHit]); };
  let at = 0; if (from) say("… ", false);
  for (const match of said.matchAll(NAMES)) { say(said.slice(at, match.index), false); say(match[0], hit(normal(match[0]))); at = match.index + match[0].length; }
  say(said.slice(at) + (from + said.length < line.length ? " …" : ""), false);
  return found;
}
