/**
 * Guides, each with the answer to one question, and comparisons with other tools. Each one is a file in `content/`, so a new file
 * is a new page: it stands in its overview, in the sitemap and in the search of the documentation by itself. Only a service has them.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { CEILING, HISTORY_MONTHS, planById } from "./billing/plans.ts";
import { parse, plain, type Block } from "./docs/markdown.ts";
import { read } from "./docs/read.ts";
import { target } from "./domain/name.ts";
import { operator } from "./operator.ts";

export type Shelf = "guides" | "compare";
export interface Piece {
  shelf: Shelf; name: string; /** Its address. */ path: string; title: string; /** For search engines and the overview. */ description: string; /** When it was written or looked over last. */ day: string;
  /** Of a comparison: the other tool, and for whom it is the better one. */ tool: string; who: string; blocks: Block[]; text: string; source: string;
}
/** What stands above the text, a line each. */
const HEAD = /^---\n([\s\S]*?)\n---\n/, FIELDS = ["title", "description", "day", "order", "tool", "who"] as const;
/** What we charge, keep and offer comes from the same place as on /pricing and in the contract, so no text can say something else. */
const SAID: Record<string, (plan?: string) => string | undefined> = {
  price: plan => (planById(plan) ? `€${planById(plan)!.month}` : undefined), ceiling: () => String(CEILING), history: () => `${HISTORY_MONTHS} months`,
  region: () => operator()?.region?.replaceAll("|", " ") || "Named in [the contract](/dpa)",
  names: () => (target() ? "It can load from [a name of your own](/docs/own-domain#with-one-dns-record), with one DNS record." : "It can load from [your own site](/docs/own-domain#through-your-own-site), with a few lines at your host."),
};
const said = (text: string) => text.replace(/\{(\w+)(?::(\w+))?\}/g, (all, what: string, plan?: string) => SAID[what]?.(plan) ?? all);

export function piece(shelf: Shelf, name: string, file: string): Piece & { order: number } {
  const head = HEAD.exec(file)?.[1] ?? "", at = Object.fromEntries(head.split("\n").map(line => { const cut = line.indexOf(":"); return [line.slice(0, cut), said(line.slice(cut + 1).trim())]; })) as Partial<Record<(typeof FIELDS)[number], string>>;
  const text = said(file.replace(HEAD, "")).trim(), { blocks, strange } = parse(text), missing = FIELDS.filter(field => !at[field] && (shelf === "compare" || (field !== "tool" && field !== "who")));
  if (missing.length || strange.length) throw new Error(`content/${shelf}/${name}.md: ${missing.length ? `${missing.join(", ")} missing. ` : ""}${strange.join(" ")}`);
  return { shelf, name, path: `/${shelf}/${name}`, title: at.title!, description: at.description!, day: at.day!, tool: at.tool ?? "", who: at.who ?? "", order: Number(at.order), blocks, text, source: `content/${shelf}/${name}.md` };
}
const all = (shelf: Shelf): Piece[] => readdirSync(join(/* turbopackIgnore: true */ process.cwd(), "content", shelf)).filter(file => /^[a-z\d-]+\.md$/.test(file)).map(file => piece(shelf, file.slice(0, -3), read("content", shelf, file))).sort((a, b) => a.order - b.order);
const load = (): Record<Shelf, Piece[]> => ({ guides: all("guides"), compare: all("compare") });
const holder = globalThis as unknown as { __frondsightGuides?: Record<Shelf, Piece[]> };
/** All of them in the order in which somebody would read them. Whoever writes one sees every change at once. */
export const shelf = (name: Shelf): Piece[] => (process.env.NODE_ENV === "development" ? load() : (holder.__frondsightGuides ??= load()))[name];
export const pieceOf = (name: Shelf, wanted: string): Piece | undefined => shelf(name).find(one => one.name === wanted);

/** For so many days a price of somebody else may stand on a page after it was looked up. */
export const FRESH_DAYS = 180;
export const isFresh = (day: string, now = Date.now()) => now - Date.parse(`${day}T00:00:00Z`) < FRESH_DAYS * 86_400_000;
/** Whether a table is the one that compares. Its last two columns say where a statement about the other tool stands, and since when. */
export const compares = (block: Block): block is Block & { kind: "table" } => block.kind === "table" && block.head.length === 5 && plain(block.head[3]) === "Where" && plain(block.head[4]) === "Looked up";
