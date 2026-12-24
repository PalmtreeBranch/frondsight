"use client";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useScreenShell } from "@/components/arc-pro/screen-shell/screen-shell";
import { carry } from "@/lib/href.ts";
import { icons } from "./icons";
import { MeProvider, type Me } from "./me";
import { MemberShell, useGo, type Guest, type Place } from "./member-shell";
import { SiteSwitcher, type ListedSite } from "./site-switcher";
import { SiteTile } from "./site-tile";
import { ui } from "./ui";
import { usePolling } from "./use-polling";
import { useQuery } from "./use-query.ts";
import { ROLES, type Role } from "@/lib/auth/roles.ts";

/** The frame around the pages of a site. `place` is its workspace, on a service. While that one is locked, no report can be read. */
export function AppShell({ sites, siteId, email, password, mail, role, adds, nouns, bots, place, guest, children }: Me & { sites: ListedSite[]; siteId: string; role: Role; /** They can add a site beside it. */ adds: boolean; nouns: string; /** Whether the page about them has a place in the menu. */ bots: boolean; place?: Place & { locked: boolean }; /** Somebody who looks at the open demo, where there is nothing to set up. */ guest?: Guest; children: ReactNode }) {
  const go = useGo(), { search, pending } = useQuery(), active = usePathname().split("/")[2] || "overview", site = sites.find(item => item.id === siteId);
  const after = [
    ...(sites.length > 1 ? [{ id: "all", label: "All sites", icon: icons.sites, href: "/sites" }] : []),
    ...(adds && !place?.locked ? [{ id: "add", label: "Add a site", icon: icons.add, href: place ? `/new?workspace=${place.id}` : "/new" }] : []),
    ...(guest?.member ? [{ id: "own", label: "Your sites", icon: icons.sites, href: "/" }] : guest?.start ? [{ id: "own", label: guest.start, icon: icons.add, href: "/signup" }] : []),
  ];
  return <MemberShell skip="Skip to the report" activeId={active} busy={pending}
    workspace={{ name: site?.name ?? "FrondSight", mark: <SiteTile id={siteId} name={site?.name ?? "FrondSight"} icon={site?.icon} />, panel: close => <SiteSwitcher sites={sites} siteId={siteId} to={id => carry(`/${id}`, search, {}, id === siteId ? "all" : "time")} after={after} onClose={close} /> }}
    nav={[{ id: "overview", label: "Overview", icon: icons.overview }, { id: "visits", label: "Visits", icon: icons.visits }, { id: "live", label: "Live", icon: icons.live }]}
    sections={[
      { id: "growth", label: "Growth", items: [{ id: "sources", label: "Sources", icon: icons.sources }, { id: "leads", label: "Leads", icon: icons.leads }, { id: "revenue", label: "Revenue", icon: icons.revenue }, { id: "buyers", label: "Buyers", icon: icons.buyers }, ...(bots ? [{ id: "bots", label: "Bots", icon: icons.bots }] : [])] },
      { id: "product", label: "Product", items: [{ id: "funnels", label: "Funnels", icon: icons.funnels }, { id: "retention", label: "Retention", icon: icons.retention }, { id: "journeys", label: "Journeys", icon: icons.journeys }, { id: "events", label: "Events", icon: icons.events }, { id: "accounts", label: nouns.charAt(0).toUpperCase() + nouns.slice(1), icon: icons.accounts }] },
      { id: "manage", label: "Manage", items: [{ id: "notes", label: "Notes", icon: icons.notes }, { id: "alerts", label: "Alerts", icon: icons.alerts }, ...(guest ? [] : [{ id: "settings", label: "Settings", icon: icons.settings }])] },
    ]}
    address={id => carry(id === "overview" ? `/${siteId}` : `/${siteId}/${id}`, search)}
    email={email} detail={ROLES[role].label} guest={guest} places={place ? [place] : []} site={{ id: siteId, name: site?.name ?? "FrondSight" }}
    sidebarFooter={!place?.locked && <LiveFooter siteId={siteId} onOpen={() => go(carry(`/${siteId}/live`, search))} />}>
    <MeProvider email={email} password={password} mail={mail}>{children}</MeProvider>
  </MemberShell>;
}

function LiveFooter({ siteId, onOpen }: { siteId: string; onOpen: () => void }) {
  const { collapsed, compact, closeSidebar } = useScreenShell(), { data } = usePolling<{ visitors: number; minutes: number[] }>(`/api/app/${siteId}/live?brief=1`, 15_000);
  if (collapsed) return null;
  const minutes = data?.minutes ?? Array.from({ length: 30 }, () => 0), most = Math.max(...minutes, 1);
  return <button type="button" className={ui.live} onClick={() => { onOpen(); if (compact) closeSidebar(); }} aria-label={`On the site now: ${data?.visitors ?? 0}. Open the live view`}>
    <span className={ui.liveHead}><span>On the site now</span><b>{data?.visitors ?? 0}</b></span>
    <span className={ui.bars} aria-hidden="true">{minutes.map((n, i) => <i key={i} style={{ height: `${(n / most) * 100}%` }} />)}</span>
  </button>;
}
