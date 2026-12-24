import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Fragment, type ReactNode } from "react";
import { ui } from "@/components/app/ui";
import { signInPath } from "@/lib/auth/rules.ts";
import { hosted, publicUrl } from "@/lib/core/env.ts";
import { plain, type Block } from "@/lib/docs/markdown.ts";
import { placeOf } from "@/lib/docs/places.ts";
import { beside, leads, library, OWN, type Sheet } from "@/lib/docs/read.ts";
import { tryingOf, type Trying } from "@/lib/docs/trying.ts";
import { operator } from "@/lib/operator.ts";
import { REPOSITORY } from "@/lib/repository.ts";
import { publicMetadata } from "../metadata.ts";
import { reader } from "../signed-in.ts";
import { Structured } from "../structured";
import { Blocks, Say, saying, type Around } from "./blocks";
import { Choose } from "./choose";
import styles from "./docs.module.css";
import { noteOf, partsOf, wayOut } from "./frame";
import { reading, type Reading } from "./reading.ts";
import { Search } from "./search";
import { Try } from "./try";

/** Whoever has to sign in first hears nothing before that, not even a title: which chapters there are says which version runs. */
export async function sheetMetadata(path: string): Promise<Metadata> {
  await reader(); const one = library().all.get(path) ?? notFound(), said = publicMetadata(`/docs/${path}`, one.title, one.description);
  return { ...said, ...(said.alternates && { alternates: { ...said.alternates, types: { "text/markdown": `/docs/${path}.md` } } }) };
}

/** What a chapter needs to know about whoever reads it. In the chapters for a server of one's own the address stays the made-up one. */
export const around = ({ filling, way, place }: Reading, one: Pick<Sheet, "path" | "group">): Around => ({ from: one.path, way, place, filling: one.group === OWN ? {} : filling });

/** One page of the documentation. What is made from the code and belongs to a chapter is listed below its text, and `children` after that. */
export async function DocsPage({ path, children }: { path: string; children?: ReactNode }) {
  const now = await reading(), one = library().all.get(path) ?? notFound(), { before, after } = beside(one), chapter = one.above ? library().all.get(one.above) : undefined, note = noteOf(one.group);
  // A report can be asked right after the lines that ask it, and before what each setting means.
  const trying = path.startsWith("api/") ? tryingOf(path.slice("api/".length)) : undefined, at = trying ? one.blocks.findIndex(block => block.kind === "heading" && block.id === "settings") : -1, all = at < 0 ? one.blocks : [...one.blocks.slice(0, at), TRY, ...one.blocks.slice(at)];
  const parts = all.flatMap(block => (block.kind === "heading" && block.level < 4 ? [block] : [])), contents = parts.length > 1 && <Contents parts={parts} />, own = around(now, one);
  return <>
    <article className={styles.text}>
      <header>
        {chapter && <p className={styles.back}><a href={now.way(`/docs/${chapter.path}`)}>← {chapter.name}</a></p>}
        <h1>{one.title}</h1>
        {note && <p className={styles.note}>{note}</p>}
        {/* Below a report stands what a made-up site answers, and "Try it" asks for the site by itself. */}
        {!trying && <Choice now={now} text={one.text} />}
      </header>
      {contents && <details className={styles.fold}><summary>On this page</summary>{contents}</details>}
      <Blocks blocks={all.slice(0, at + 1)} around={own} about={one.title} />
      {at >= 0 && <Asking now={now} report={path.slice("api/".length)} trying={trying!} />}
      <Blocks blocks={all.slice(at + 1)} around={own} about={one.title} />
      {partsOf(one.below).map(([part, sheets]) => <Fragment key={part}>
        {part && <h3 id={`list-${idOf(part)}`}><a href={`#list-${idOf(part)}`}>{part}</a></h3>}
        <ul className={styles.below}>{sheets.map(inner => <li key={inner.path}><a className={ui.link} href={now.way(`/docs/${inner.path}`)}>{inner.name}</a>{part && <> <code>{inner.path.split("/").at(-1)}</code></>}{inner.about && <p>{inner.about}</p>}</li>)}</ul>
      </Fragment>)}
      {children}
      <footer className={styles.foot}>
        {(before || after) && <nav aria-label="Before and after">
          {before ? <a href={now.way(`/docs/${before.path}`)}><span>Before</span> {before.name}</a> : <i />}
          {after && <a href={now.way(`/docs/${after.path}`)}><span>Next</span> {after.name}</a>}
        </nav>}
        <Ends path={one.path} source={one.source} />
      </footer>
    </article>
    {contents && <nav className={styles.aside} aria-label="On this page"><p>On this page</p>{contents}</nav>}
    <Known one={one} chapter={chapter} />
  </>;
}

