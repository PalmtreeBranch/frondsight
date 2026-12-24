import { domainToUnicode } from "node:url";
import type { SiteEntry } from "@/lib/auth/rights.ts";
import { ROLES } from "@/lib/auth/roles.ts";
import { date } from "@/lib/format.ts";
import type { MySite } from "./sites";

/** Where the order shows, and how it is changed. */
export const ORDERED = "Every list of your sites has this order, and nobody else sees it. Move a site, and it stays there.";
/** A site for that list, from a page on the server. Nobody has to know what a workspace is when there is only one, or none to speak of. */
export const mySites = (sites: SiteEntry[], several: boolean): MySite[] => sites.map(({ id, name, icon, hostnames, workspace, role, timezone, currency, created_at }) =>
  ({ id, name, icon, hosts: hostnames.map(domainToUnicode), place: several ? workspace : undefined, role: ROLES[role].label, clock: `${timezone.replaceAll("_", " ")}, ${currency}`, since: date(created_at, timezone) }));
