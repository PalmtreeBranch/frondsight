"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { Search, withSite } from "@/components/public/docs/search";
import { issueAt, linesOf, mailTo, type Asking } from "@/lib/help.ts";
import { REPOSITORY } from "@/lib/repository.ts";
import styles from "./help.module.css";
import { LinkButton } from "./link-button";
import { Mailto } from "./mailto";
import { cx, ui } from "./ui";

/** What `/docs/about.json` says. */
interface Told { about: { page: string; part?: string; text: string; to: string } | null; news: { version: string; names: string[] } | null }

/**
 * What explains the page that is open, a way to look something up, and whom to ask when none of it helped. `fresh` is whether
 * the newest version is one that this person has not opened yet. It opens from a menu that has closed by then, so it finds the
 * way back itself.
 */
export function Help({ asking, support, fresh, open, onOpenChange }: { asking: Asking; support: string | null; fresh: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const from = useRef<Element | null>(null);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent title="Help" className={styles.help} onOpenAutoFocus={() => { from.current = document.activeElement; }} onCloseAutoFocus={event => {
      event.preventDefault();
      for (const target of [from.current, document.querySelector("main")]) if (target instanceof HTMLElement) { target.focus({ preventScroll: true }); if (document.activeElement === target) return; }
    }}><Inside asking={asking} support={support} fresh={fresh} /></DialogContent>
  </Dialog>;
}

function Inside({ asking, support, fresh }: { asking: Asking; support: string | null; fresh: boolean }) {
  const { page, site } = asking, at = page?.at ?? "", [told, setTold] = useState<Told>();
  useEffect(() => {
    const stop = new AbortController();
    // Without an answer the link to the chapter still stands there.
    fetch(`/docs/about.json?at=${encodeURIComponent(at)}`, { signal: stop.signal }).then(answer => (answer.ok ? answer.json() : { about: null, news: null })).then(setTold, () => { if (!stop.signal.aborted) setTold({ about: null, news: null }); });
    return () => stop.abort();
  }, [at]);
  const { about, news } = told ?? {}, lines = linesOf(asking), out = support ? { href: mailTo(support, asking), label: "write to us" } : { href: issueAt(REPOSITORY, asking), label: "open an issue" };

  return <div className={styles.parts}>
    {fresh && news && <Part title={`New in ${news.version}`}>
      {news.names.length > 0 && <p>{news.names.join(", ")}.</p>}
      <p><Apart to={`/news/${news.version}`}>All of it</Apart></p>
    </Part>}
    {page && <Part title="About this page">
      {!told ? <Skeleton label="Looking up the chapter" lines={3} /> : <>
        {about && <p><strong>{about.page}{about.part && <> <span aria-hidden="true">›</span> {about.part}</>}</strong><br />{about.text}</p>}
        <div><LinkButton href={withSite(`/docs/${at}`, site?.id)} variant="secondary" external>Read it</LinkButton></div>
      </>}
    </Part>}
    <Part title="Look something up"><Search apart site={site?.id} out={out} /><p className={ui.hint}><Apart to={withSite("/docs", site?.id)}>All chapters</Apart></p></Part>
    {support ? <Part title="Write to us">
      <p>Something does not work, is missing, or cannot be found? We answer by mail. There is no chat.</p>
      <div className={ui.row}><LinkButton href={out.href} variant="secondary" plain>Write a mail</LinkButton><CopyButton value={lines.join("\n")} label="Copy these lines" variant="plain" /></div>
      <pre className={styles.lines}>{lines.join("\n")}</pre>
      <p className={ui.hint}>This is all that goes along, and you see it before you send it. The address is <Mailto address={support} />.</p>
    </Part> : <Part title="Open an issue">
      <p>Something does not work, or is missing? Issues are public. Leave out keys and names of customers.</p>
      <div><LinkButton href={out.href} variant="secondary" external>Open an issue</LinkButton></div>
      <p className={ui.hint}>Found a hole? <Apart to={`${REPOSITORY}/blob/main/SECURITY.md`}>SECURITY.md</Apart> says who should hear of it first.</p>
    </Part>}
    {!fresh && news && <p className={cx(ui.hint, styles.last)}>This is version {asking.version}. <Apart to="/news">What is new</Apart></p>}
  </div>;
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className={styles.part} aria-label={title}><h3>{title}</h3>{children}</section>;
/** Opens beside the page that somebody has a question about. */
const Apart = ({ to, children }: { to: string; children: ReactNode }) => <a className={ui.link} href={to} target="_blank" rel="noreferrer">{children}</a>;