/** What search engines may show of a page: its title, whose it is and what it stands below. There is nothing in it that the page does not say. */
function Known({ one, chapter }: { one: Sheet; chapter?: Sheet }) {
  const address = publicUrl(), who = operator(); if (!hosted() || !address) return null;
  const at = (path: string) => `${address}/docs/${path}`, way = [{ name: "Docs", item: `${address}/docs` }, ...[chapter, one].flatMap(sheet => (sheet ? [{ name: sheet.name, item: at(sheet.path) }] : []))];
  return <Structured data={{ "@graph": [
    { "@type": "TechArticle", headline: one.title, description: one.description, url: at(one.path), inLanguage: "en", publisher: who ? { "@type": "Organization", name: who.name, url: address } : undefined },
    { "@type": "BreadcrumbList", itemListElement: way.map((entry, i) => ({ "@type": "ListItem", position: i + 1, ...entry })) },
  ] }} />;
}

const TRY: Block = { kind: "heading", level: 2, id: "try-it", words: ["Try it"] };
/** For whoever has a site. Everybody else has the answer of the made-up site further down. */
function Asking({ now: { member, sites, site, filling, here }, report, trying }: { now: Reading; report: string; trying: Trying }) {
  if (!member) return <p><a className={saying} href={signInPath(here)}>Sign in</a> to ask with your own numbers. What a made-up site answers stands further down.</p>;
  if (!sites.length) return <p>As soon as there is <a className={saying} href="/new">a site</a>, you can ask for its numbers here. What a made-up one answers stands further down.</p>;
  return <><noscript><p>This form needs scripts. The lines above ask the same from a command line.</p></noscript><Try report={report} sites={sites.map(({ id, name }) => ({ id, name }))} site={site?.id} trying={trying} address={filling.address ?? ""} /></>;
}

const Contents = ({ parts }: { parts: Extract<Block, { kind: "heading" }>[] }) => <ul>{parts.map(({ id, level, words }) => <li key={id} data-level={level}><a href={`#${id}`}>{plain(words)}</a></li>)}</ul>;

/** The way out of a page that did not help. */
export function Ends({ path, source }: { path?: string; source?: string }) {
  const { href, label } = wayOut(path ? `Docs: ${path}` : "Docs");
  return <ul className={styles.ends}>
    <li><a href={`/docs/${path ?? "README"}.md`}>This page as Markdown</a></li>
    <li><a href={`${REPOSITORY}/edit/main/${source ?? `docs/${path ?? "README"}.md`}`}>Change this page</a></li>
    <li>Something wrong or missing here? <a href={href}>{label[0].toUpperCase()}{label.slice(1)}.</a></li>
  </ul>;
}

/** Whose site a page is for: the lines on it that somebody copies, or else its links into the app, which need a word only where there are several sites. A form like this one works without scripts too. */
function Choice({ now: { sites, site, here }, text }: { now: Reading; text: string }) {
  const lines = text.includes("your-site-id"), links = [...text.matchAll(/\*\*([^*\n]+)\*\*/g)].some(([, said]) => placeOf(said, { hosted: hosted(), edits: true, runs: true }));
  if (!sites.length || !(lines || (links && sites.length > 1))) return null;
  if (sites.length === 1) return <p className={styles.choice}>The lines on this page are for {site!.name}.</p>;
  return <form className={styles.choice} action={here}><label htmlFor="site">{lines ? "Lines on this page are for" : "Links into the app lead to"}</label>
    <Choose id="site" name="site" defaultValue={site?.id ?? ""}><option value="" data-none>no site yet</option>{sites.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</Choose>
    <button type="submit">{lines ? "Fill in" : "Choose"}</button></form>;
}

/** The first page: every chapter with a line that says what is in it. */
export async function DocsHome() {
  const now = await reading(), { intro, groups } = library();
  return <article className={styles.home} data-arc-density="comfortable">
    <header><h1>Documentation</h1>{intro.slice(0, 1).map((words, i) => <p key={i}><Say words={words} around={around(now, { path: "README", group: "" })} /></p>)}<Search site={now.sites.length > 1 ? now.site?.id : undefined} out={wayOut("Docs: search")} shortcuts /></header>
    {groups.map(group => <section key={group.title} aria-labelledby={idOf(group.title)}>
      <div><h2 id={idOf(group.title)}>{group.title}</h2>{noteOf(group.title) && <p>{group.note}</p>}</div>
      <ul>{group.sheets.map(one => <li key={one.path}><a className={ui.link} href={now.way(leads(`${one.path}.md`, "README"))}>{one.name}</a><p>{one.about}</p></li>)}</ul>
    </section>)}
    <footer className={styles.foot}><Ends /></footer>
  </article>;
}
const idOf = (title: string) => title.toLowerCase().replace(/\W+/g, "-");
