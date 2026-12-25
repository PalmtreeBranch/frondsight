import { chosenReaders } from "../alerts/notify.ts";
import { dropUnwanted } from "../alerts/tell.ts";
import { waysOf } from "../alerts/where.ts";
import { readersOf, stillMay } from "../auth/rights.ts";
import { checkEmail } from "../auth/rules.ts";
import { pool, tx } from "../core/db.ts";
import { hosted, publicUrl } from "../core/env.ts";
import { forgetSite, siteById, type Site } from "../core/sites.ts";
import { changeShare, ENDS, endShare, linkPassword, listShares, makeShare, nameFree, NAMELESS, type Share } from "../share/links.ts";
import { NEEDS, readShows, SHOWS, type Shows } from "../share/shows.ts";
import { roomFor } from "../workspace/caps.ts";
import { object } from "./args.ts";
import { read } from "./sites.ts";
import type { By, Change, Report } from "./types.ts";
import { quoted, Wrong } from "./wrong.ts";

/** What goes out about a site to people without an account, and by mail: shared pages, and who gets the messages. Both take the right to share, as in the app. */
const text = (description: string, more: object = {}) => ({ type: "string", description, ...more });
const ALL = Object.keys(SHOWS) as Shows[], DAYS = Object.keys(ENDS).filter(days => days !== "never").map(Number), MOST = 20;
const ID = { id: text("Which page, by its id from list_shares.") }, FIELDS = {
  name: text("What your team calls it, up to 60 letters. Whoever opens the page does not see it."),
  shows: { type: "array", items: { type: "string", enum: ALL }, description: `What the page shows. ${ALL.map(key => `${key}: ${SHOWS[key].label.toLowerCase()}${NEEDS[key] ? `, only together with ${NEEDS[key]}` : ""}.`).join(" ")}` },
  password: { type: ["string", "null"], writeOnly: true, format: "password", description: "What somebody has to type before they see it, 8 letters or more. Null for none. It can be set and never read." },
};
const LASTS = `How many days it works from now: ${DAYS.join(", ")}. Null until somebody ends it.`;
const GONE = "No shared page has that id. list_shares gives the ids there are.";

/** What a link belongs to ends with whoever made it, so it cannot be nobody's. */
function maker({ person }: By): string { if (!person) throw new Wrong("no_right", "Only a key whose maker is known can share something."); return person; }
/** Spelled in one way, without line breaks, so that a script which runs twice finds the name again. */
function nameIn(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
  if (!name) throw new Wrong("wrong_value", NAMELESS, { field: "name" });
  if (name.length > 60) throw new Wrong("wrong_value", "name can have 60 letters at most.", { field: "name" });
  return name;
}
/** The form cannot tick what needs something else. A program is told, because a page with less than it asked for would look finished. */
function showsIn(value: unknown): Shows[] {
  if (!Array.isArray(value)) throw new Wrong("wrong_value", `shows must be a list, such as ["web"].`, { field: "shows", known: ALL });
  const strange = value.find(one => !ALL.includes(one)); if (strange !== undefined) throw new Wrong("wrong_value", `A page cannot show ${quoted(strange)}.`, { field: "shows", known: ALL });
  const alone = (value as Shows[]).find(key => NEEDS[key] && !value.includes(NEEDS[key])); if (alone) throw new Wrong("wrong_value", `${alone} needs ${NEEDS[alone]} in the list as well.`, { field: "shows", known: ALL });
  return read("shows", () => readShows(value));
}
function passwordIn(value: unknown): string {
  if (value === null) return "";
  // An empty one is a mistake in a script more often than a wish to have none.
  if (typeof value !== "string" || !value) throw new Wrong("wrong_value", "password must be text of 8 letters or more, or null for none.", { field: "password" });
  return read("password", () => linkPassword(value));
}
function daysIn(value: unknown): string { if (value === null) return "never"; if (!DAYS.includes(value as number)) throw new Wrong("wrong_value", `days must be one of ${DAYS.join(", ")}, or null for no end.`, { field: "days", known: [...DAYS, null] }); return String(value); }
const addressOf = (id: string) => `${publicUrl()}/share/${id}`;
const told = ({ id, name, shows, password, ends, ended, views, seen, created }: Share) => ({ id, address: addressOf(id), name, shows, password, endsAt: ends, ended, views, lastSeen: seen, made: created });
async function find(site: Site, id: unknown): Promise<Share> { const found = (await listShares(site.id)).find(one => one.id === id); if (!found) throw new Wrong("not_found", GONE, { field: "id" }); return found; }

