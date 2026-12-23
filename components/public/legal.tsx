import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { cx, ui } from "@/components/app/ui";
import { hosted } from "@/lib/core/env.ts";
import { isWords, type Block, type Item, type Part, type Words } from "@/lib/legal/shape.ts";
import { legalText, NOT_READY, type TextName } from "@/lib/legal/texts.ts";
import styles from "./legal.module.css";
import { publicMetadata } from "./metadata.ts";

const ABOUT: Record<TextName, string> = {
  terms: "The contract for FrondSight as a service: what you get, what it costs, and how to leave.",
  privacy: "What we know about you, what for, for how long, and who gets it.",
  dpa: "The agreement between controller and processor, with the standard contractual clauses of the European Commission.",
};

/** Without `HOSTED` there is no such page. */
export function legalMetadata(name: TextName): Metadata {
  if (!hosted()) notFound();
  const text = legalText(name);
  return text ? publicMetadata(`/${name}`, text.title, ABOUT[name]) : { title: "Not ready yet" };
}

/** One of the legal texts with its contents. It is made from the same parts as the plain text that is stored with an agreement. */
export function LegalPage({ name }: { name: TextName }) {
  if (!hosted()) notFound();
  const text = legalText(name);
  if (!text) return <article className={styles.page}><header className={styles.head}><h1>Not ready yet</h1><p>{NOT_READY}</p></header></article>;
  const contents = <Contents parts={text.parts} />;
  return <article className={styles.page} data-arc-density="comfortable">
    <header className={styles.head}>
      <h1>{text.title}</h1>
      <Blocks blocks={text.blocks} about={text.title} />
      <p className={styles.save}><a className={ui.link} href={`/${name}/text`} download>Save as a text file</a></p>
    </header>
    <nav className={styles.fold} aria-label="Contents"><details><summary>Contents</summary>{contents}</details></nav>
    <nav className={styles.aside} aria-label="Contents">{contents}</nav>
    <div className={styles.text}>{text.parts.map(part => <Chapter key={part.id} part={part} level={2} />)}</div>
  </article>;
}

/** Everything with a number, down to the clauses. */
const Contents = ({ parts }: { parts: Part[] }) => <ul>{parts.map(({ id, number, title, parts }) => {
  const inside = parts?.filter(part => part.number) ?? [];
  return <li key={id}><a href={`#${id}`}><Name number={number} title={title} /></a>{inside.length > 0 && <Contents parts={inside.map(part => ({ ...part, parts: undefined }))} />}</li>;
})}</ul>;
/** The number and the space are one text, or a screen reader reads "1.Who the contract is with". */
const Name = ({ number, title }: Pick<Part, "number" | "title">) => <>{number && <span>{title ? `${number} ` : number}</span>}{title}</>;

function Chapter({ part: { id, number, title, blocks, parts }, level }: { part: Part; level: 2 | 3 | 4 }) {
  const Heading = `h${level}` as const;
  return <section aria-labelledby={id}>
    <Heading id={id}><a href={`#${id}`}><Name number={number} title={title} /></a></Heading>
    <Blocks blocks={blocks} about={title} />
    {parts?.map(part => <Chapter key={part.id} part={part} level={level === 2 ? 3 : 4} />)}
  </section>;
}

/** A table with large letters on a small screen scrolls in a box of its own, by keyboard too, and the page stays as wide as the screen. */
const Blocks = ({ blocks, about }: { blocks: Block[]; about: string }): ReactNode => blocks.map((block, i) => {
  if (isWords(block)) return <p key={i}><Say words={block} /></p>;
  if ("list" in block) return <List key={i} items={block.list} />;
  return <div key={i} className={ui.tableScroll} tabIndex={0} role="region" aria-label={about}><table>
    <thead><tr>{block.head.map(cell => <th key={cell} scope="col">{cell}</th>)}</tr></thead>
    <tbody>{block.rows.map(([first, ...rest], i) => <tr key={i}><th scope="row"><Say words={first} /></th>{rest.map((cell, i) => <td key={i}><Say words={cell} /></td>)}</tr>)}</tbody>
  </table></div>;
});
function List({ items }: { items: Item[] }) {
  if (items[0]?.label) return <dl>{items.map(({ label, words }, i) => <div key={i}><dt>{label}</dt><dd><Say words={words} /></dd></div>)}</dl>;
  return <ul className={cx(items[0]?.mark && styles.marked)}>{items.map(({ mark, words, list }, i) => <li key={i}>{mark && <span>{mark} </span>}<div><Say words={words} />{list && <List items={list} />}</div></li>)}</ul>;
}
const Say = ({ words }: { words: Words }): ReactNode => (typeof words === "string" ? words : words.map((word, i) => (typeof word === "string" ? word : <a key={i} className={ui.link} href={word.to}>{word.text}</a>)));
