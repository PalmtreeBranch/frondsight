/**
 * The documentation: the files of `docs/` in the order of `docs/README.md`, and what is made from the code, which is the guide
 * for each platform and the reference of the API. All of it is Markdown, so a page, its copy for programs and the search read
 * the same text, and it is the text of the version that runs. Read once, when somebody asks for the first page.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPOSITORY } from "../repository.ts";
import { GUIDE_LINES, guideSheets } from "./install.ts";
import { parse, plain, type Block, type Words } from "./markdown.ts";
import { REFERENCE_LINES, referenceSheets } from "./reference.ts";

export interface Sheet {
  /** Below `/docs/`, and the name of its file without the end. */ path: string; /** Its first line. */ title: string; /** How the list of all chapters calls it, and what it says about it. */ name: string; about: string;
  /** For search engines: its first sentences. */ description: string; blocks: Block[]; text: string;
  /** The heading it stands below. */ group: string; /** The chapter it belongs to, for one that is made from the code. */ above?: string; /** What is made from the code and belongs to it, and under which heading it stands there. */ below: Sheet[]; part?: string; /** The file in the repository that says what stands here. */ source: string;
}
export interface Group { title: string; note: string; sheets: Sheet[] }
export interface Library { intro: Words[]; groups: Group[]; /** Every page by its address. */ all: Map<string, Sheet>; /** What the reader of Markdown did not know, by file. */ strange: string[] }

/** Chapters for whoever runs FrondSight. In their examples the address is the one of the reader's own server, wherever they read. */
export const OWN = "Run it yourself";
// The build is told in next.config.ts which files to bring along. Without this mark it would bring the whole project.
export const read = (...path: string[]) => readFileSync(join(/* turbopackIgnore: true */ process.cwd(), ...path), "utf8");

