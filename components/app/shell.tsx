"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { useScreenShell, type ScreenShellNavItem, type ScreenShellSection } from "@/components/ui/app-frame";
import type { Role } from "@/lib/auth/rights.ts";
import type { SiteSurface } from "@/lib/core/sites.ts";
import { icons } from "./icons";
import { SiteTile } from "./mark";
import { MemberShell, useGo, type Place } from "./member-shell";
import { ui } from "./ui";
import { usePolling } from "./use-polling";

export interface ShellSite { id: string; workspaceId?: string; name: string; detail?: string; surface?: SiteSurface; productGroup?: string | null }

const SURFACE_BADGE: Record<SiteSurface, string | undefined> = { both: undefined, marketing: "Marketing", product: "Portal" };

function buildNav(surface: SiteSurface, nouns: string, bots: boolean): { nav: ScreenShellNavItem[]; sections: ScreenShellSection[] } {
  const accountsLabel = nouns.charAt(0).toUpperCase() + nouns.slice(1);
  const manage: ScreenShellSection = {
    id: "manage",
    label: "Manage",
    items: [
      { id: "notes", label: "Notes", icon: icons.notes },
      { id: "alerts", label: "Alerts", icon: icons.alerts },
      { id: "settings", label: "Settings", icon: icons.settings },
    ],
  };

  if (surface === "marketing") {
    return {
      nav: [
        { id: "overview", label: "Overview", icon: icons.overview },
        { id: "visits", label: "Visits", icon: icons.visits },
        { id: "live", label: "Live", icon: icons.live },
      ],
      sections: [
        {
          id: "acquisition",
          label: "Acquisition",
          items: [
            { id: "sources", label: "Sources", icon: icons.sources },
            { id: "leads", label: "Leads", icon: icons.leads },
            ...(bots ? [{ id: "bots", label: "Bots", icon: icons.bots }] : []),
            { id: "funnels", label: "Funnels", icon: icons.funnels },
          ],
        },
        manage,
      ],
    };
  }

  if (surface === "product") {
    return {
      nav: [
        { id: "overview", label: "Overview", icon: icons.overview },
        { id: "live", label: "Live", icon: icons.live },
      ],
      sections: [
        {
          id: "product",
          label: "Product",
          items: [
            { id: "accounts", label: accountsLabel, icon: icons.accounts },
            { id: "events", label: "Events", icon: icons.events },
            { id: "retention", label: "Retention", icon: icons.retention },
            { id: "funnels", label: "Funnels", icon: icons.funnels },
            { id: "journeys", label: "Journeys", icon: icons.journeys },
            { id: "revenue", label: "Revenue", icon: icons.revenue },
          ],
        },
        manage,
      ],
    };
  }

  return {
    nav: [
      { id: "overview", label: "Overview", icon: icons.overview },
      { id: "visits", label: "Visits", icon: icons.visits },
      { id: "live", label: "Live", icon: icons.live },
    ],
    sections: [
      {
        id: "growth",
        label: "Growth",
        items: [
          { id: "sources", label: "Sources", icon: icons.sources },
          { id: "leads", label: "Leads", icon: icons.leads },
          { id: "revenue", label: "Revenue", icon: icons.revenue },
          ...(bots ? [{ id: "bots", label: "Bots", icon: icons.bots }] : []),
        ],
      },
      {
        id: "product",
        label: "Product",
        items: [
          { id: "funnels", label: "Funnels", icon: icons.funnels },
          { id: "retention", label: "Retention", icon: icons.retention },
          { id: "journeys", label: "Journeys", icon: icons.journeys },
          { id: "events", label: "Events", icon: icons.events },
          { id: "accounts", label: accountsLabel, icon: icons.accounts },
        ],
      },
      manage,
    ],
  };
}

/** 2-segment Marketing | Portal pill switcher that preserves `?range=` when switching between paired sibling sites. */
function SurfacePillSwitcher({ marketingId, productId, currentId }: { marketingId: string; productId: string; currentId: string }) {
  const go = useGo();
  const params = useSearchParams();
  const range = params.get("range");
  const suffix = range ? `?range=${encodeURIComponent(range)}` : "";
  return (
    <SegmentedControl
      label="Switch surface"
      fullWidth
      value={currentId === productId ? productId : marketingId}
      onValueChange={nextId => {
        if (nextId !== currentId) go(`/${nextId}${suffix}`);
      }}
      options={[
        { value: marketingId, label: "Marketing" },
        { value: productId, label: "Portal" },
      ]}
    />
  );
}

/** The frame around the pages of a site. `place` is its workspace, on a service. While that one is locked, no report can be read. */
export function AppShell({ sites, siteId, email, role, nouns, bots, place, children }: { sites: ShellSite[]; siteId: string; email: string; role: Role; nouns: string; /** Whether the page about them has a place in the menu. */ bots: boolean; place?: Place & { locked: boolean }; children: ReactNode }) {
  const go = useGo(), active = usePathname().split("/")[2] || "overview", site = sites.find(item => item.id === siteId);
  const surface: SiteSurface = site?.surface ?? "both";
  const groupKey = (item: ShellSite) => (item.productGroup ? `${item.workspaceId ?? ""}\n${item.productGroup}` : null);
  const groupCounts = new Map<string, number>();
  for (const item of sites) { const key = groupKey(item); if (key) groupCounts.set(key, (groupCounts.get(key) ?? 0) + 1); }

  const activeKey = site ? groupKey(site) : null;
  const siblings = activeKey ? sites.filter(item => groupKey(item) === activeKey) : [];
  const marketingPair = siblings.find(item => item.surface === "marketing");
  const productPair = siblings.find(item => item.surface === "product");
  const hasPair = Boolean(marketingPair && productPair && marketingPair.id !== productPair.id);

  const menu = [
    ...(sites.length > 1 ? [{ id: "all", label: "All sites", icon: icons.sites, onSelect: () => go("/sites") }] : []),
    ...(role === "admin" && !place?.locked ? [{ id: "add", label: "Add a site", icon: icons.add, onSelect: () => go(place ? `/new?workspace=${place.id}` : "/new") }] : []),
  ];
  const { nav, sections } = buildNav(surface, nouns, bots);

  return <MemberShell skip="Skip to the report" activeId={active}
    workspace={{
      name: hasPair ? site!.productGroup! : (site?.name ?? "FrondSight"),
      mark: <SiteTile name={hasPair ? site!.productGroup! : (site?.name ?? "U")} />,
      options: sites.map(item => {
        const key = groupKey(item);
        return {
          ...item,
          mark: <SiteTile name={item.name} />,
          group: key && (groupCounts.get(key) ?? 0) > 1 ? item.productGroup! : undefined,
          badge: SURFACE_BADGE[item.surface ?? "both"],
        };
      }),
      activeId: siteId,
      onSelect: id => go(`/${id}`),
      actions: menu.length ? menu : undefined,
    }}
    sidebarHeader={hasPair ? <Suspense fallback={null}><SurfacePillSwitcher marketingId={marketingPair!.id} productId={productPair!.id} currentId={siteId} /></Suspense> : undefined}
    nav={nav}
    sections={sections}
    address={id => (id === "overview" ? `/${siteId}` : `/${siteId}/${id}`)}
    email={email} detail={role === "admin" ? "Admin" : role === "editor" ? "Editor" : "Viewer"} places={place ? [place] : []}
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
