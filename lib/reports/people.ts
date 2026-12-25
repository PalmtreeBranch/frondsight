import type { Opened } from "../auth/keys.ts";
import { ownerOf } from "../auth/rights.ts";
import { ROLES, type Role } from "../auth/roles.ts";
import { checkEmail } from "../auth/rules.ts";
import { invitationsOf, inviteOnce, withdraw } from "../accounts/invitations.ts";
import { changePlace, NOBODY, peopleOf, removePerson } from "../accounts/people.ts";
import { hosted } from "../core/env.ts";
import { isUuid } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { PER_WORKSPACE } from "../workspace/caps.ts";
import { object } from "./args.ts";
import { forEvery, sitesIn } from "./reach.ts";
import { read } from "./sites.ts";
import type { WorkspaceChange, WorkspaceReport } from "./types.ts";
import { Wrong } from "./wrong.ts";

/**
 * The people of a workspace, for a program. It looks after viewers and editors: an admin has a say over whoever made the key, so
 * admins are made, changed and removed by somebody in the app. What may be done is asked again where it is stored, under the
 * same lock as for a person.
 */
const text = (description: string, more: object = {}) => ({ type: "string", description, ...more });
const GIVES: readonly Role[] = ["viewer", "editor"], ID = { id: text("Whom, by the id from list_people.") };
const ROLE = text(`${GIVES.map(role => `${role}: ${ROLES[role].hint}`).join(" ")} Admins are made in the app.`, { enum: GIVES });
const SITES = { type: ["array", "null"], items: { type: "string" }, description: "The ids of the sites they may open." };
const KEEP = { type: "boolean", description: "What happens to keys, links, widgets, addresses for messages and feeds of notes that they made and that are past their reach from now on. True lets them go on in the name of whoever made this key. Left out or false, they end. Try it with dry to see which they are." };
const APP = "Add people in Settings, Team.";

/** Whoever made the key. Everything is done in their name, and only as long as they are an admin. */
function maker(opened: Opened): string { forEvery(opened, "Looking after people"); if (opened.kind !== "key" || !opened.person) throw new Wrong("no_right", "Only a key whose maker is known can look after people."); return opened.person; }
function roleIn(value: unknown): Role { if (!GIVES.includes(value as Role)) throw new Wrong("wrong_value", "role must be viewer or editor. Admins are made in the app.", { field: "role", known: GIVES }); return value as Role; }
const idIn = (value: unknown, none: string): string => { if (!isUuid(value)) throw new Wrong("not_found", none, { field: "id" }); return value.toLowerCase(); };
const keepIn = (value: unknown = false): boolean => { if (typeof value !== "boolean") throw new Wrong("wrong_value", "keep must be true or false.", { field: "keep" }); return value; };
/** A site that is deleted can stand in a list until it is gone for good. */
const open = (ids: string[] | null, sites: Site[]) => ids && ids.filter(id => sites.some(site => site.id === id));
const names = (some: { name: string }[]) => some.map(({ name }) => name);

export const peopleReports: WorkspaceReport[] = [
  {
    scope: "workspace", name: "list_people", title: "People", right: "people", programs: true, input: object({}), everybody: "It lists the people of the workspace and no visitors.",
    description: "Everybody who may open the workspace, with their address, their role and their sites, and the invitations that nobody has answered yet. For a key that opens every site. An assistant is not told.",
    async run({ opened, sites }) {
      const me = maker(opened), [people, owner, invited] = await Promise.all([peopleOf(opened.workspaceId), ownerOf(opened.workspaceId), hosted() ? invitationsOf(opened.workspaceId) : []]);
      return {
        people: people.map(({ id, email, role, sites: theirs, since }) => ({ id, email, role, owner: id === owner?.id, sites: open(theirs, sites), since, madeThisKey: id === me })),
        invitations: invited.map(({ id, email, role, only, by, created_at, expires_at }) => ({ id, email, role, sites: open(only, sites), by, sent: created_at, endsAt: expires_at })),
        room: hosted() ? { used: people.length + invited.length, of: PER_WORKSPACE.people } : null,
      };
    },
  },
];

