"use client";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { ScreenShell, type ScreenShellMenuItem, type ScreenShellProps } from "@/components/arc-pro/screen-shell/screen-shell";
import { signOut } from "@/app/actions/auth";
import { letGo } from "@/lib/push/client.ts";
import { icons } from "./icons";
import { Mailto } from "./mailto";
import { useService, useTheme } from "./providers";
import { toTop } from "./to-top";
import { cx, ui } from "./ui";
import { goesOn } from "./use-query.ts";
import waits from "./waits.module.css";

/** A workspace, as far as its name and its id go. */
export interface Place { id: string; name: string }

/** Opens another page of the app, and keeps this one until it is there. */
export function useGo() {
  const router = useRouter(), [, start] = useTransition();
  return (path: string) => { goesOn(); start(() => router.push(path)); };
}

/** The page that was shown last. Not a ref, because every site has a frame of its own, and so has a page without one. */
let shown: string | undefined;

/**
 * The frame around every page of somebody who is signed in, with a site at hand or without one: a way past the menu, a focus
 * that goes along to a new page, and what belongs to that person. An item without an address asks for help.
 */
export function MemberShell({ skip, email, detail, entries = [], places, address, busy, children, ...shell }: Omit<ScreenShellProps, "account" | "search" | "itemHref" | "onNavigate"> & {
  /** What the link past the menu says. */ skip: string; email: string; detail?: string; /** What the menu of the person starts with. */ entries?: ScreenShellMenuItem[];
  /** The workspace at hand, or all of theirs when none is. */ places: Place[]; address: (id: string) => string | undefined;
  /** Another address of this page is on its way. What is still to be seen of the old one steps back. */ busy?: boolean;
}) {
  const go = useGo(), pathname = usePathname(), { theme, toggle } = useTheme(), { hosted, support } = useService(), [, start] = useTransition(), [asking, setAsking] = useState(false);
  const top = useRef<HTMLElement>(null);
  // The focus goes along to a new page, or the keyboard and a screen reader would still be on the one before. A link to a part of a page shows that part.
  useEffect(() => {
    const part = document.getElementById(location.hash.slice(1));
    if (part && part !== top.current) part.scrollIntoView(); else toTop(top.current);
    if (shown !== undefined && shown !== pathname) top.current?.focus({ preventScroll: true });
    shown = pathname;
  }, [pathname]);

  return <div className={ui.frame}>
    <a className={ui.skip} href="#content" onClick={event => { event.preventDefault(); top.current?.focus(); }}>{skip}</a>
    <ScreenShell aria-label="FrondSight" search={false} {...shell} itemHref={id => address(id) ?? ""} onNavigate={id => { const path = address(id); if (path) go(path); else setAsking(true); }}
      account={{
        name: email, detail,
        menu: [
          ...entries,
          ...(places.length === 1 ? [{ id: "workspace", label: "Workspace", icon: icons.workspace, onSelect: () => go(`/workspace/${places[0].id}`) }] : []),
          ...(hosted ? [{ id: "account", label: "Your account", icon: icons.account, onSelect: () => go("/account") }] : []),
          ...(support ? [{ id: "help", label: "Help", icon: icons.help, onSelect: () => setAsking(true) }] : []),
          { id: "theme", label: "Dark theme", icon: icons.theme, checked: theme === "dark", onSelect: toggle },
          { id: "leave", label: "Sign out", icon: icons.leave, separatorBefore: true, onSelect: () => start(async () => { await signOut(await letGo()); }) },
        ],
      }}>
      <main id="content" ref={top} tabIndex={-1} className={cx(ui.main, waits.main)} aria-busy={busy || undefined}>{children}</main>
    </ScreenShell>
    {support && <Help support={support} places={places} open={asking} onOpenChange={setAsking} />}
  </div>;
}

/** Whom to write to, and what they need to know. It opens from a menu that has closed by then, so it finds the way back itself. */
function Help({ support, places, open, onOpenChange }: { support: string; places: Place[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const from = useRef<Element | null>(null);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent title="Help" onOpenAutoFocus={() => { from.current = document.activeElement; }} onCloseAutoFocus={event => {
      event.preventDefault();
      for (const target of [from.current, document.querySelector("main")]) if (target instanceof HTMLElement) { target.focus({ preventScroll: true }); if (document.activeElement === target) return; }
    }}>
      <div className={ui.stack}>
        <p>Write to <Mailto address={support} /> about anything that does not work, or that you cannot find.</p>
        {places.length > 0 && <p className={ui.hint}>Add the id of the workspace it is about, so nobody has to ask. The id is not a secret.</p>}
        {places.map(place => <div key={place.id} className={ui.section} style={{ gap: 6 }}><span>{place.name}</span><div className={ui.address}><span>{place.id}</span><CopyButton value={place.id} label={`Copy the id of ${place.name}`} iconOnly variant="plain" /></div></div>)}
      </div>
    </DialogContent>
  </Dialog>;
}
