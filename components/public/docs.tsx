import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { cx, ui } from "@/components/app/ui";
import { hosted } from "@/lib/core/env.ts";
import { DOC_SECTIONS, DOCS, docMetaBySlug, readDoc, type Inline, type MdBlock } from "@/lib/docs.ts";
import styles from "./docs.module.css";
import { publicMetadata } from "./metadata.ts";

export function docsIndexMetadata(): Metadata {
  if (!hosted()) notFound();
  return publicMetadata("/docs", "Documentation", "Guides for tracking websites, sending server events, syncing Postgres and payments, funnels, attribution, and MCP.");
}

export function docPageMetadata(slug: string): Metadata {
  if (!hosted()) notFound();
  const meta = docMetaBySlug(slug);
  if (!meta) notFound();
  return publicMetadata(`/docs/${meta.slug}`, meta.title, meta.summary);
}

/** Public documentation index listing all guides grouped by topic. */
export function DocsIndex() {
  if (!hosted()) notFound();
  return <div className={styles.page} data-arc-density="comfortable">
    <header className={styles.indexHead}>
      <h1>Documentation</h1>
      <p className={styles.lead}>Everything you need to install FrondSight, tie visits to paying customers, connect your database or payment provider, and query reports with AI assistants.</p>
    </header>
    <div className={styles.sections}>
      {DOC_SECTIONS.map(section => {
        const items = DOCS.filter(doc => doc.section === section);
        return <section key={section} className={styles.section} aria-labelledby={`sec-${section.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
          <h2 id={`sec-${section.toLowerCase().replace(/[^a-z]+/g, "-")}`}>{section}</h2>
          <ul className={styles.cards}>
            {items.map(doc => <li key={doc.slug}>
              <a className={styles.card} href={`/docs/${doc.slug}`}>
                <span className={styles.cardTitle}><span>{doc.title}</span>{doc.beta && <span className={styles.beta}>Beta</span>}</span>
                <span className={styles.cardSummary}>{doc.summary}</span>
              </a>
            </li>)}
          </ul>
        </section>;
      })}
    </div>
  </div>;
}

function DocsNav({ current }: { current: string }) {
  return <div className={styles.navGroups}>
    {DOC_SECTIONS.map(section => <div key={section}>
      <div className={styles.navTitle}>{section}</div>
      <ul className={styles.navList}>
        {DOCS.filter(doc => doc.section === section).map(doc => <li key={doc.slug}>
          <a href={`/docs/${doc.slug}`} aria-current={doc.slug === current ? "page" : undefined}>
            <span>{doc.title}</span>
            {doc.beta && <span className={styles.beta}>Beta</span>}
          </a>
        </li>)}
      </ul>
    </div>)}
  </div>;
}

/** One documentation guide rendered inside the public frame with sidebar navigation. */
export function DocPage({ slug }: { slug: string }) {
  if (!hosted()) notFound();
  const doc = readDoc(slug);
  if (!doc) notFound();
  const index = DOCS.findIndex(item => item.slug === slug);
  const prev = index > 0 ? DOCS[index - 1] : undefined;
  const next = index >= 0 && index < DOCS.length - 1 ? DOCS[index + 1] : undefined;
  const nav = <DocsNav current={slug} />;
  return <article className={cx(styles.page, styles.article)} data-arc-density="comfortable">
    <header className={styles.head}>
      <div className={styles.kicker}>
        <a href="/docs">Documentation</a>
        <span aria-hidden="true">/</span>
        <span>{doc.meta.section}</span>
        {doc.meta.beta && <span className={styles.beta}>Beta</span>}
      </div>
      <h1>{doc.title}</h1>
      {doc.lead.length > 0 && <p className={styles.lead}><Inlines nodes={doc.lead} /></p>}
    </header>
    <nav className={styles.fold} aria-label="Documentation"><details><summary>All guides</summary>{nav}</details></nav>
    <nav className={styles.aside} aria-label="Documentation">{nav}</nav>
    <div className={styles.body}>
      {doc.blocks.map((block, i) => <Block key={i} block={block} title={doc.title} />)}
    </div>
    {(prev || next) && <nav className={styles.pager} aria-label="Adjacent guides">
      <div>{prev && <a href={`/docs/${prev.slug}`}><span>Previous</span>{prev.title}</a>}</div>
      <div>{next && <a href={`/docs/${next.slug}`}><span>Next</span>{next.title}</a>}</div>
    </nav>}
  </article>;
}

function Block({ block, title }: { block: MdBlock; title: string }): ReactNode {
  switch (block.kind) {
    case "heading": {
      const Tag = `h${block.level}` as const;
      return <Tag id={block.id}><a href={`#${block.id}`}><Inlines nodes={block.children} /></a></Tag>;
    }
    case "paragraph":
      return <p><Inlines nodes={block.children} /></p>;
    case "code":
      return <pre><code>{block.code}</code></pre>;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return <List>{block.items.map((item, i) => <li key={i}><Inlines nodes={item} /></li>)}</List>;
    }
    case "blockquote":
      return <blockquote>{block.blocks.map((child, i) => <Block key={i} block={child} title={title} />)}</blockquote>;
    case "table":
      return <div className={ui.tableScroll} tabIndex={0} role="region" aria-label={title}><table>
        <thead><tr>{block.head.map((cell, i) => <th key={i} scope="col"><Inlines nodes={cell} /></th>)}</tr></thead>
        <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => (c === 0 ? <th key={c} scope="row"><Inlines nodes={cell} /></th> : <td key={c}><Inlines nodes={cell} /></td>))}</tr>)}</tbody>
      </table></div>;
    case "hr":
      return <hr />;
  }
}

function Inlines({ nodes }: { nodes: Inline[] }): ReactNode {
  return nodes.map((node, i) => {
    if (typeof node === "string") return node;
    if (node.kind === "code") return <code key={i}>{node.text}</code>;
    if (node.kind === "strong") return <strong key={i}><Inlines nodes={node.children} /></strong>;
    if (node.kind === "em") return <em key={i}><Inlines nodes={node.children} /></em>;
    return <a key={i} className={ui.link} href={node.href} {...(node.external ? { target: "_blank", rel: "noreferrer" } : {})}><Inlines nodes={node.children} /></a>;
  });
}
