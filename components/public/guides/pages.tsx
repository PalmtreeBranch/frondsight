import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ui } from "@/components/app/ui";
import { hosted, publicUrl } from "@/lib/core/env.ts";
import { demoOpen } from "@/lib/demo/open.ts";
import { plain, type Block } from "@/lib/docs/markdown.ts";
import { date } from "@/lib/format.ts";
import { compares, isFresh, pieceOf, shelf, type Piece, type Shelf } from "@/lib/guides.ts";
import { operator } from "@/lib/operator.ts";
import { REPOSITORY } from "@/lib/repository.ts";
import { Blocks, Say, saying, type Around } from "../docs/blocks";
import docs from "../docs/docs.module.css";
import { wayOut } from "../docs/frame";
import { reading } from "../docs/reading.ts";
import { publicMetadata } from "../metadata.ts";
import { Start } from "../offer";
import { Structured } from "../structured";
import styles from "./guides.module.css";

const SHELVES: Record<Shelf, { title: string; name: string; lead: string; description: string }> = {
  guides: { name: "Guides", title: "Guides", lead: "One question each, with the steps to the answer, how to read it, and what it cannot tell you.", description: "Which channel brings customers who pay, where people stop on the way there, why they leave: one question each, with the steps to the answer." },
  compare: { name: "Comparisons", title: "FrondSight or another tool", lead: "Who should stay with the other one, what it does better, and what we do better. We make FrondSight, so check what we say: each line has its source and the day we looked.", description: "FrondSight next to other analytics tools, row by row: prices, cookies, payments, exports. Every line has its source and the day we looked." },
};
const day = (at: string) => date(`${at}T12:00:00Z`, "UTC");
export const shelfMetadata = (name: Shelf): Metadata => publicMetadata(`/${name}`, SHELVES[name].title, SHELVES[name].description);
export function pieceMetadata(name: Shelf, wanted: string): Metadata {
  const one = (hosted() ? pieceOf(name, wanted) : undefined) ?? notFound(), said = publicMetadata(one.path, one.title, one.description);
  return { ...said, ...(said.openGraph && { openGraph: { ...said.openGraph, type: "article", modifiedTime: one.day } }) };
}

/** All guides, or all comparisons. Of a comparison it says first for whom the other tool is the better one. */
export function ShelfPage({ name }: { name: Shelf }) {
  if (!hosted()) notFound();
  const { title, lead } = SHELVES[name];
  return <article className={docs.news} data-arc-density="comfortable">
    <header><h1>{title}</h1><p>{lead}</p></header>
    <ul className={styles.list}>{shelf(name).map(one => <li key={one.name}><h2><a href={one.path}>{one.title}</a></h2><p>{one.who || one.description}</p></li>)}</ul>
  </article>;
}

/**
 * Where a link of a guide leads. `app:/sources?by=campaign` is a place in the app: for somebody with a site it is their own, and
 * for everybody else that of the demo. Where there is no demo the words stand there without a link.
 */
async function lead(from: string): Promise<{ around: Around; own?: string }> {
  const { site, filling, place } = await reading(), base = site ? `/${site.id}` : demoOpen() ? "/demo" : undefined;
  return { own: site?.name, around: { from, filling, place, way: to => (to.startsWith("app:") ? base && `${base}${to.slice(4).replace(/^\/(?=\?|$)/, "")}` : to) } };
}

export async function PiecePage({ name, wanted }: { name: Shelf; wanted: string }) {
  const one = (hosted() ? pieceOf(name, wanted) : undefined) ?? notFound(), { around, own } = await lead(one.path), others = shelf(name).filter(other => other.name !== wanted).slice(0, 3), { href, label } = wayOut(one.title);
  // The headings that a table or a list stands below name them for whoever hears the page.
  const parts: Block[][] = []; for (const block of one.blocks) if (compares(block) || !parts.length || compares(parts.at(-1)![0])) parts.push([block]); else parts.at(-1)!.push(block);
  return <article className={docs.news} data-arc-density="comfortable">
    <Known one={one} />
    <div className={docs.text}>
      <header><p className={docs.back}><a href={`/${name}`}>← {SHELVES[name].name}</a></p><h1>{one.title}</h1>{own && one.text.includes("](app:") && <p className={docs.note}>The links into the app lead to {own}.</p>}</header>
      {parts.map((blocks, i) => (compares(blocks[0]) ? <Compared key={i} table={blocks[0]} tool={one.tool} around={around} /> : <Blocks key={i} blocks={blocks} around={around} about={one.title} />))}
      <h2 id="more">{name === "guides" ? "Other questions" : "Next to other tools"}</h2>
      <ul>{others.map(other => <li key={other.name}><a className={saying} href={other.path}>{other.title}</a></li>)}</ul>
      <footer className={docs.foot}>
        <ul className={docs.ends}><li>{name === "guides" ? "Written" : "Looked over"} on {day(one.day)}</li><li><a href={`${REPOSITORY}/edit/main/${one.source}`}>Change this page</a></li><li>Something wrong here? <a href={href}>{label[0].toUpperCase()}{label.slice(1)}.</a></li></ul>
      </footer>
    </div>
    <div className={styles.start}><Start field /></div>
  </article>;
}

/** The table that compares: what, we, they. Below what we say about somebody else stands where they say it, and when that was. */
function Compared({ table, tool, around }: { table: Block & { kind: "table" }; tool: string; around: Around }) {
  return <div className={`${ui.tableScroll} ${docs.table} ${styles.compared}`} tabIndex={0} role="region" aria-label={`FrondSight and ${tool}, a table`}><table>
    <thead><tr><th scope="col"><span className={ui.unseen}>What</span></th><th scope="col">FrondSight</th><th scope="col">{tool}</th></tr></thead>
    <tbody>{table.rows.map(([what, we, they, where, looked]) => { const at = plain(looked), about = plain(what), old = /^Price/.test(about) && !isFresh(at); return <tr key={about}>
      <th scope="row"><Say words={what} around={around} /></th><td><Say words={we} around={around} /></td>
      <td>{old ? `We looked at their prices on ${day(at)}. That is too long ago to repeat them here.` : <Say words={they} around={around} />}<small><a className={saying} href={plain(where)} rel="nofollow noreferrer">Their page</a>{!old && `, ${day(at)}`}</small></td>
    </tr>; })}</tbody>
  </table></div>;
}

/** What search engines may show: the title, the day, and what it stands below. No rating and no review, because there is none. */
function Known({ one }: { one: Piece }) {
  const address = publicUrl(), who = operator(); if (!address) return null;
  const way = [{ name: SHELVES[one.shelf].name, item: `${address}/${one.shelf}` }, { name: one.title, item: `${address}${one.path}` }], by = who ? { "@type": "Organization", name: who.name, url: address } : undefined;
  return <Structured data={{ "@graph": [
    { "@type": "Article", headline: one.title, description: one.description, url: `${address}${one.path}`, dateModified: one.day, inLanguage: "en", author: by, publisher: by },
    { "@type": "BreadcrumbList", itemListElement: way.map((entry, i) => ({ "@type": "ListItem", position: i + 1, ...entry })) },
  ] }} />;
}
