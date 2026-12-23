"use client";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useScreenShell } from "@/components/arc-pro/screen-shell/screen-shell";
import { icons } from "./icons";
import { SiteTile } from "./mark";
import { MemberShell, useGo, type Place } from "./member-shell";
import { ui } from "./ui";
import { usePolling } from "./use-polling";
import { ROLES, type Role } from "@/lib/auth/roles.ts";

export interface ShellSite { id: string; name: string; detail?: string }

/** The frame around the pages of a site. `place` is its workspace, on a service. While that one is locked, no report can be read. */
export function AppShell({ sites, siteId, email, role, adds, nouns, bots, place, children }: { sites: ShellSite[]; siteId: string; email: string; role: Role; /** They can add a site beside it. */ adds: boolean; nouns: string; /** Whether the page about them has a place in the menu. */ bots: boolean; place?: Place & { locked: boolean }; children: ReactNode }) {
  const go = useGo(), active = usePathname().split("/")[2] || "overview", site = sites.find(item => item.id === siteId);
  const menu = [
    ...(sites.length > 1 ? [{ id: "all", label: "All sites", icon: icons.sites, onSelect: () => go("/sites") }] : []),
    ...(adds && !place?.locked ? [{ id: "add", label: "Add a site", icon: icons.add, onSelect: () => go(place ? `/new?workspace=${place.id}` : "/new") }] : []),
  ];
  return <MemberShell skip="Skip to the report" activeId={active}
    workspace={{
      name: site?.name ?? "FrondSight", mark: <SiteTile name={site?.name ?? "U"} />, options: sites.map(item => ({ ...item, mark: <SiteTile name={item.name} /> })), activeId: siteId, onSelect: id => go(`/${id}`),
      actions: menu.length ? menu : undefined,
    }}
    nav={[{ id: "overview", label: "Overview", icon: icons.overview }, { id: "visits", label: "Visits", icon: icons.visits }, { id: "live", label: "Live", icon: icons.live }]}
    sections={[
      { id: "growth", label: "Growth", items: [{ id: "sources", label: "Sources", icon: icons.sources }, { id: "leads", label: "Leads", icon: icons.leads }, { id: "revenue", label: "Revenue", icon: icons.revenue }, ...(bots ? [{ id: "bots", label: "Bots", icon: icons.bots }] : [])] },
      { id: "product", label: "Product", items: [{ id: "funnels", label: "Funnels", icon: icons.funnels }, { id: "retention", label: "Retention", icon: icons.retention }, { id: "journeys", label: "Journeys", icon: icons.journeys }, { id: "events", label: "Events", icon: icons.events }, { id: "accounts", label: nouns.charAt(0).toUpperCase() + nouns.slice(1), icon: icons.accounts }] },
      { id: "manage", label: "Manage", items: [{ id: "notes", label: "Notes", icon: icons.notes }, { id: "alerts", label: "Alerts", icon: icons.alerts }, { id: "settings", label: "Settings", icon: icons.settings }] },
    ]}
    address={id => (id === "overview" ? `/${siteId}` : `/${siteId}/${id}`)}
    email={email} detail={ROLES[role].label} places={place ? [place] : []}
    entries={place ? [] : [{ id: "password", label: "Your password", icon: icons.password, onSelect: () => go(`/${siteId}/settings?tab=team`) }]}
    sidebarFooter={!place?.locked && <LiveFooter siteId={siteId} onOpen={() => go(`/${siteId}/live`)} />}>
    {children}
  </MemberShell>;
}

function LiveFooter({ siteId, onOpen }: { siteId: string; onOpen: () => void }) {
  const { collapsed, compact, closeSidebar } = useScreenShell(), { data } = usePolling<{ visitors: number; minutes: number[] }>(`/api/app/${siteId}/live?brief=1`, 15_000);
  if (collapsed) return null;
  const minutes = data?.minutes ?? Array.from({ length: 30 }, () => 0), most = Math.max(...minutes, 1);
  return <button type="button" className={ui.live} onClick={() => { onOpen(); if (compact) closeSidebar(); }} aria-label={`${data?.visitors ?? 0} on the site now. Open live view`}>
    <span className={ui.liveHead}><span>On the site now</span><b>{data?.visitors ?? 0}</b></span>
    <span className={ui.bars} aria-hidden="true">{minutes.map((n, i) => <i key={i} style={{ height: `${(n / most) * 100}%` }} />)}</span>
  </button>;
}