/** What search engines show: the first sentences, long enough to say something and short enough to be shown whole. `about` is there for a chapter that begins with a very short or a very long one. */
export function summary(blocks: Block[], about = ""): string {
  const first = blocks.slice(0, Math.max(0, blocks.findIndex(block => block.kind === "heading")) || blocks.length); let said = "";
  for (const sentence of first.flatMap(block => (block.kind === "text" ? plain(block.words).split(/(?<=[.?]) (?=[\p{Lu}`"“])/u) : []))) {
    // What leads into a list says little without it, so it stands last or not at all.
    if (said.length > 90 || said.length + sentence.length > 158 || (said && sentence.endsWith(":")) || (said.length >= 50 && said.endsWith(":"))) break;
    said = said ? `${said} ${sentence}` : sentence;
  }
  return said.length >= 50 ? said.replace(/:$/, ".") : about;
}
/** What a place in the documentation says first, for a word about it elsewhere. A place is a chapter, or one part of it as in `visits#one-visit`. */
export function opening(at: string): { page: string; part?: string; text: string; to: string } | undefined {
  const [path, id] = at.split("#"), one = library().all.get(path), from = id ? one?.blocks.findIndex(block => block.kind === "heading" && block.id === id) ?? -1 : -1, head = one?.blocks[from];
  if (!one || (id && !head)) return undefined;
  return { page: one.name, part: head?.kind === "heading" ? plain(head.words) : undefined, text: summary(one.blocks.slice(from + 1), one.about), to: `/docs/${at}` };
}
/** One page out of its text. */
export function sheet(path: string, text: string, rest: Pick<Sheet, "group"> & Partial<Sheet>, strange: string[] = []): Sheet {
  const { blocks: [first, ...blocks], strange: odd } = parse(text), title = first?.kind === "heading" && first.level === 1 ? plain(first.words) : "";
  strange.push(...odd.map(what => `${path}: ${what}`), ...(title ? [] : [`${path}: it does not begin with a heading`]));
  return { path, title, name: title, about: "", description: summary(blocks, rest.about), blocks, text, below: [], source: `docs/${path}.md`, ...rest };
}

function load(): Library {
  const strange: string[] = [], { blocks, strange: odd } = parse(read("docs", "README.md")), intro: Words[] = [], groups: Group[] = [], all = new Map<string, Sheet>(); strange.push(...odd.map(what => `README: ${what}`));
  for (const block of blocks.slice(1)) {
    const group = groups.at(-1);
    if (block.kind === "heading") groups.push({ title: plain(block.words), note: "", sheets: [] });
    else if (block.kind === "text") { if (group) group.note = plain(block.words); else intro.push(block.words); }
    else if (block.kind === "list" && group) for (const [line] of block.items) {
      const [link, ...rest] = line?.kind === "text" ? line.words : [], path = typeof link === "object" && "to" in link ? /^([\w-]+)\.md$/.exec(link.to)?.[1] : undefined;
      if (!path) { strange.push(`README: a line that leads to no chapter: ${line?.kind === "text" ? plain(line.words) : ""}`); continue; }
      const own = sheet(path, read("docs", `${path}.md`), { group: group.title, name: plain([link]), about: plain(rest).replace(/^:\s*/, "") }, strange);
      group.sheets.push(own); all.set(path, own);
    }
  }
  const made = (above: string, sheets: (group: string) => Sheet[]) => { const chapter = all.get(above); if (chapter) for (const one of sheets(chapter.group)) { one.above = above; chapter.below.push(one); all.set(one.path, one); } };
  made("install", group => guideSheets().map(({ path, text, ...rest }) => sheet(path, text, { group, ...rest }, strange)));
  made("api", group => referenceSheets().map(({ path, text, ...rest }) => sheet(path, text, { group, ...rest }, strange)));
  return { intro, groups, all, strange };
}
const holder = globalThis as unknown as { __frondsightDocs?: Library };
/** Whoever writes a chapter sees every change at once. */
export const library = (): Library => (process.env.NODE_ENV === "development" ? load() : (holder.__frondsightDocs ??= load()));

/** Every chapter in the order in which somebody would read them, without what is made from the code. */
export const chapters = () => library().groups.flatMap(group => group.sheets);
/** What stands before and after a page: chapters among chapters, and guides among guides. */
export function beside(one: Sheet): { before?: Sheet; after?: Sheet } {
  // By their paths, because in development everything is read anew each time.
  const row = one.above ? library().all.get(one.above)!.below : chapters(), at = row.findIndex(({ path }) => path === one.path);
  return { before: row[at - 1], after: row[at + 1] };
}

/** Where a link in a page leads here. `../sdk/` is handed out by the install itself, and what else the repository has stands at GitHub. The pages in `content/` name addresses of this install, which begin with a slash. */
export function leads(to: string, from: string): string {
  if (/^([a-z]+:|#|\/)/.test(to)) return to;
  const { pathname, hash } = new URL(to, `http://repository/docs/${from}.md`), page = /^\/docs\/(.+)\.md$/.exec(pathname)?.[1];
  if (page) return `/docs${page === "README" ? "" : `/${page}`}${hash}`;
  return pathname === "/CHANGELOG.md" ? "/news" : pathname.startsWith("/sdk/") ? pathname : `${REPOSITORY}/blob/main${pathname}${hash}`;
}

/** Whose address and whose site stand in the examples. */
export interface Filling { address?: string; site?: string }
/** The address of this install and the id of a site in place of the made-up ones. In `s|address|...|` the made-up one is what `sed` looks for. */
export const fill = (text: string, { address, site }: Filling) => { const filled = address ? text.replace(/(?<!s\|)https:\/\/analytics\.example\.com/g, address) : text; return site ? filled.replaceAll("your-site-id", site) : filled; };

/** What a page of the documentation shows below a chapter, as lines of its text. */
const LISTS: Record<string, () => string> = { install: GUIDE_LINES, api: REFERENCE_LINES };
/** A page as Markdown for programs, whose links work from its own address. */
export function markdown(one: Sheet, filling: Filling): string {
  const text = one.text.replace(/\]\((\.\.\/[^)\s]+)\)/g, (link, to: string) => { const there = leads(to, one.path); return there.startsWith("/docs") ? link : `](${there.startsWith("/") ? `${filling.address ?? ""}${there}` : there})`; });
  const lists = LISTS[one.path];
  return fill(lists ? `${text.trimEnd()}\n\n${lists()}\n` : text, one.group === OWN ? {} : filling);
}
/** The list of all chapters, the same way. */
export function contents(filling: Filling): string { return fill(read("docs", "README.md"), filling); }
