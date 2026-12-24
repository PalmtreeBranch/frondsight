import type { Opened } from "../auth/keys.ts";
import { changeKey, listKeys, makeKey, nameOf, OLD_FOR, renewKey, revokeKey, type Hand, type OldFor } from "../auth/making.ts";
import { forKeys, isRight, RIGHTS, type Right, type Role } from "../auth/roles.ts";
import { opensSites } from "../auth/keys.ts";
import { planById } from "../billing/plans.ts";
import { isUuid, one } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { tagOrigin } from "../domain/names.ts";
import { count } from "../format.ts";
import { OWN_NAME, snippet } from "../snippet.ts";
import { botMonth } from "../bots/count.ts";
import { usageOf } from "../usage/meter.ts";
import { PER_WORKSPACE, roomFor } from "../workspace/caps.ts";
import { addSite, currencyOf, siteName, timezoneOf } from "../workspace/sites.ts";
import { lockedText, standing } from "../workspace/standing.ts";
import { object, settle } from "./args.ts";
import { aimSaid, domainsOf, read, SITE_FIELDS } from "./sites.ts";
import type { By, Place, WorkspaceChange, WorkspaceReport } from "./types.ts";
import { quoted, Wrong } from "./wrong.ts";

/** What programs ask and change about a workspace as a whole, and not about one of its sites. None of it has numbers of visitors, so it answers also where the reports are locked. */
const text = (description: string, more: object = {}) => ({ type: "string", description, ...more });

/** The tag as it goes into a page. From a name of the site's own it needs one word more. */
async function tagOf(siteId: string): Promise<string> { const from = await tagOrigin(siteId, publicUrl()); return snippet(from, siteId, from === publicUrl() ? "" : ` ${OWN_NAME[0]}="${OWN_NAME[1]}"`); }
export const siteTold = async (site: Site) => ({
  id: site.id, name: site.name, domains: site.hostnames, timezone: site.timezone, currency: site.currency, aim: site.aim, aimSaid: aimSaid(site.aim), weeklySummary: site.weekly_summary,
  added: (site as Site & { created_at: Date }).created_at, tag: await tagOf(site.id), open: `${publicUrl()}/${site.id}`,
});
/** What is for a key of every site. One for some sites would learn or do more than its list says. */
function forEvery({ reach }: Opened, what: string): void { if (reach) throw new Wrong("no_right", `${what} is for a key that opens every site, and this one opens some.`); }

export const placeReports: WorkspaceReport[] = [
  {
    scope: "workspace", name: "whoami", title: "This key", right: null, input: object({}), everybody: "It is about the key.",
    description: "What this key or connected app may do, which sites it opens, and until when. Ask it first to see whether a key works.",
    async run({ opened, sites }) {
      const { kind, id, name, workspaceId, reach, rights } = opened, about = await one<{ name: string; ends: Date | null }>("select w.name, (select expires_at from frondsight.api_keys where id = $2) as ends from frondsight.workspaces w where w.id = $1", [workspaceId, kind === "key" ? id : null]);
      return { kind, id, name, rights: rights.map(right => ({ right, means: RIGHTS[right].label })), everySite: !reach, sites: sites.map(({ id, name }) => ({ id, name })), endsAt: about?.ends ?? null, workspace: { id: workspaceId, name: about?.name ?? null } };
    },
  },
  {
    scope: "workspace", name: "list_sites", title: "Sites", right: "read", input: object({}), everybody: "It lists sites and no visitors.",
    description: "Every site that this key opens, with its domains, its time zone, its currency, what it aims at, and the tag for its pages. The id of a site is what other addresses take as site.",
    run: ({ sites }) => Promise.all(sites.map(siteTold)),
  },
  {
    scope: "workspace", name: "get_plan", title: "Plan and use", right: "read", input: object({}), everybody: "It is about the workspace.",
    description: "Only on a service, and only for a key that opens every site: which plan the workspace has, until when, how many events came in this month, how many are in the plan, and where collecting stops. An event is a page view or an event of yours. Visits of bots have a room of their own, as large as the plan.",
    async run({ opened, sites }) {
      if (!hosted()) throw new Wrong("unknown_name", "There is no plan here.");
      forEvery(opened, "The plan");
      const now = await standing(opened.workspaceId, true), [used, bots] = await Promise.all([usageOf(opened.workspaceId), botMonth(opened.workspaceId)]);
      return {
        state: now.state, plan: planById(now.plan) ? `${count(planById(now.plan)!.events)} events a month` : null, free: now.gift, until: now.until, renews: now.state === "active" && !now.cancels && !now.gift, reports: now.reports, collects: now.collects,
        month: used.month, events: { used: used.events, inPlan: now.limit, stopsAt: now.ceiling, refused: used.refused }, bots: { used: bots.used - bots.over, room: bots.room, refused: bots.over, month: bots.month }, sites: { used: sites.length, room: PER_WORKSPACE.sites },
      };
    },
  },
  {
    scope: "workspace", name: "list_keys", title: "Keys", right: "keys", input: object({}), everybody: "It lists keys.",
    description: "Every key of the workspace: what it may do, which sites it opens, when it was used last and when it ends. The key itself is shown once, when it is made, and never again.",
    async run({ opened }) { return (await listKeys(await handOf(opened), opened.workspaceId)).map(key => ({ id: key.id, name: key.name, startsWith: key.prefix, rights: key.rights, sites: key.sites, made: key.made, lastUsed: key.used, uses: key.uses, endsAt: key.ends, over: key.over || key.idle, oldUntil: key.old, self: key.id === opened.id })); },
  },
];