export const peopleChanges: WorkspaceChange[] = [
  {
    scope: "workspace", name: "invite_person", title: "Invite somebody", right: "people", programs: true, input: object({ email: text("Their address. The invitation goes there."), role: ROLE, sites: { ...SITES, description: `${SITES.description} Left out or null: every site, also new ones.` } }, ["email", "role"]),
    description: "Invites somebody by mail as a viewer or an editor. They are in once they accept. An address that is in already, or invited already, gets no mail, so a script can run twice. Only on a service.",
    async run({ opened, sites: all }, { email: address, role: asked, sites }, by, { dry }) {
      if (!hosted()) throw new Wrong("unknown_name", APP);
      const me = maker(opened), email = await read("email", () => { if (typeof address !== "string" || address.length > 1_000) throw new Error("Write a complete email address."); return checkEmail(address); }), role = roleIn(asked);
      const sent = await inviteOnce(me, opened.workspaceId, { email, role, sites: sitesIn(sites, all) }, { key: by.name, dry }); if (dry) return { dry: true, would: "invite", email, role: sent.role, sites: sent.only };
      return { id: sent.id, email, role: sent.role, sites: sent.only, endsAt: sent.expires };
    },
  },
  {
    scope: "workspace", name: "change_person", title: "Change what somebody may do", right: "people", programs: true, evenLocked: true, input: object({ ...ID, role: ROLE, sites: { ...SITES, description: `${SITES.description} Null for every site, also new ones. The list takes the place of the one before.` }, keep: KEEP }, ["id"]),
    description: "Gives a viewer or an editor another role or other sites, at once. What you do not send stays as it is.",
    async run({ opened, sites: all }, { id: asked, role, sites, keep }, _, { dry }) {
      const me = maker(opened), id = idIn(asked, NOBODY); if (role === undefined && sites === undefined) throw new Wrong("missing", "Give a role, sites or both.");
      const { role: now, ended, told } = await changePlace(me, opened.workspaceId, id, { role: role === undefined ? undefined : roleIn(role), sites: sites === undefined ? undefined : sitesIn(sites, all) }, { dry, keep: keepIn(keep) });
      return { ...(dry ? { dry: true, would: "change" } : {}), id, email: told!.email, role: now, sites: open(told!.sites, all), ended: names(ended), goesOn: told!.kept };
    },
  },
  {
    scope: "workspace", name: "remove_person", title: "Remove somebody", right: "people", programs: true, destroys: true, evenLocked: true, input: object({ ...ID, keep: KEEP }, ["id"]),
    description: "Takes a viewer or an editor out of the workspace, at once. On an install of your own their account goes with it.",
    async run({ opened }, { id: asked, keep }, _, { dry }) {
      const me = maker(opened), id = idIn(asked, NOBODY), { ended, told } = await removePerson(me, opened.workspaceId, id, undefined, { dry, keep: keepIn(keep) });
      return { removed: { id, email: told!.email }, ended: names(ended), goesOn: told!.kept, ...(dry ? { dry: true } : {}) };
    },
  },
  {
    scope: "workspace", name: "withdraw_invitation", title: "Withdraw an invitation", right: "people", programs: true, destroys: true, evenLocked: true, input: object({ id: text("Which invitation, by its id from list_people.") }, ["id"]),
    description: "Takes back an invitation that nobody has answered yet. Its link stops working. Only on a service.",
    async run({ opened }, { id: asked }, _, { dry }) {
      if (!hosted()) throw new Wrong("unknown_name", APP);
      const me = maker(opened), none = "No open invitation has that id. list_people gives the ids there are.", id = idIn(asked, none), there = (await invitationsOf(opened.workspaceId)).find(one => one.id === id); if (!there) throw new Wrong("not_found", none, { field: "id" });
      if (!dry) await withdraw(me, opened.workspaceId, id);
      return { withdrawn: { id, email: there.email }, ...(dry ? { dry: true } : {}) };
    },
  },
];
