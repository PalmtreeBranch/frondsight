"use client";
import { usePathname } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import type { ScreenShellIcon } from "@/components/arc-pro/screen-shell/screen-shell";
import { icons } from "./icons";
import { Mark } from "./mark";
import { MemberShell, useGo, type Place } from "./member-shell";
import { useService } from "./providers";
import { SiteSwitcher, type ListedSite } from "./site-switcher";
import { SiteTile } from "./site-tile";

/** A workspace with what the menu needs of it. While it is not `open`, all that is left of a site is its settings. */
export interface FramePlace extends Place { /** They can add a site to it. */ adds: boolean; /** What their role is called. */ role: string; open: boolean; sites: ListedSite[] }

/** The tiles of all sites as icons of the menu, which takes components. A new one on each turn would load its picture again. */
function useTiles(places: FramePlace[]): (id: string) => ScreenShellIcon {
  const known = JSON.stringify(places.flatMap(({ sites }) => sites.map(({ id, name, icon }) => [id, name, icon])));
  return useMemo(() => { const all = new Map((JSON.parse(known) as [string, string, number | null][]).map(([id, name, icon]) => [id, () => <SiteTile id={id} name={name} icon={icon} small />])); return id => all.get(id) ?? icons.site; }, [known]);
}

export function FrameShell({ email, places, at, children }: { email: string; places: FramePlace[]; at?: string; children: ReactNode }) {
  const go = useGo(), pathname = usePathname(), { hosted, support } = useService(), tile = useTiles(places);
  // With only one there is never a question which one is meant.
  const here = places.find(place => place.id === at) ?? (places.length === 1 ? places[0] : undefined);
  const paths = new Map<string, string>(), item = (id: string, label: string, icon: ScreenShellIcon, path: string) => { paths.set(id, path); return { id, label, icon }; };
  const page = (place: FramePlace) => item(`workspace:${place.id}`, "Workspace", icons.workspace, `/workspace/${place.id}`);
  const sites = (place: FramePlace) => [
    ...place.sites.map(site => (place.open ? item(`site:${site.id}`, site.name, tile(site.id), `/${site.id}`) : item(`site:${site.id}`, `${site.name} settings`, icons.settings, `/${site.id}/settings`))),
    ...(place.adds && place.open ? [item(`add:${place.id}`, "Add a site", icons.add, `/new?workspace=${place.id}`)] : []),
  ];
  const known = places.flatMap(place => place.sites), every = known.length > 1 ? [item("sites", "All sites", icons.sites, "/sites")] : [];
  if (!hosted) return <OwnFrame email={email} places={places} known={known} every={every} paths={paths} active={pathname === "/sites" ? "sites" : ""} items={places.flatMap(place => place.sites.map(site => item(`site:${site.id}`, site.name, tile(site.id), `/${site.id}`)))}>{children}</OwnFrame>;
  const nav = [...every, ...(here ? [page(here)] : []), item("account", "Your account", icons.account, "/account"), ...(support ? [{ id: "help", label: "Help", icon: icons.help }] : [])];
  const sections = here ? [{ id: "sites", label: "Sites", items: sites(here) }].filter(section => section.items.length) : places.map(place => ({ id: place.id, label: place.name, items: [page(place), ...sites(place)] }));
  return <MemberShell skip="Skip to the page" activeId={pathname === "/new" ? `add:${here?.id}` : [...paths].find(([, path]) => path === pathname)?.[0] ?? ""}
    workspace={{
      name: here?.name ?? "FrondSight", mark: here ? <SiteTile id={here.id} name={here.name} /> : <Mark />, options: places.map(({ id, name }) => ({ id, name, mark: <SiteTile id={id} name={name} /> })), activeId: here?.id ?? "", onSelect: id => go(`/workspace/${id}`),
      actions: [{ id: "new", label: "New workspace", icon: icons.add, onSelect: () => go("/workspace/new") }],
    }}
    nav={nav} sections={sections} address={id => paths.get(id)}
    email={email} detail={here?.role} places={here ? [here] : places}>
    {children}
  </MemberShell>;
}

type Item = { id: string; label: string; icon: ScreenShellIcon };
/** The same on an install of one's own, which has neither workspaces to choose from nor a page for an account. */
function OwnFrame({ email, places, known, every, items, paths, active, children }: { email: string; places: FramePlace[]; known: ListedSite[]; every: Item[]; items: Item[]; paths: Map<string, string>; active: string; children: ReactNode }) {
  const go = useGo();
  return <MemberShell skip="Skip to the page" activeId={active}
    workspace={{ name: "FrondSight", mark: <Mark />, panel: close => <SiteSwitcher sites={known} to={id => `/${id}`} after={places.some(place => place.adds) ? [{ id: "add", label: "Add a site", icon: icons.add, href: "/new" }] : []} onClose={close} /> }}
    nav={every} sections={[{ id: "own", label: "Sites", items }]} address={id => paths.get(id)}
    email={email} detail={places[0]?.role} places={[]} entries={known.length ? [{ id: "password", label: "Your password", icon: icons.password, onSelect: () => go(`/${known[0].id}/settings?tab=team`) }] : []}>
    {children}
  </MemberShell>;
}
