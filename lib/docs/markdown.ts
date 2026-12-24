/**
 * Reads the Markdown that our own guides use, and nothing else: headings, paragraphs, lists, tables, quotes, code, bold, italic,
 * links and pictures. What it does not know stands in `strange`, and a test fails, so that no page looks odd in silence. HTML is text.
 */
export type Word = string | { code: string } | { strong: Words } | { em: Words } | { to: string; words: Words } | { picture: string; alt: string };
export type Words = Word[];
export type Block =
  | { kind: "heading"; level: number; id: string; words: Words }
  | { kind: "text"; words: Words }
  | { kind: "list"; /** The first number, for one that is counted. */ first?: number; /** Things to tick off. */ boxes?: boolean; items: Block[][] }
  | { kind: "table"; head: Words[]; rows: Words[][] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "code"; language: string; code: string };
export interface Parsed { blocks: Block[]; strange: string[] }

/** The text of a few words, without what makes them stand out. */
export const plain = (words: Words): string => words.map(word => (typeof word === "string" ? word : "code" in word ? word.code : "strong" in word ? plain(word.strong) : "em" in word ? plain(word.em) : "to" in word ? plain(word.words) : word.alt)).join("");
/** The address GitHub gives a heading. */
export const anchor = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

/** Where a run of these signs ends that began at `from`, leaving out what stands in code. */
function closing(text: string, sign: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "`") { const [run] = /^`+/.exec(text.slice(i))!, end = text.indexOf(run, i + run.length); if (end < 0) return -1; i = end + run.length - 1; }
    else if (text.startsWith(sign, i)) return i;
  }
  return -1;
}

function inline(text: string, strange: string[]): Words {
  const words: Words = [], say = (part: string) => { const last = words.length - 1; if (typeof words[last] === "string") words[last] += part; else if (part) words.push(part); };
  const odd = (what: string) => strange.push(`${what}: ${text.slice(0, 80)}`);
  for (let i = 0; i < text.length;) {
    const rest = text.slice(i), code = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest);
    if (code) { words.push({ code: code[2].replace(/^ (.*`.*) $/, "$1") }); i += code[0].length; continue; }
    if (rest.startsWith("**")) { const end = closing(text, "**", i + 2); if (end > 0) { words.push({ strong: inline(text.slice(i + 2, end), strange) }); i = end + 2; continue; } odd("bold without an end"); }
    else if (/^\*\S/.test(rest)) { const end = closing(text, "*", i + 1); if (end > 0) { words.push({ em: inline(text.slice(i + 1, end), strange) }); i = end + 1; continue; } }
    const picture = rest.startsWith("!["), from = i + (picture ? 2 : 1);
    if (picture || rest[0] === "[") {
      const end = closing(text, "]", from), to = end > 0 ? /^\]\(([^()\s]+)\)/.exec(text.slice(end)) : null;
      if (to) { const said = text.slice(from, end); words.push(picture ? { picture: to[1], alt: said } : { to: to[1], words: inline(said, strange) }); i = end + to[0].length; continue; }
      odd("a bracket that is no link");
    }
    const address = /^https?:\/\/[^\s<>()]*[^\s<>().,:;!?]/.exec(rest);
    if (address && !/\w/.test(text[i - 1] ?? "")) { words.push({ to: address[0], words: [address[0]] }); i += address[0].length; continue; }
    if (/^(<[a-z/!]|\\|&#?\w+;|~~|`)/i.test(rest)) odd("a sign that is not known");
    if (/^_[^\s_][^_]*_(?!\w)/.test(rest) && !/\w/.test(text[i - 1] ?? "")) odd("lines below for italic");
    say(text[i]); i++;
  }
  return words;
}

/** One line of a table. A bar inside a cell is written `\|`, as at GitHub. */
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll("\\|", "|"));

