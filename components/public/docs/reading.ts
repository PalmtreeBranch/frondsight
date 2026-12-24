import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import { sitesFor, type SiteEntry } from "@/lib/auth/rights.ts";
import { can } from "@/lib/auth/roles.ts";
import type { Member } from "@/lib/auth/session.ts";
import { hosted } from "@/lib/core/env.ts";
import { pageOf, placeOf } from "@/lib/docs/places.ts";
import type { Filling } from "@/lib/docs/read.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { reader } from "../signed-in.ts";

/** Who reads a page of the documentation, and what the examples on it are for. */
export interface Reading {
  member?: Member; sites: SiteEntry[]; /** The one whose id stands in the examples: the one they chose, or the only one they have. */ site?: SiteEntry;
  /** The page that is open. */ here: string; /** What somebody looks for, on the page with everything that was found. */ asked: string; /** The address of this install, and the id of the site. */ filling: Filling;
  /** The address of another page here, which keeps the site that was chosen. */ way: (to: string) => string; /** Where a place that a guide names is in the app, for this reader and their site. */ place: (said: string) => string | undefined;
}
export const reading = cache(async (): Promise<Reading> => {
  const member = await reader(), asked = new URL((await headers()).get("x-path") ?? "/docs", "http://here"), wanted = asked.searchParams.get("site");
  let sites: SiteEntry[] = [];
  // The docs of a service have to stand whatever else is down.
  try { if (member) sites = await sitesFor(member.id); } catch (error) { unstable_rethrow(error); }
  const chosen = sites.find(site => site.id === wanted), site = chosen ?? (sites.length === 1 ? sites[0] : undefined);
  // Several sites can still belong to a single workspace.
  const own = site ?? (new Set(sites.map(one => one.workspace_id)).size === 1 ? sites[0] : undefined), edits = !!own && can(own.role, "manage"), runs = !!own && can(own.role, "plan");
  return {
    member, sites, site, here: asked.pathname, asked: asked.searchParams.get("q") ?? "", filling: { address: await requestOrigin(), site: site?.id },
    way: to => { if (!chosen || sites.length < 2 || !to.startsWith("/docs")) return to; const [path, hash] = to.split("#"); return `${path}${path.includes("?") ? "&" : "?"}site=${chosen.id}${hash ? `#${hash}` : ""}`; },
    place: said => { const to = site && placeOf(said, { hosted: hosted(), edits, runs }); return to ? `/${site.id}/${to}` : pageOf(said, { hosted: hosted(), member: !!member, workspace: own?.workspace_id, runs }); },
  };
});
