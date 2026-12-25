/** Text for a terminal: without what could steer it, and as wide as it is on the screen. */

/** Signs that a terminal obeys, and those that turn the direction of a line or cannot be seen. Names of events, pages and accounts come from strangers. */
// eslint-disable-next-line no-control-regex
const STEERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]/gu;
/** A break or a tab becomes a space, so that words do not run into each other. Everything else of that kind goes. */
export const clean = (text: unknown): string => String(text).replace(/[\t\n\r\u0085\u2028\u2029]+/g, " ").replace(STEERS, "").replace(/\p{Surrogate}/gu, "\ufffd");
/** JSON as it came. Only on a screen, the few of these signs that JSON leaves alone are written the way it writes the others. It stays the same JSON. */
export const cleanJson = (text: string): string => text.replace(STEERS, sign => (sign === "\n" ? sign : [...Array(sign.length).keys()].map(at => `\\u${sign.charCodeAt(at).toString(16).padStart(4, "0")}`).join("")));

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });
const WIDE: [number, number][] = [[0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f200, 0x1f2ff], [0x20000, 0x3fffd]];
/** How many columns one letter takes: most of them one, Chinese and emoji two, an accent that stands alone none. */
function columns(letter: string): number {
  if (/^[\x20-\x7e]$/.test(letter)) return 1;
  if (/^[\p{M}\u200c\u200d]+$/u.test(letter)) return 0;
  if (/^\p{Regional_Indicator}{2}/u.test(letter) || /\p{Emoji_Presentation}|\ufe0f/u.test(letter)) return 2;
  const code = letter.codePointAt(0)!;
  return WIDE.some(([from, to]) => code >= from && code <= to) ? 2 : 1;
}
export const wide = (text: string): number => { if (/^[\x20-\x7e]*$/.test(text)) return text.length; let sum = 0; for (const { segment } of letters.segment(text)) sum += columns(segment); return sum; };
/** At most so many columns, with three dots where something is missing. */
export function cut(text: string, most: number): string {
  if (wide(text) <= most) return text;
  let kept = "", sum = 0;
  for (const { segment } of letters.segment(text)) { const more = columns(segment); if (sum + more > most - 1) break; kept += segment; sum += more; }
  return `${kept}…`;
}
export const left = (text: string, to: number): string => text + " ".repeat(Math.max(0, to - wide(text)));
export const right = (text: string, to: number): string => " ".repeat(Math.max(0, to - wide(text))) + text;
/** Sentences broken between words. An address that is longer than the line stays whole, so that it can be copied. */
export function broken(text: string, width: number): string {
  const lines: string[] = []; let line = "";
  for (const word of text.split(" ")) { if (line && wide(line) + 1 + wide(word) > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word; }
  return [...lines, line].join("\n");
}
