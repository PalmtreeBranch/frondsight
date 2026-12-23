"use client";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import type { ScreenShellIcon } from "@/components/arc-pro/screen-shell/screen-shell";
import { icons } from "./icons";
import { Mark, SiteTile } from "./mark";
import { MemberShell, useGo, type Place } from "./member-shell";
import { useService } from "./providers";

/** A workspace with what the menu needs of it. While it is not `open`, all that is left of a site is its settings. */
export interface FramePlace extends Place { admin: boolean; open: boolean; sites: { id: string; name: string }[] }

export function FrameShell({ email, places, at, children }: { email: string; places: FramePlace[]; at?: string; children: ReactNode }) {
  const go = useGo(), pathname = usePathname(), { support } = useService();
  // With only one there is never a question which one is meant.
  const here = places.find(place => place.id === at) ?? (places.length === 1 ? places[0] : undefined);
  const paths = new Map<string, string>(), item = (id: string, label: string, icon: ScreenShellIcon, path: string) => { paths.set(id, path); return { id, label, icon }; };
  const page = (place: FramePlace) => item(`workspace:${place.id}`, "Workspace", icons.workspace, `/workspace/${place.id}`);
  const sites = (place: FramePlace) => [
    ...place.sites.map(site => (place.open ? item(`site:${site.id}`, site.name, icons.site, `/${site.id}`) : item(`site:${site.id}`, `${site.name} settings`, icons.settings, `/${site.id}/settings`))),
    ...(place.admin && place.open ? [item(`add:${place.id}`, "Add a site", icons.add, `/new?workspace=${place.id}`)] : []),
  ];
  const nav = [...(here ? [page(here)] : []), item("account", "Your account", icons.account, "/account"), ...(support ? [{ id: "help", label: "Help", icon: icons.help }] : [])];
  const sections = here ? [{ id: "sites", label: "Sites", items: sites(here) }].filter(section => section.items.length) : places.map(place => ({ id: place.id, label: place.name, items: [page(place), ...sites(place)] }));
  return <MemberShell skip="Skip to the page" activeId={pathname === "/new" ? `add:${here?.id}` : [...paths].find(([, path]) => path === pathname)?.[0] ?? ""}
    workspace={{
      name: here?.name ?? "FrondSight", mark: here ? <SiteTile name={here.name} /> : <Mark />, options: places.map(({ id, name }) => ({ id, name, mark: <SiteTile name={name} /> })), activeId: here?.id ?? "", onSelect: id => go(`/workspace/${id}`),
      actions: [{ id: "new", label: "New workspace", icon: icons.add, onSelect: () => go("/workspace/new") }],
    }}
    nav={nav} sections={sections} address={id => paths.get(id)}
    email={email} detail={here && (here.admin ? "Admin" : "Viewer")} places={here ? [here] : places}>
    {children}
  </MemberShell>;
}
