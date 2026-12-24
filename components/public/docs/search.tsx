"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Kbd } from "@/components/arc/kbd/kbd";
import type { Found, Piece } from "@/lib/docs/search.ts";
import { ui } from "@/components/app/ui";
import styles from "./search.module.css";

/** Whoever finds nothing has this way on. */
export interface WayOut { href: string; label: string }
/** Every address of the documentation keeps the site that was chosen. */
export const withSite = (address: string, site?: string) => { const [path, hash] = address.split("#"); return `${path}${site ? `?site=${encodeURIComponent(site)}` : ""}${hash ? `#${hash}` : ""}`; };
export const Line = ({ line }: { line: Piece[] }) => line.map(([text, hit], i) => (hit ? <mark key={i}>{text}</mark> : text));
/** What the server finds. Nothing at all when something else answers in its place, or another version of it: Enter still leads to the page. */
export async function findFor(question: string, signal?: AbortSignal): Promise<Found[] | undefined> {
  try { const answer = await fetch(`/docs/search.json?q=${encodeURIComponent(question)}`, { signal }), said = answer.ok ? (await answer.json()).found : undefined; return Array.isArray(said) ? said : undefined; } catch { return undefined; }
}

/**
 * The field for looking something up. What fits is listed below it while somebody types. Without scripts, or with Enter, it
 * leads to a page with everything that was found. `shortcuts` lets `/` and Cmd K reach it from anywhere on the page.
 */
export function Search({ site, asked = "", out, shortcuts = false, apart = false }: { site?: string; asked?: string; out: WayOut; shortcuts?: boolean; /** Opens what was found beside the page that is open. */ apart?: boolean }) {
  const list = useId(), field = useRef<HTMLInputElement>(null), waiting = useRef<{ timer?: ReturnType<typeof setTimeout>; ask?: AbortController }>({}), [found, setFound] = useState<{ asked: string; all: Found[] }>(), [open, setOpen] = useState(false), [at, setAt] = useState(-1);
  const shown = open && found, there = shown ? found.all.length : 0, stop = () => { clearTimeout(waiting.current.timer); waiting.current.ask?.abort(); }, option = (i: number) => `${list}-${i}`;
  useEffect(() => stop, []);
  useEffect(() => {
    if (!shortcuts) return;
    const reach = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement, writes = target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName), k = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
      if (!k && (writes || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey)) return;
      event.preventDefault(); field.current?.focus(); field.current?.select();
    };
    document.addEventListener("keydown", reach); return () => document.removeEventListener("keydown", reach);
  }, [shortcuts]);
  useEffect(() => { if (at >= 0) document.getElementById(option(at))?.scrollIntoView({ block: "nearest" }); }, [at]);

  function look(text: string) {
    stop(); setAt(-1); const question = text.trim();
    if (question.length < 2) { setFound(undefined); return; }
    waiting.current.timer = setTimeout(async () => {
      const ask = (waiting.current.ask = new AbortController()), all = await findFor(question, ask.signal); if (ask.signal.aborted) return;
      setFound(all && { asked: question, all }); if (all) setOpen(true);
    }, 200);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && shown) { event.preventDefault(); event.stopPropagation(); setOpen(false); setAt(-1); return; }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && found?.all.length) { event.preventDefault(); if (!open) { setOpen(true); return; } setAt(now => (event.key === "ArrowDown" ? (now + 1) % there : now <= 0 ? there - 1 : now - 1)); return; }
    if (event.key === "Enter" && shown && at >= 0) { event.preventDefault(); document.getElementById(option(at))?.click(); }
  }
  return <form role="search" action="/docs/search" target={apart ? "_blank" : undefined} className={styles.search} data-apart={apart || undefined} onSubmit={stop} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { setOpen(false); setAt(-1); } }}>
    <input ref={field} type="text" name="q" defaultValue={asked} maxLength={200} role="combobox" aria-label="Search the docs" aria-expanded={!!there} aria-controls={list} aria-autocomplete="list" aria-activedescendant={shown && at >= 0 ? option(at) : undefined} aria-keyshortcuts={shortcuts ? "/ Control+K Meta+K" : undefined}
      placeholder="Search the docs" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search" onChange={event => look(event.currentTarget.value)} onFocus={() => setOpen(true)} onKeyDown={onKeyDown} />
    {shortcuts && <span className={styles.key} aria-hidden="true"><Kbd size="sm">/</Kbd></span>}
    {site && <input type="hidden" name="site" value={site} />}
    {/* The field keeps the focus while the mouse is in the list. */}
    <div className={styles.found} hidden={!shown} onMouseDown={event => { if (!(event.target as HTMLElement).closest("p")) event.preventDefault(); }}>
      <div role="listbox" id={list} aria-label="Found in the docs">{shown && found.all.map((one, i) => <a key={one.to} id={option(i)} role="option" aria-selected={i === at} tabIndex={-1} href={withSite(one.to, site)} target={apart ? "_blank" : undefined} onMouseMove={() => setAt(i)} onClick={() => { setOpen(false); setAt(-1); }}>
        <span>{one.page}{one.heading && <> <i aria-hidden="true">›</i> {one.heading}</>}</span><small><Line line={one.line} /></small>
      </a>)}</div>
      {shown && !there && <p>Nothing about “{found.asked}”. Try another word, or <a href={out.href}>{out.label}</a>.</p>}
    </div>
    <p className={ui.unseen} role="status">{shown ? (there ? `${there} ${there === 1 ? "place" : "places"} found. Use the arrow keys.` : `Nothing about ${found.asked}.`) : ""}</p>
  </form>;
}
