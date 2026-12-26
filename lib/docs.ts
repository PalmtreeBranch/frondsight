import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DOC_PATHS, DOC_SECTIONS, DOC_SLUGS, DOCS, docMetaBySlug, type DocMeta } from "./docs-list.ts";

export { DOC_PATHS, DOC_SECTIONS, DOC_SLUGS, DOCS, docMetaBySlug, type DocMeta };

export type Inline =
  | string
  | { kind: "strong"; children: Inline[] }
  | { kind: "em"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; external: boolean; children: Inline[] };

export type MdBlock =
  | { kind: "heading"; level: 2 | 3 | 4; id: string; children: Inline[] }
  | { kind: "paragraph"; children: Inline[] }
  | { kind: "code"; language: string; code: string }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "blockquote"; blocks: MdBlock[] }
  | { kind: "table"; head: Inline[][]; rows: Inline[][][] }
  | { kind: "hr" };

export interface ParsedDoc {
  meta: DocMeta;
  title: string;
  lead: Inline[];
  headings: { level: 2 | 3; id: string; text: string }[];
  blocks: MdBlock[];
}

const REPO_BLOB = "https://github.com/PalmtreeBranch/frondsight/blob/main/";

/** GitHub-compatible heading anchor slugifier matching internal markdown links. */
export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