/** Whoever made the key, as far as the key goes. */
async function handOf({ id, kind, person, workspaceId, reach, rights }: Opened): Promise<Hand> {
  const place = await one<{ role: Role; only_sites: string[] | null }>("select role, only_sites from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [workspaceId, person]);
  if (kind !== "key" || !person || !place) throw new Wrong("no_right", "Only a key whose maker is known can look after other keys.");
  return { person, role: place.role, sites: reach ?? place.only_sites, key: { id, rights } };
}
const RIGHT_LIST = { type: "array", items: { type: "string" }, description: `What it may do: ${forKeys(Object.keys(RIGHTS) as Right[]).map(right => `${right} (${RIGHTS[right].label.toLowerCase()})`).join(", ")}. No more than this key may itself.` };
const KEY_FIELDS = { name: text("What it is for, so that somebody knows it later."), rights: RIGHT_LIST, sites: { type: "array", items: { type: "string" }, description: "The ids of the sites it opens. Left out or null: every site, also new ones." }, ends: text("Its last day, YYYY-MM-DD, or never.") };
const KEY = { id: text("Which key, by its id from list_keys.") };
function rightsIn(value: unknown): Right[] {
  if (!Array.isArray(value) || !value.length) throw new Wrong("wrong_value", "rights must be a list of at least one right.", { field: "rights" });
  const strange = value.find(one => !isRight(one)); if (strange !== undefined) throw new Wrong("wrong_value", `There is no right called ${quoted(strange)}.`, { field: "rights", known: forKeys(Object.keys(RIGHTS) as Right[]) });
  return [...new Set(value)] as Right[];
}
/** What the form checks in words about ticks and pages, said for a program. */
function sitesIn(value: unknown, sites: Site[]): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || !value.length || value.some(one => typeof one !== "string")) throw new Wrong("wrong_value", "sites must be a list of at least one id of a site, or null for every site.", { field: "sites" });
  const strange = value.find(one => !sites.some(({ id }) => id === one));
  if (strange !== undefined) throw new Wrong("wrong_value", `There is no site with the id ${quoted(strange)}.`, { field: "sites", known: sites.slice(0, 100).map(({ id }) => id) });
  return value;
}
function nameIn(value: unknown): string {
  if (typeof value !== "string") throw new Wrong("wrong_value", "name must be text.", { field: "name" });
  return nameOf(value);
}
const endIn = (value: unknown) => (value === "never" ? null : value as string);
const id = (value: unknown): string => { if (!isUuid(value)) throw new Wrong("not_found", "No key has that id. list_keys gives the ids there are.", { field: "id" }); return value.toLowerCase(); };
/** The key that is asked about, as this hand sees it. Any other is answered like one that does not exist. */
async function keyFor(hand: Hand, workspaceId: string, asked: unknown) { const wanted = id(asked), found = (await listKeys(hand, workspaceId)).find(key => key.id === wanted); if (!found) throw new Wrong("not_found", "No key has that id. list_keys gives the ids there are.", { field: "id" }); return found; }