export const getShares: Report[] = [
  {
    name: "list_shares", title: "Shared pages", right: "read", programs: true, everybody: "It lists pages and no visitors.", input: object({}), output: {},
    description: "The shared pages of a site, the newest first: what each shows, until when it works, and how often it was opened. Whoever has an address sees the numbers, so an assistant is not told.",
    run: async site => (await listShares(site.id)).map(told),
  },
  {
    name: "get_delivery", title: "Who gets the messages", right: "read", programs: true, everybody: "It is about mails and not about visitors.", input: object({}), output: {},
    description: "Who gets the alerts and summaries of a site by mail, who else could, and whether the summaries of the week and of the month come. An assistant is not told, because these are addresses.",
    run: async site => delivery((await siteById(site.id, true)) ?? site),
  },
];
const delivery = async (site: Site) => {
  const readers = (await readersOf(site.id)).map(({ email }) => email), left = (some: string[]) => some.filter(email => !site.alert_emails.includes(email));
  // Somebody who may no longer open the site gets nothing, also while their address still stands there.
  return { to: hosted() ? readers.filter(email => site.alert_emails.includes(email)) : site.alert_emails, others: left(readers), week: site.weekly_summary, month: site.monthly_summary };
};
/** On a service only people who may open the site, or a site could write to strangers in our name. */
async function addressesIn(site: Site, value: unknown): Promise<string[]> {
  if (!Array.isArray(value) || value.length > MOST && !hosted()) throw new Wrong("wrong_value", `to must be a list of addresses${hosted() ? "" : `, ${MOST} at most`}. An empty one means that nobody gets a mail.`, { field: "to" });
  const wanted = [...new Set(value.map(one => read("to", () => { if (typeof one !== "string" || one.length > 1_000) throw new Error("Write each address as text, such as anna@example.com."); return checkEmail(one); })))];
  if (!hosted()) return wanted;
  const readers = (await readersOf(site.id)).map(({ email }) => email), strange = wanted.find(email => !readers.includes(email));
  if (strange) throw new Wrong("wrong_value", `Nobody who may open this site has the address ${strange}. Invite them first.`, { field: "to", known: readers });
  return wanted;
}

export const shareChanges: Change[] = [
  {
    name: "make_share", title: "Share a page", right: "share", programs: true, input: object({ ...FIELDS, days: { type: ["integer", "null"], description: `${LASTS} Left out, it is 30.` } }, ["name", "shows"]),
    description: "Makes a page with the numbers of a site for people without an account, and answers with its address. Whoever has the address sees it. When a page with this name works already, no second one is made, so a script can run twice.",
    async run(site, { name: called, shows: wanted, password = null, days = 30 }, by, { dry }) {
      const person = maker(by), name = nameIn(called), shows = showsIn(wanted), secret = passwordIn(password), ends = daysIn(days);
      if (dry) { await tx(async db => { await stillMay(db, site.id, person, "share"); await nameFree(db, site.id, name); await roomFor("shares", site.id, db); }); return { dry: true, would: "add", name, shows, password: secret !== "" }; }
      const { id, address, endsAt, password: has, shows: stored } = told(await find(site, await makeShare(site.id, person, { name, shows, password: secret, ends }, true)));
      return { id, address, name, shows: stored, password: has, endsAt };
    },
  },
  {
    name: "change_share", title: "Change a shared page", right: "share", programs: true, input: object({ ...ID, ...FIELDS, days: { type: ["integer", "null"], description: LASTS } }, ["id"]),
    description: "Changes the name of a shared page, what it shows, its password or how long it works. Its address stays the same, and so does what you do not send. Another password locks out whoever came in with the old one.",
    async run(site, { id: asked, name, shows, password, days }, by, { dry }) {
      const person = maker(by), before = await find(site, asked);
      if ([name, shows, password, days].every(value => value === undefined)) throw new Wrong("missing", "Give at least one field to change.");
      const wanted = { name: name === undefined ? null : nameIn(name), shows: shows === undefined ? null : showsIn(shows), password: password === undefined ? null : passwordIn(password), ends: days === undefined ? null : daysIn(days) };
      if (!dry) await changeShare(site.id, person, before.id, wanted);
      const now = dry ? { ...before, name: wanted.name ?? before.name, shows: wanted.shows ?? before.shows, password: wanted.password === null ? before.password : wanted.password !== "" } : await find(site, before.id), { id, address, endsAt } = told(now);
      return { ...(dry ? { dry: true, would: "change" } : { endsAt }), id, address, name: now.name, shows: now.shows, password: now.password };
    },
  },
  {
    name: "end_share", title: "End a shared page", right: "share", programs: true, destroys: true, evenLocked: true, input: object(ID, ["id"]),
    description: "Ends a shared page at once. Whoever has its address sees nothing from now on, and it cannot be brought back.",
    async run(site, { id: asked }, _, { dry }) {
      const { id, name } = await find(site, asked); if (!dry) await endShare(site.id, id);
      return { ended: { id, name }, ...(dry ? { dry: true } : {}) };
    },
  },
  {
    name: "save_delivery", title: "Choose who gets the messages", right: "share", programs: true, input: object({ to: { type: "array", items: { type: "string" }, description: "The addresses that get the alerts and summaries of the site. The list takes the place of the one before, and an empty one means nobody. On a service only people who may open the site." } }, ["to"]),
    description: "Chooses who gets the alerts and summaries of a site by mail. Whether the summaries come is up to save_weekly. Whoever stopped these mails for themselves still gets none.",
    async run(site, { to }, by, { dry }) {
      const wanted = await addressesIn(site, to), person = maker(by); if (dry) return { dry: true, would: "change", to: wanted };
      await tx(async db => {
        await stillMay(db, site.id, person, "share");
        const readers = hosted() ? await readersOf(site.id, db) : [], emails = hosted() ? await chosenReaders(db, site, readers.filter(({ email }) => wanted.includes(email)).map(({ id }) => id)) : wanted;
        await db.query("update frondsight.sites set alert_emails = $2 where id = $1", [site.id, emails]);
      });
      forgetSite(site.id); const saved = await siteById(site.id, true); if (!saved) throw new Wrong("not_found", "This site no longer exists.");
      await dropUnwanted(pool(), saved, await waysOf(saved));
      return { to: (await delivery(saved)).to };
    },
  },
];
