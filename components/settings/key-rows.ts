import { domainToUnicode } from "node:url";
import type { AppRow } from "@/components/app/connected-apps";
import type { KeyPlace, KeyRow } from "@/components/settings/keys";
import type { SiteChoice } from "@/components/settings/ticks";
import { listKeys, type Listed } from "@/lib/auth/making.ts";
import { calledApp, OFFERED, receiver, type App } from "@/lib/auth/oauth.ts";
import { sitesFor, type Insider as Whole } from "@/lib/auth/rights.ts";
import { can, ROLES, within } from "@/lib/auth/roles.ts";
import { ago, date } from "@/lib/format.ts";

type Insider = Pick<Whole, "id" | "role" | "all">;
/** What pages show of keys and connected apps. */
export const siteChoice = ({ id, name, hostnames }: { id: string; name: string; hostnames: string[] }): SiteChoice => ({ id, name, host: hostnames[0] ? domainToUnicode(hostnames[0]) : null });
/** The sites of a workspace that somebody sees. */
export const sitesOf = async (memberId: string, workspaceId: string) => (await sitesFor(memberId)).filter(site => site.workspace_id === workspaceId);
const named = (sites: SiteChoice[], ids: string[] | null) => ids && sites.filter(({ id }) => ids.includes(id)).map(({ name }) => name);

/** Where somebody makes keys. With a site, new ones are for that site unless they choose others. */
export async function keyPlace(member: Insider, workspaceId: string, origin: string, site?: string): Promise<KeyPlace> {
  return { workspace: workspaceId, site, may: [...ROLES[member.role].rights], all: member.all, sites: (await sitesOf(member.id, workspaceId)).map(siteChoice), origin, keeps: can(member.role, "keys") };
}
const rowOf = (key: Listed, { sites }: KeyPlace, memberId: string, now: number): KeyRow => ({
  id: key.id, name: key.name, prefix: key.prefix, rights: key.rights, sites: key.sites, opens: named(sites, key.sites), by: key.person && (key.email ?? "somebody who has left"), mine: key.person === memberId,
  made: date(key.made, "UTC"), used: ago(key.used, now), uses: key.uses, ends: key.ends && date(new Date(key.ends.getTime() - 1), "UTC"), over: key.over, old: key.old && date(key.old, "UTC"), below: key.below, idle: key.idle && !key.over,
});
export const keyRows = async (member: Insider, place: KeyPlace, site?: string): Promise<KeyRow[]> => { const now = Date.now(); return (await listKeys({ person: member.id, role: member.role }, place.workspace, site)).map(key => rowOf(key, place, member.id, now)); };

/** An app is called by the address that gets its answers, because what it calls itself proves nothing. */
export function appRow(app: App, memberId: string, sites: SiteChoice[], all: boolean, now: number, where?: string): AppRow {
  const { host, local } = receiver(app.redirect_uri), mine = app.member_id === memberId;
  return { id: app.id, title: calledApp(app.name, app.redirect_uri), rights: within(app.rights, app.role), sites: app.sites, opens: named(sites, app.sites),
    detail: `${where ? `In ${where}. ` : ""}Connected by ${mine ? "you" : app.email}, ${date(app.created_at, "UTC")}. ${app.last_used_at ? `Last used ${ago(app.last_used_at, now).toLowerCase()}` : "Never used"}.${!local && app.name && app.name !== host ? ` Calls itself “${app.name}”.` : ""}`,
    ...(mine ? { change: { rights: within(OFFERED, app.role), sites, all } } : {}) };
}