export function parse(text: string): Parsed {
  const strange: string[] = [], seen = new Map<string, number>();
  const read = (lines: string[]): Block[] => {
    const blocks: Block[] = [];
    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const heading = /^(#{1,6}) +(.+?) *$/.exec(line), fence = /^```([\w-]*)$/.exec(line), mark = /^(-|\d+\.) +/.exec(line);
      if (heading) {
        const words = inline(heading[2], strange), id = anchor(plain(words)), again = seen.get(id) ?? 0; seen.set(id, again + 1);
        blocks.push({ kind: "heading", level: heading[1].length, id: again ? `${id}-${again}` : id, words }); i++;
      } else if (fence) {
        const end = lines.findIndex((other, at) => at > i && other === "```"); if (end < 0) strange.push("code without an end");
        blocks.push({ kind: "code", language: fence[1] || "text", code: lines.slice(i + 1, end < 0 ? undefined : end).join("\n") }); i = end < 0 ? lines.length : end + 1;
      } else if (mark) {
        const counted = mark[1] !== "-", items: Block[][] = []; let boxes = false;
        for (let own: RegExpExecArray | null; i < lines.length && (own = (counted ? /^\d+\. +/ : /^- +/).exec(lines[i]));) {
          const wide = own[0].length, inside = [lines[i].slice(wide)]; i++;
          while (i < lines.length && (/^\s*$/.test(lines[i]) ? new RegExp(`^ {${wide}}`).test(lines.slice(i).find(other => other.trim()) ?? "") : lines[i].startsWith(" ".repeat(wide)))) { inside.push(lines[i].slice(wide)); i++; }
          if (/^\[[ x]\] /.test(inside[0])) { boxes = true; inside[0] = inside[0].slice(4); }
          items.push(read(inside));
          // Items with air between them are still one list.
          const next = lines.findIndex((other, at) => at >= i && other.trim()); if (next > i && (counted ? /^\d+\. / : /^- /).test(lines[next])) i = next;
        }
        blocks.push({ kind: "list", ...(counted && { first: parseInt(mark[1]) }), ...(boxes && { boxes }), items });
        if (lines[i]?.trim() && !/^(#|\||>|```|-|\d+\.)/.test(lines[i])) strange.push(`a line that hangs on to a list: ${lines[i].slice(0, 80)}`);
      } else if (line.startsWith(">")) {
        const inside: string[] = []; for (; lines[i]?.startsWith(">"); i++) inside.push(lines[i].replace(/^> ?/, ""));
        const own = read(inside); blocks.push({ kind: "quote", blocks: own });
        if (!own.length || own.some(block => block.kind === "heading") || lines[i]?.trim()) strange.push(`a quote that is empty, has a heading or no empty line after it: ${line.slice(0, 80)}`);
      } else if (line.startsWith("|") && /^\|(?: *:?-+:? *\|)+$/.test(lines[i + 1] ?? "")) {
        const head = cells(line).map(cell => inline(cell, strange)), rows: Words[][] = [];
        for (i += 2; lines[i]?.startsWith("|"); i++) { const row = cells(lines[i]); if (row.length !== head.length) strange.push(`a row with ${row.length} cells below ${head.length} headings: ${lines[i].slice(0, 80)}`); rows.push(row.map(cell => inline(cell, strange))); }
        blocks.push({ kind: "table", head, rows });
      } else {
        const said: string[] = [];
        for (; lines[i]?.trim() && !/^(#{1,6} |```|\||>|- |\d+\. )/.test(said.length ? lines[i] : ""); i++) said.push(lines[i]);
        if (/^(\s|\||\+ |\* |~~~|#|(?:[-*_] *){3,}$|\[[^\]]+\]:)/.test(said[0]) || said.some(other => /( {2}|\\)$/.test(other)) || /^(=+|-+)$/.test(said[1] ?? "")) strange.push(`the beginning of something that is not known: ${said[0].slice(0, 80)}`);
        blocks.push({ kind: "text", words: inline(said.map(other => other.trim()).join(" "), strange) });
      }
    }
    return blocks;
  };
  return { blocks: read(text.replace(/\r/g, "").split("\n")), strange };
}