export const placeChanges: WorkspaceChange[] = [
  {
    scope: "workspace", name: "create_site", title: "Add a site", right: "manage", input: object(SITE_FIELDS, ["name", "domains", "timezone", "currency"]),
    description: "Adds a site to the workspace, for a key that opens every site. The answer has the tag for its pages. When a site has one of the domains already, nothing is added and the answer says which one it is, so a script can run twice.",
    async run({ opened }, args, _, { dry }) {
      forEvery(opened, "Adding a site");
      const wanted = { name: read("name", () => siteName(args.name)), hostnames: domainsOf(args.domains), timezone: await read("timezone", () => timezoneOf(args.timezone)), currency: read("currency", () => currencyOf(args.currency)) };
      const free = async (sites: { id: string; name: string; hostnames: string[] }[]) => {
        const there = sites.find(site => site.hostnames.some(host => wanted.hostnames.includes(host))), host = there?.hostnames.find(host => wanted.hostnames.includes(host));
        if (there) throw new Wrong("taken", `The site ${there.name} has ${host} already. Its id is ${there.id}.`, { field: "domains", known: [{ id: there.id, name: there.name }] });
      };
      if (dry) { await free(await opensSites(opened)); await roomFor("sites", opened.workspaceId); const { hostnames, ...rest } = wanted; return { dry: true, would: "add", ...rest, domains: hostnames }; }
      // Looked at once more where the row is added, because two scripts can come at the same time.
      const added = await addSite(opened.workspaceId, wanted, async db => free((await db.query("select id, name, hostnames from frondsight.sites where workspace_id = $1 and closed_at is null", [opened.workspaceId])).rows));
      const { hostnames, ...rest } = wanted;
      return { id: added, ...rest, domains: hostnames, tag: await tagOf(added), open: `${publicUrl()}/${added}/settings?tab=install` };
    },
  },
  {
    scope: "workspace", name: "create_key", title: "Make a key", right: "keys", input: object(KEY_FIELDS, ["name", "rights"]),
    description: "Makes a key that may do no more than this one, opens no other site and ends no later. key in the answer is shown this once. What a key made ends with it.",
    async run({ opened, sites: open }, { name, rights, sites, ends }, _, { dry }) {
      const wanted = { name: nameIn(name), rights: rightsIn(rights), sites: sitesIn(sites, open), ends: endIn(ends) ?? null }, hand = await handOf(opened);
      const made = await makeKey(hand, opened.workspaceId, wanted, dry); if (dry) return { dry: true, would: "add", name: wanted.name, rights: made.rights, sites: made.sites, endsAt: made.endsAt };
      return { id: made.id, key: made.key, name: wanted.name, rights: made.rights, sites: made.sites, endsAt: made.endsAt };
    },
  },
  {
    scope: "workspace", name: "change_key", title: "Change a key", right: "keys", input: object({ ...KEY, ...KEY_FIELDS }, ["id"]),
    description: "Gives a key that was made with yours another name, other rights, sites or another end. The key itself stays the same, and what you do not send stays as it is.",
    async run({ opened, sites: open }, { id: asked, name, rights, sites, ends }, _, { dry }) {
      const hand = await handOf(opened), { id, name: was } = await keyFor(hand, opened.workspaceId, asked), wanted = { ...(name === undefined ? {} : { name: nameIn(name) }), ...(rights === undefined ? {} : { rights: rightsIn(rights) }), ...(sites === undefined ? {} : { sites: sitesIn(sites, open) }), ...(ends === undefined ? {} : { ends: endIn(ends) }) };
      if (!Object.keys(wanted).length) throw new Wrong("missing", "Give at least one field to change.");
      const { rights: now, sites: opens, endsAt } = await changeKey(hand, opened.workspaceId, id, wanted, dry); return { ...(dry ? { dry: true, would: "change" } : {}), id, name: wanted.name ?? was, rights: now, sites: opens, endsAt };
    },
  },
  {
    scope: "workspace", name: "renew_key", title: "Renew a key", right: "keys", input: object({ ...KEY, old: text("How long the old one goes on working: now ends it at once, day and week leave time to put the new one in place.", { enum: Object.keys(OLD_FOR) }) }, ["id", "old"]),
    description: "Gives a key that was made with yours a new secret with the same rights. key in the answer is shown this once.",
    async run({ opened }, { id: asked, old }, _, { dry }) {
      if (!Object.hasOwn(OLD_FOR, String(old))) throw new Wrong("wrong_value", "old must be one of now, day, week.", { field: "old", known: Object.keys(OLD_FOR) });
      const hand = await handOf(opened), { id, name } = await keyFor(hand, opened.workspaceId, asked), made = await renewKey(hand, opened.workspaceId, id, old as OldFor, dry); if (dry) return { dry: true, would: "renew", id, name };
      return { id, name, key: made.key, oldUntil: made.oldUntil };
    },
  },
  {
    scope: "workspace", name: "delete_key", title: "End a key", right: "keys", destroys: true, evenLocked: true, input: object(KEY, ["id"]),
    description: "Ends a key at once, and every key that was made with it.",
    async run({ opened }, { id: asked }, _, { dry }) {
      const hand = await handOf(opened), { id, name, below } = await keyFor(hand, opened.workspaceId, asked);
      await revokeKey(hand, opened.workspaceId, id, dry);
      return { deleted: { id, name }, withIt: below, ...(dry ? { dry: true } : {}) };
    },
  },
];
export const placeReportBy = (name: string) => placeReports.find(report => report.name === name);
export const placeChangeBy = (name: string) => placeChanges.find(change => change.name === name);
/** Whether a report or a change of the workspace is there for whoever asks. A plan is only on a service. */
export const isHere = ({ name }: { name: string }) => name !== "get_plan" || hosted();

export const placeOf = async (opened: Opened, sites?: Site[]): Promise<Place> => ({ opened, sites: sites ?? await opensSites(opened) });
export const byOf = ({ kind, id, name, person, reach }: Opened): By => ({ kind, id, name, person, all: reach === null });
/** One question about the workspace, checked like every other. */
export async function placeReport(report: WorkspaceReport, place: Place, asked: Record<string, unknown>): Promise<unknown> {
  // Without a plan somebody still sees what there is. Whoever is suspended does not.
  const now = await standing(place.opened.workspaceId); if (now.state === "suspended" || now.state === "closed") throw new Wrong("locked", lockedText(now));
  if (report.right && !place.opened.rights.includes(report.right)) throw new Wrong("no_right", `${report.name} needs the right "${RIGHTS[report.right].label}".`);
  return report.run(place, settle(report.input, asked), undefined as never);
}
