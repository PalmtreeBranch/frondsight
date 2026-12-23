import type { Operator } from "../operator.ts";
import type { Party } from "../workspace/workspaces.ts";

/**
 * How the legal texts are written down: parts with headings, paragraphs, lists and tables. The page and the plain text are
 * made from the same parts, so what is stored with an agreement is what was shown.
 */

/** Words that lead somewhere. */
export interface Link { text: string; to: string }
export type Words = string | (string | Link)[];
export interface Item {
  /** What an official text puts in front, such as "(a)". */
  mark?: string;
  /** What the words are about, such as "Address". */
  label?: string;
  words: Words; list?: Item[];
}
export type Block = Words | { list: Item[] } | { head: string[]; rows: Words[][] };
export interface Part { /** The anchor on the page. */ id: string; number?: string; title: string; blocks: Block[]; parts?: Part[] }
export interface Text { title: string; blocks: Block[]; parts: Part[] }

/** What the texts are filled in with. The customer is missing on the public pages, where nobody has accepted anything yet. */
export interface Given { who: Operator; party?: Party; /** When the customer accepts. */ at: Date; /** When the words last changed. */ changed: string }

/** A sentence with links in it: say`Read the ${terms}.` */
export const say = (texts: TemplateStringsArray, ...values: (string | number | Link)[]): Words => texts.flatMap((text, i) => (i < values.length ? [text, typeof values[i] === "number" ? String(values[i]) : values[i] as string | Link] : [text])).filter(Boolean);

/** What a part may be given: a claim can be empty, and a paragraph can depend on a setting. */
type Maybe<T> = T | "" | false | undefined;
const there = <T>(values: Maybe<T>[]) => values.filter(Boolean) as T[];
export const part = (id: string, title: string, ...blocks: Maybe<Block>[]): Part => ({ id, title, blocks: there(blocks) });
/** A plain list. */
export const points = (...items: Maybe<Words>[]): Block => ({ list: there(items).map(words => ({ words })) });
/** A list where each line says what it is about. Lines without a value are left out. */
export const lines = (rows: Record<string, Maybe<Words>>): Block => ({ list: Object.entries(rows).filter(([, words]) => words).map(([label, words]) => ({ label, words: words as Words })) });
export const numbered = (parts: Maybe<Part>[]): Part[] => there(parts).map((given, i) => ({ ...given, number: `${i + 1}.` }));

export const mailTo = (address: string): Link => ({ text: address, to: `mailto:${address}` });
/** "23 December 2026" */
export const day = (at: Date) => at.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export const plain = (words: Words): string => (typeof words === "string" ? words : words.map(word => (typeof word === "string" ? word : word.text)).join(""));
export const isWords = (block: Block): block is Words => typeof block === "string" || Array.isArray(block);

/** The whole text without any markup. A table becomes a few lines for each of its rows. */
export function plainText({ title, blocks, parts }: Text): string {
  const item = (depth: number) => ({ mark, label, words, list }: Item): string[] => [`${"   ".repeat(depth)}${mark ? `${mark} ` : label ? "" : "- "}${label ? `${label}: ` : ""}${plain(words)}`, ...(list ?? []).flatMap(item(depth + 1))];
  const block = (given: Block): string => {
    if (isWords(given)) return plain(given);
    if ("list" in given) return given.list.flatMap(item(0)).join(given.list[0]?.mark ? "\n\n" : "\n");
    return given.rows.map(([first, ...rest]) => [plain(first), ...rest.map((cell, i) => `   ${given.head[i + 1]}: ${plain(cell)}`)].join("\n")).join("\n");
  };
  const whole = ({ number, title, blocks, parts }: Part): string[] => [[number, title].filter(Boolean).join(/^\d/.test(number ?? "") ? " " : "\n"), ...blocks.map(block), ...(parts ?? []).flatMap(whole)];
  return `${[title, ...blocks.map(block), ...parts.flatMap(whole)].join("\n\n")}\n`;
}