function rewriteHref(raw: string): { href: string; external: boolean } {
  const href = raw.trim();
  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) return { href, external: /^https?:\/\//i.test(href) };
  if (href.startsWith("#")) return { href, external: false };
  if (href.startsWith("../")) return { href: `${REPO_BLOB}${href.slice(3)}`, external: true };
  const [file, hash] = href.split("#");
  if (file.endsWith(".md")) {
    const slug = file.replace(/^\.\//, "").replace(/\.md$/, "");
    if (DOC_SLUGS.has(slug)) return { href: `/docs/${slug}${hash ? `#${hash}` : ""}`, external: false };
    return { href: `${REPO_BLOB}docs/${file}${hash ? `#${hash}` : ""}`, external: true };
  }
  return { href: href.startsWith("/") ? href : `/docs/${href}`, external: false };
}

function inlinePlain(nodes: Inline[]): string {
  return nodes.map(node => (typeof node === "string" ? node : node.kind === "code" ? node.text : inlinePlain(node.children))).join("");
}

/** Parses inline markdown (code spans, links, bold, italic) safely into AST nodes. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  const pushText = (chunk: string) => {
    if (!chunk) return;
    if (typeof out.at(-1) === "string") out[out.length - 1] = `${out.at(-1) as string}${chunk}`;
    else out.push(chunk);
  };
  while (i < text.length) {
    // Inline code
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) { out.push({ kind: "code", text: text.slice(i + 1, end) }); i = end + 1; continue; }
    }
    // Link: [label](url) — skip image prefix if any
    if (text[i] === "[") {
      const close = findClosingBracket(text, i);
      if (close > i && text[close + 1] === "(") {
        const end = text.indexOf(")", close + 2);
        if (end > close + 2) {
          const label = text.slice(i + 1, close), rawHref = text.slice(close + 2, end);
          const { href, external } = rewriteHref(rawHref);
          out.push({ kind: "link", href, external, children: parseInline(label) });
          i = end + 1;
          continue;
        }
      }
    }
    // Bold: **text**
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) { out.push({ kind: "strong", children: parseInline(text.slice(i + 2, end)) }); i = end + 2; continue; }
    }
    // Italic: *text*
    if (text[i] === "*" && text[i + 1] !== " " && text[i + 1] !== "*") {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1 && text[end - 1] !== " ") { out.push({ kind: "em", children: parseInline(text.slice(i + 1, end)) }); i = end + 1; continue; }
    }
    pushText(text[i]);
    i++;
  }
  return out;
}

function findClosingBracket(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "`") { const end = text.indexOf("`", i + 1); if (end > i) { i = end; continue; } }
    if (text[i] === "[") depth++;
    else if (text[i] === "]") { depth--; if (depth === 0) return i; }
  }
  return -1;
}

const isTableDivider = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
const splitTableRow = (line: string): string[] => {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "", inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "`") { inCode = !inCode; cur += trimmed[i]; }
    else if (trimmed[i] === "\\" && trimmed[i + 1] === "|") { cur += "|"; i++; }
    else if (trimmed[i] === "|" && !inCode) { cells.push(cur.trim()); cur = ""; }
    else cur += trimmed[i];
  }
  cells.push(cur.trim());
  return cells;
};

export function parseMarkdown(source: string, meta: DocMeta): ParsedDoc {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let title = meta.title;
  const blocks: MdBlock[] = [];
  const headings: { level: 2 | 3; id: string; text: string }[] = [];
  const seenIds = new Map<string, number>();

  const uniqueId = (raw: string) => {
    const base = slugifyHeading(raw) || "section";
    const n = seenIds.get(base) ?? 0;
    seenIds.set(base, n + 1);
    return n === 0 ? base : `${base}-${n}`;
  };

  const parseBlockRange = (input: string[], topLevel: boolean): MdBlock[] => {
    const out: MdBlock[] = [];
    let idx = 0;
    while (idx < input.length) {
      const line = input[idx];
      if (!line.trim()) { idx++; continue; }

      // Fenced code block
      const fence = /^```([^\s`]*)\s*$/.exec(line);
      if (fence) {
        const lang = fence[1] || "text", codeLines: string[] = [];
        idx++;
        while (idx < input.length && !/^```\s*$/.test(input[idx])) { codeLines.push(input[idx]); idx++; }
        if (idx < input.length) idx++;
        out.push({ kind: "code", language: lang, code: codeLines.join("\n") });
        continue;
      }

      // Headings
      const head = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
      if (head) {
        const level = head[1].length, children = parseInline(head[2]);
        idx++;
        if (level === 1 && topLevel) { title = inlinePlain(children); continue; }
        const hLevel = (Math.min(4, Math.max(2, level)) as 2 | 3 | 4), text = inlinePlain(children), id = uniqueId(text);
        if (topLevel && (hLevel === 2 || hLevel === 3)) headings.push({ level: hLevel, id, text });
        out.push({ kind: "heading", level: hLevel, id, children });
        continue;
      }

      // Horizontal rule
      if (/^\s*([-*_])\s*\1\s*\1(?:\s|\1)*$/.test(line)) { out.push({ kind: "hr" }); idx++; continue; }

      // Blockquote
      if (/^\s*>\s?/.test(line)) {
        const quote: string[] = [];
        while (idx < input.length && /^\s*>\s?/.test(input[idx])) { quote.push(input[idx].replace(/^\s*>\s?/, "")); idx++; }
        out.push({ kind: "blockquote", blocks: parseBlockRange(quote, false) });
        continue;
      }

      // Table
      if (line.includes("|") && idx + 1 < input.length && isTableDivider(input[idx + 1])) {
        const headRow = splitTableRow(line).map(parseInline);
        idx += 2;
        const rows: Inline[][][] = [];
        while (idx < input.length && input[idx].trim() && input[idx].includes("|")) {
          rows.push(splitTableRow(input[idx]).map(parseInline));
          idx++;
        }
        out.push({ kind: "table", head: headRow, rows });
        continue;
      }

      // Lists (unordered or ordered)
      const ul = /^\s*[-*+]\s+(.*)$/.exec(line), ol = /^\s*\d+\.\s+(.*)$/.exec(line);
      if (ul || ol) {
        const ordered = !!ol, match = ordered ? /^\s*\d+\.\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
        const items: Inline[][] = [];
        while (idx < input.length) {
          const item = match.exec(input[idx]);
          if (!item) break;
          const parts = [item[1].trim()];
          idx++;
          while (idx < input.length && input[idx].trim() && !match.test(input[idx]) && !/^```|^#{1,4}\s|^\s*>\s?/.test(input[idx]) && !/^\s*[-*+]\s+|^\s*\d+\.\s+/.test(input[idx])) {
            parts.push(input[idx].trim());
            idx++;
          }
          items.push(parseInline(parts.join(" ")));
        }
        out.push({ kind: "list", ordered, items });
        continue;
      }

      // Paragraph
      const para: string[] = [];
      while (
        idx < input.length &&
        input[idx].trim() &&
        !/^```|^#{1,4}\s|^\s*>\s?|^\s*[-*+]\s+|^\s*\d+\.\s+/.test(input[idx]) &&
        !(input[idx].includes("|") && idx + 1 < input.length && isTableDivider(input[idx + 1]))
      ) {
        para.push(input[idx].trim());
        idx++;
      }
      if (para.length) out.push({ kind: "paragraph", children: parseInline(para.join(" ")) });
      else idx++;
    }
    return out;
  };

  blocks.push(...parseBlockRange(lines, true));

  let lead: Inline[] = [];
  if (blocks[0]?.kind === "paragraph") {
    lead = blocks[0].children;
    blocks.shift();
  }
  return { meta, title, lead, headings, blocks };
}

const cache = new Map<string, ParsedDoc>();

/** Loads and parses a whitelisted markdown guide from `docs/<slug>.md`. */
export function readDoc(slug: string): ParsedDoc | undefined {
  const meta = docMetaBySlug(slug);
  if (!meta) return undefined;
  const hit = cache.get(slug);
  if (hit) return hit;
  const file = join(process.cwd(), "docs", `${slug}.md`);
  const parsed = parseMarkdown(readFileSync(file, "utf8"), meta);
  cache.set(slug, parsed);
  return parsed;
}
