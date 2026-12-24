"use client";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { ScreenShell, type ScreenShellProps } from "@/components/arc-pro/screen-shell/screen-shell";
import { signOut } from "@/app/actions/auth";
import { pageAt, type Here } from "@/lib/help.ts";
import { letGo } from "@/lib/push/client.ts";
import { VERSION } from "@/lib/version.ts";
import { Help } from "./help";
import { icons } from "./icons";
import { Keys } from "./keys";
import { useNews, useService, useTheme } from "./providers";
import { toTop } from "./to-top";
import { cx, ui } from "./ui";
import { goesOn } from "./use-query.ts";
import waits from "./waits.module.css";

/** A workspace, as far as its name and its id go. */
export interface Place { id: string; name: string }

/** Somebody who looks at the open demo. */
export interface Guest { /** Their address, when they are signed in and have sites of their own. */ member?: string; /** What the way to an account of one's own is called. Nothing where nobody new can sign up. */ start?: string }

/** Opens another page of the app, and keeps this one until it is there. */
export function useGo() {
  const router = useRouter(), [, start] = useTransition();
  return (path: string) => { goesOn(); start(() => router.push(path)); };
}

/** The page that was shown last. Not a ref, because every site has a frame of its own, and so has a page without one. */
let shown: string | undefined;

/**
 * The frame around every page of somebody who is signed in, with a site at hand or without one: a way past the menu, a focus
 * that goes along to a new page, what belongs to that person, and Help at the end of the menu.
 */
export function MemberShell({ skip, email, detail, places, site, guest, address, busy, children, ...shell }: Omit<ScreenShellProps, "account" | "search" | "itemHref" | "onNavigate"> & {
  /** What the link past the menu says. */ skip: string; email: string; detail?: string;
  /** The workspace at hand, or all of theirs when none is. */ places: Place[]; /** The site that is open. Said by every frame, so that none forgets the one that somebody asks for help with. */ site: { id: string; name: string } | undefined; /** Nobody is at home here, so there is a way out in place of an account. */ guest?: Guest; address: (id: string) => string | undefined;
  /** Another address of this page is on its way. What is still to be seen of the old one steps back. */ busy?: boolean;
}) {
  const go = useGo(), pathname = usePathname(), { theme, toggle, system, follow } = useTheme(), { support } = useService(), news = useNews(), [, start] = useTransition(), [asking, setAsking] = useState<{ page?: Here; fresh: boolean }>(), [open, setOpen] = useState(false), [keys, setKeys] = useState(false);
  const top = useRef<HTMLElement>(null);
  // The focus goes along to a new page, or the keyboard and a screen reader would still be on the one before. A link to a part of a page shows that part.
  useEffect(() => {
    const part = document.getElementById(location.hash.slice(1));
    if (part && part !== top.current) part.scrollIntoView(); else toTop(top.current);
    if (shown !== undefined && shown !== pathname) top.current?.focus({ preventScroll: true });
    shown = pathname;
  }, [pathname]);

  const { nav, sections } = shell, item = { id: "help", label: "Help", icon: icons.help };
  // Where somebody is, is looked up when they ask, because a tab changes the address without a new page.
  const help = () => { setAsking({ page: pageAt(location.pathname, location.search), fresh: news.fresh }); setOpen(true); news.open(); };
  // The pages of a site have a section for what else belongs to it. Everywhere else Help stands with the first few.
  const manage = sections?.some(({ id }) => id === "manage");
  return <div className={ui.frame}>
    <a className={ui.skip} href="#content" onClick={event => { event.preventDefault(); top.current?.focus(); }}>{skip}</a>
    <ScreenShell aria-label="FrondSight" search={false} {...shell} nav={manage ? nav : [...nav, { ...item, dot: news.fresh }]} sections={manage ? sections!.map(section => (section.id === "manage" ? { ...section, items: [...section.items, { ...item, unread: news.fresh }] } : section)) : sections}
      itemHref={id => (id !== "help" && address(id)) || ""} onNavigate={id => { const path = id !== "help" && address(id); if (path) go(path); else help(); }}
      account={{
        name: guest ? guest.member ?? "Just looking" : email, detail: guest ? (guest.member ? "Looking at the demo" : "Not signed in") : detail,
        menu: [
          ...(!guest ? [
            ...(places.length === 1 ? [{ id: "workspace", label: "Workspace", icon: icons.workspace, onSelect: () => go(`/workspace/${places[0].id}`) }] : []),
            { id: "account", label: "Your account", icon: icons.account, onSelect: () => go("/account") },
          ] : guest.member ? [{ id: "home", label: "Your sites", icon: icons.sites, onSelect: () => go("/") }] : [
            ...(guest.start ? [{ id: "start", label: guest.start, icon: icons.add, onSelect: () => go("/signup") }] : []),
            { id: "enter", label: "Sign in", icon: icons.account, onSelect: () => go("/login") },
          ]),
          { ...item, onSelect: help }, { id: "news", label: "What is new", icon: icons.news, onSelect: () => go("/news") },
          ...(site ? [{ id: "keys", label: "Keyboard shortcuts", icon: icons.keys, onSelect: () => setKeys(true) }] : []),
          { id: "theme", label: "Dark theme", icon: icons.theme, checked: theme === "dark", onSelect: toggle }, { id: "system", label: "Same as the system", icon: icons.device, checked: system, onSelect: () => follow(!system) },
          ...(guest ? [] : [{ id: "leave", label: "Sign out", icon: icons.leave, separatorBefore: true, onSelect: () => start(async () => { await signOut(await letGo()); }) }]),
        ],
      }}>
      <main id="content" ref={top} tabIndex={-1} className={cx(ui.main, waits.main)} aria-busy={busy || undefined}>{children}</main>
    </ScreenShell>
    {site && <Keys open={keys} onOpenChange={setKeys} onLive={() => { const to = address("live"); if (to) go(to); }} />}
    <Help asking={{ page: asking?.page, version: VERSION, site, workspaces: places }} support={support} fresh={!!asking?.fresh} open={open} onOpenChange={setOpen} />
  </div>;
}
