"use client";
import { Tick02Icon } from "@hugeicons/core-free-icons";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Icon } from "@/components/arc/lib/icons";
import { SearchField } from "@/components/arc/search-field/search-field";
import { useScreenShell, type ScreenShellIcon } from "@/components/arc-pro/screen-shell/screen-shell";
import { useGo } from "./member-shell";
import styles from "./site-switcher.module.css";
import { SiteTile, type Tiled } from "./site-tile";
import { ui } from "./ui";

/** A site as the list at the top shows it. `place` is its workspace, for somebody who is in several. */
export interface ListedSite extends Tiled { hosts: string[]; place?: { id: string; name: string } }
export interface SwitcherLink { id: string; label: string; icon: ScreenShellIcon; href: string }

/** From so many sites on there is a field to find one in. */
const MANY = 8;
const NONE = "No site is called that.";
/** What somebody pastes from the address bar finds the site too. */
const wantedIn = (text: string) => text.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "");

/**
 * What the name of the site at the top opens: every site of theirs in their own order, each under its workspace when there are
 * several, and what stands `after` them. The focus stays in one place, and the arrows go through the links. Each is a real
 * link, so it can also be opened beside this page. Sites of one workspace have to stand next to each other.
 */
export function SiteSwitcher({ sites, siteId, to, after, onClose }: { sites: ListedSite[]; /** The one at hand. */ siteId?: string; to: (id: string) => string; after: SwitcherLink[]; onClose: (restoreFocus: boolean) => void }) {
  const uid = useId(), go = useGo(), { compact, closeSidebar } = useScreenShell(), field = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null), many = sites.length >= MANY;
  const here = Math.max(0, sites.findIndex(site => site.id === siteId)), [find, setFind] = useState(""), [at, setAt] = useState(here), wanted = wantedIn(find);
  const shown = sites.filter(({ name, hosts }) => name.toLowerCase().includes(wanted) || hosts.some(host => host.includes(wanted))), paths = [...shown.map(site => to(site.id)), ...after.map(link => link.href)];
  const places = [...new Map(shown.map(({ place }) => [place?.id, place])).values()], id = (index: number) => `${uid}-${index}`, active = paths.length ? id(at) : undefined;
  // A finger would only get the keyboard of the phone over half of the list.
  useEffect(() => { (field.current && !matchMedia("(pointer: coarse)").matches ? field.current : list.current)?.focus({ preventScroll: true }); }, []);
  useEffect(() => { document.getElementById(`${uid}-${at}`)?.scrollIntoView({ block: "nearest" }); }, [uid, at, find]);

  const open = (path: string) => { onClose(!compact); if (compact) closeSidebar(); go(path); };
  const keys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const last = paths.length - 1, next = event.key === "ArrowDown" ? (at >= last ? 0 : at + 1) : event.key === "ArrowUp" ? (at <= 0 ? last : at - 1) : many ? undefined : event.key === "Home" ? 0 : event.key === "End" ? last : undefined;
    // The browser goes on from the name at the top, as if the list had never been open.
    if (event.key === "Tab") onClose(true);
    else if (event.key === "Enter" && paths[at]) { event.preventDefault(); open(paths[at]); }
    else if (next !== undefined) { event.preventDefault(); setAt(next); }
  };
  const entry = (index: number) => ({
    id: id(index), role: "option", tabIndex: -1, href: paths[index], className: styles.entry, "data-active": index === at ? "" : undefined, onPointerMove: () => { if (index !== at) setAt(index); },
    onClick: (event: MouseEvent) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); open(paths[index]); },
  });
  const row = (site: ListedSite) => <a key={site.id} {...entry(shown.indexOf(site))} aria-selected={site.id === siteId}>
    <SiteTile {...site} /><span className={styles.text}><strong>{site.name}</strong>{site.hosts[0] && <span>{site.hosts[0]}</span>}</span>{site.id === siteId && <Icon icon={Tick02Icon} size={14} />}
  </a>;
  const held = { "aria-controls": `${uid}-list`, "aria-activedescendant": active };
  return <div className={styles.box} onKeyDown={keys}>
    {many && <div className={styles.find}><SearchField ref={field} label="Find a site" placeholder="Find a site" value={find} onValueChange={text => { setFind(text); setAt(wantedIn(text) ? 0 : here); }} role="combobox" aria-expanded aria-autocomplete="list" {...held} autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="go" /></div>}
    <div ref={list} id={`${uid}-list`} role="listbox" aria-label="Sites" tabIndex={many ? -1 : 0} aria-activedescendant={active} className={styles.list}>
      {places.map(place => (place ? <div key={place.id} role="group" aria-label={place.name}><p className={styles.place} aria-hidden="true">{place.name}</p>{shown.filter(site => site.place?.id === place.id).map(row)}</div> : shown.map(row)))}
      {!shown.length && <p className={styles.none} aria-hidden="true">{NONE}</p>}
      {after.length > 0 && <div role="group" aria-label="More" className={styles.after}>{after.map(({ id, label, icon: Glyph }, i) => <a key={id} {...entry(shown.length + i)} aria-selected={false}><span className={styles.glyph}><Glyph size={16} strokeWidth={1.75} /></span><span className={styles.text}>{label}</span></a>)}</div>}
    </div>
    {/* Somebody who was let in for one site would otherwise look for the others. */}
    {sites.length === 1 && !after.length && <p className={styles.none}>This is the only site you can see.</p>}
    {/* A list may only hold what can be chosen, so whoever does not see it hears from here what the search found. */}
    <span className={ui.unseen} role="status">{!wanted ? "" : shown.length ? `${shown.length} of ${sites.length}` : NONE}</span>
  </div>;
}
