"use client";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useTransition, type ReactNode } from "react";
import { ScreenShell, useScreenShell } from "@/components/arc-pro/screen-shell/screen-shell";
import { signOut } from "@/app/actions/auth";
import type { LiveSnapshot } from "@/lib/query/web.ts";
import { icons } from "./icons";
import { SiteTile } from "./mark";
import { useTheme } from "./providers";
import { ui } from "./ui";
import { usePolling } from "./use-polling";

export interface ShellSite { id: string; name: string; detail?: string }

export function AppShell({ sites, siteId, email, role, nouns, children }: { sites: ShellSite[]; siteId: string; email: string; role: "admin" | "viewer"; nouns: string; children: ReactNode }) {
  const router = useRouter(), pathname = usePathname(), { theme, toggle } = useTheme(), [, start] = useTransition();
  const active = pathname.split("/")[2] || "overview", top = useRef<HTMLDivElement>(null);
  const site = sites.find(item => item.id === siteId);
  // The shell scrolls inside itself, so a new page has to be sent back to its top by hand.
  useEffect(() => { let node = top.current?.parentElement; while (node && node.scrollTop === 0) node = node.parentElement; if (node) node.scrollTop = 0; }, [pathname]);
  const go = (path: string) => start(() => router.push(path)), address = (id: string) => (id === "overview" ? `/${siteId}` : `/${siteId}/${id}`);

  return <div className={ui.frame}>
    <ScreenShell aria-label="FrondSight" search={false} activeId={active}
      workspace={{
        name: site?.name ?? "FrondSight", mark: <SiteTile name={site?.name ?? "U"} />, options: sites.map(item => ({ ...item, mark: <SiteTile name={item.name} /> })), activeId: siteId, onSelect: id => go(`/${id}`),
        actions: role === "admin" ? [{ id: "add", label: "Add a site", icon: icons.add, onSelect: () => go("/new") }] : undefined,
      }}
      nav={[{ id: "overview", label: "Overview", icon: icons.overview }, { id: "live", label: "Live", icon: icons.live }]}
      sections={[
        { id: "growth", label: "Growth", items: [{ id: "sources", label: "Sources", icon: icons.sources }, { id: "revenue", label: "Revenue", icon: icons.revenue }] },
        { id: "product", label: "Product", items: [{ id: "funnels", label: "Funnels", icon: icons.funnels }, { id: "retention", label: "Retention", icon: icons.retention }, { id: "journeys", label: "Journeys", icon: icons.journeys }, { id: "accounts", label: nouns.charAt(0).toUpperCase() + nouns.slice(1), icon: icons.accounts }] },
        { id: "manage", label: "Manage", items: [{ id: "alerts", label: "Alerts", icon: icons.alerts }, { id: "settings", label: "Settings", icon: icons.settings }] },
      ]}
      itemHref={address} onNavigate={id => go(address(id))}
      account={{
        name: email, detail: role === "admin" ? "Admin" : "Viewer",
        menu: [
          { id: "theme", label: "Dark theme", icon: icons.theme, checked: theme === "dark", onSelect: toggle },
          { id: "leave", label: "Sign out", icon: icons.leave, separatorBefore: true, onSelect: () => start(() => signOut()) },
        ],
      }}
      sidebarFooter={<LiveFooter siteId={siteId} onOpen={() => go(`/${siteId}/live`)} />}>
      <div ref={top}>{children}</div>
    </ScreenShell>
  </div>;
}

function LiveFooter({ siteId, onOpen }: { siteId: string; onOpen: () => void }) {
  const { collapsed, compact, closeSidebar } = useScreenShell(), { data } = usePolling<LiveSnapshot>(`/api/app/${siteId}/live`, 15_000);
  if (collapsed) return null;
  const minutes = data?.minutes ?? Array.from({ length: 30 }, () => 0), most = Math.max(...minutes, 1);
  return <button type="button" className={ui.live} onClick={() => { onOpen(); if (compact) closeSidebar(); }} aria-label={`${data?.visitors ?? 0} on the site now. Open live view`}>
    <span className={ui.liveHead}><span>On the site now</span><b>{data?.visitors ?? 0}</b></span>
    <span className={ui.bars} aria-hidden="true">{minutes.map((n, i) => <i key={i} style={{ height: `${(n / most) * 100}%` }} />)}</span>
  </button>;
}
