"use client";
import { usePathname } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import type { ScreenShellIcon } from "@/components/arc-pro/screen-shell/screen-shell";
import { icons } from "./icons";
import { Mark } from "./mark";
import { MeProvider, type Me } from "./me";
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

export function FrameShell({ email, password, mail, places, at, children }: Me & { places: FramePlace[]; at?: string; children: ReactNode }) {
  const go = useGo(), pathname = usePathname(), { hosted } = useService(), tile = useTiles(places);
  // With only one there is never a question which one is meant.
  const here = places.find(place => place.id === at) ?? (places.length === 1 ? places[0] : undefined);
  const paths = new Map<string, string>(), item = (id: string, label: string, icon: ScreenShellIcon, path: string) => { paths.set(id, path); return { id, label, icon }; };
  const page = (place: FramePlace) => item(`workspace:${place.id}`, "Workspace", icons.workspace, `/workspace/${place.id}`);
  const sites = (place: FramePlace) => [
    ...place.sites.map(site => (place.open ? item(`site:${site.id}`, site.name, tile(site.id), `/${site.id}`) : item(`site:${site.id}`, `${site.name} settings`, icons.settings, `/${site.id}/settings`))),
    ...(place.adds && place.open ? [item(`add:${place.id}`, "Add a site", icons.add, `/new?workspace=${place.id}`)] : []),
  ];
  const known = places.flatMap(place => place.sites), every = known.length > 1 ? [item("sites", "All sites", icons.sites, "/sites")] : [];
  const mine = item("account", "Your account", icons.account, "/account"), page_ = <MeProvider email={email} password={password} mail={mail}>{children}</MeProvider>;
  if (!hosted) return <OwnFrame email={email} places={places} known={known} nav={[...every, mine]} paths={paths} active={pathname.slice(1)} items={places.flatMap(place => place.sites.map(site => item(`site:${site.id}`, site.name, tile(site.id), `/${site.id}`)))}>{page_}</OwnFrame>;
  const nav = [...every, ...(here ? [page(here)] : []), mine];
  const sections = here ? [{ id: "sites", label: "Sites", items: sites(here) }].filter(section => section.items.length) : places.map(place => ({ id: place.id, label: place.name, items: [page(place), ...sites(place)] }));
  return <MemberShell skip="Skip to the page" activeId={pathname === "/new" ? `add:${here?.id}` : [...paths].find(([, path]) => path === pathname)?.[0] ?? ""}
    workspace={{
      name: here?.name ?? "FrondSight", mark: here ? <SiteTile id={here.id} name={here.name} /> : <Mark />, options: places.map(({ id, name }) => ({ id, name, mark: <SiteTile id={id} name={name} /> })), activeId: here?.id ?? "", onSelect: id => go(`/workspace/${id}`),
      actions: [{ id: "new", label: "New workspace", icon: icons.add, onSelect: () => go("/workspace/new") }],
    }}
    nav={nav} sections={sections} address={id => paths.get(id)}
    email={email} detail={here?.role} places={here ? [here] : places} site={undefined}>
    {page_}
  </MemberShell>;
}

type Item = { id: string; label: string; icon: ScreenShellIcon };
/** The same on an install of one's own, which has no workspaces to choose from. */
function OwnFrame({ email, places, known, nav, items, paths, active, children }: { email: string; places: FramePlace[]; known: ListedSite[]; nav: Item[]; items: Item[]; paths: Map<string, string>; active: string; children: ReactNode }) {
  return <MemberShell skip="Skip to the page" activeId={active}
    workspace={{ name: "FrondSight", mark: <Mark />, panel: close => <SiteSwitcher sites={known} to={id => `/${id}`} after={places.some(place => place.adds) ? [{ id: "add", label: "Add a site", icon: icons.add, href: "/new" }] : []} onClose={close} /> }}
    nav={nav} sections={[{ id: "own", label: "Sites", items }]} address={id => paths.get(id)}
    email={email} detail={places[0]?.role} places={[]} site={undefined}>
    {children}
  </MemberShell>;
}
