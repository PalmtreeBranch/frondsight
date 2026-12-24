import type { ReactNode } from "react";
import { cx, ui } from "@/components/app/ui";
import { plain, type Block, type Words } from "@/lib/docs/markdown.ts";
import { fill, leads, type Filling } from "@/lib/docs/read.ts";
import { Code } from "./code";
import styles from "./docs.module.css";

/** Where a text stands, and for whom. */
export interface Around { /** The page it is from, for its links. */ from: string; filling: Filling; /** Where a link leads, or nothing when there is no such place here. */ way: (to: string) => string | undefined; place?: (said: string) => string | undefined }

/** A piece of code as long as this has room on a line of its own, on a phone too. */
const FITS = 26;
/**
 * Where a piece of code among words may go on in the next line: after a gap, a long host after a dot, and an address or whatever else is long after a
 * slash or a sign such as =. A browser would tear it after a hyphen and a question mark as well. So --dry and ?utm_source stay in one piece,
 * a date does, and a bracket at either end stays with what is beside it. In a table on a phone a name such as data-click-ids gives way, because the
 * sentence beside it needs the room more.
 */
const written = (code: string): ReactNode => {
  const out: ReactNode[] = [];
  for (const word of code.length <= 12 ? [code] : code.match(/^[[{(]+\s+\S+|\S+(?:\s+[\])}]+)+$|\S+|\s+/g) ?? []) {
    const after = word.length <= 20 || /\s/.test(word) ? undefined : /^[a-z\d-]+(?:\.[a-z\d-]+){2,}$/.test(word) ? /(?<=\.)/
      : word.length > FITS || /^(?:[a-z]+:\/)?\/./.test(word) ? /(?<=[^/:]\/|[@=&(])(?=[\w:{"<])|(?<=,)(?=[a-z{"])/ : undefined;
    for (const [i, part] of (after ? word.split(after) : [word]).entries()) {
      if (i) out.push(<wbr key={out.length} />);
      if (part.length <= FITS && /[-?\s]./.test(part)) out.push(<span key={out.length} className={cx(styles.whole, part.length > 12 && !/^[-?]/.test(part) && styles.gives)}>{part}</span>);
      else if (typeof out.at(-1) === "string") out[out.length - 1] += part; else out.push(part);
    }
  }
  return out;
};

/** A link in a sentence, which has a line below it as well as a colour of its own. */
export const saying = cx(ui.link, styles.said);
export function Say({ words, around }: { words: Words; around: Around }): ReactNode {
  return words.map((word, i) => {
    if (typeof word === "string") return fill(word, around.filling).replace(/(\d) (?=(?:kB|MB|GB|TB|ms)\b)/g, "$1\u00a0");
    if ("code" in word) return <code key={i}>{written(fill(word.code, around.filling))}</code>;
    if ("em" in word) return <em key={i}><Say words={word.em} around={around} /></em>;
    if ("strong" in word) { const place = around.place?.(plain(word.strong)), strong = <strong key={i}><Say words={word.strong} around={around} /></strong>; return place ? <a key={i} className={saying} href={place}>{strong}</a> : strong; }
    // Only a picture that this install has itself, because nothing on these pages may ask another server for something.
    if ("picture" in word) return word.picture.startsWith("/") ? <img key={i} src={word.picture} alt={word.alt} loading="lazy" /> : word.alt;
    const to = around.way(leads(fill(word.to, around.filling), around.from)), words = <Say words={word.words} around={around} />;
    return to ? <a key={i} className={saying} href={to}>{words}</a> : <span key={i}>{words}</span>;
  });
}

/** The name of a field, what kind it is and what it says, as the pages of the API write it: `name` (kind): sentence. */
function fieldIn([first]: Block[]): { name: string; kind: string; words: Words } | undefined {
  if (first?.kind !== "text") return undefined;
  const [name, said, ...rest] = first.words, told = typeof said === "string" ? /^ \(([^()]+)\): /.exec(said) : null;
  return typeof name === "object" && "code" in name && told ? { name: name.code, kind: told[1], words: [(said as string).slice(told[0].length), ...rest] } : undefined;
}

/** Guides give a file its name in bold right above its lines. The two belong together, as do a sentence and the list or table it leads to. */
export function Blocks({ blocks, around, about }: { blocks: Block[]; around: Around; /** What the last heading said, for whoever hears the page. */ about: string }): ReactNode {
  let said = about, tables = 0;
  return blocks.map((block, i) => {
    if (block.kind === "heading") {
      const Heading = `h${Math.min(6, block.level)}` as "h2"; said = plain(block.words); tables = 0;
      return <Heading key={i} id={block.id}><a href={`#${block.id}`}><Say words={block.words} around={{ ...around, place: undefined }} /></a></Heading>;
    }
    if (block.kind === "text") return <p key={i}><Say words={block.words} around={around} /></p>;
    if (block.kind === "code") return <Code key={i} code={fill(block.code, around.filling)} language={block.language} about={`${said}, lines to copy`} />;
    // Our guides quote nobody. What stands behind a > in them is a word on the side, such as that something is new.
    if (block.kind === "quote") return <div key={i} role="note" className={styles.note}><Blocks blocks={block.blocks} around={around} about={said} /></div>;
    if (block.kind === "list" && block.items.every(fieldIn)) return <ul key={i} className={styles.fields}>{block.items.map((item, i) => {
      const { name, kind, words } = fieldIn(item)!; return <li key={i}><code>{name}</code> <span>{kind}</span><p><Say words={words} around={around} /></p>{item.length > 1 && <Blocks blocks={item.slice(1)} around={around} about={said} />}</li>;
    })}</ul>;
    if (block.kind === "list") {
      const List = block.first === undefined ? "ul" : "ol";
      return <List key={i} start={block.first === 1 ? undefined : block.first} className={block.boxes ? styles.boxes : undefined}>{block.items.map((item, i) => <li key={i}>{item.length === 1 && item[0].kind === "text" ? <Say words={item[0].words} around={around} /> : <Blocks blocks={item} around={around} about={said} />}</li>)}</List>;
    }
    // A column of short words, such as Yes, takes no more room than they need, and leaves the rest to the sentences beside it.
    const short = block.head.map((head, i) => ([head, ...block.rows.map(row => row[i] ?? [])].every(cell => plain(cell).length <= 10) ? styles.short : undefined));
    // And a cell with two or three words is not torn for the sake of a long one beside it.
    const like = (cell: Words, i: number) => short[i] ?? (plain(cell).length <= 20 ? styles.brief : undefined);
    // Whoever hears the page tells two tables under one heading apart by their number.
    return <div key={i} className={`${ui.tableScroll} ${styles.table}`} tabIndex={0} role="region" aria-label={`${said}, ${++tables > 1 ? `table ${tables}` : "a table"}`}><table>
      {/* Markdown needs that row also where the columns have no names. */}
      {block.head.some(cell => cell.length) && <thead><tr>{block.head.map((cell, i) => (cell.length ? <th key={i} className={short[i]} scope="col"><Say words={cell} around={around} /></th> : <td key={i} className={short[i]} />))}</tr></thead>}
      <tbody>{block.rows.map((row, i) => <tr key={i}>{row.map((cell, i) => (i ? <td key={i} className={like(cell, i)}><Say words={cell} around={around} /></td> : <th key={i} className={like(cell, i)} scope="row"><Say words={cell} around={around} /></th>))}</tr>)}</tbody>
    </table></div>;
  });
}
