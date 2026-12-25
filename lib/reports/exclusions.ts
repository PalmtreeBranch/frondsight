import { publicUrl } from "../core/env.ts";
import { changeLeftOut, WHY, type LeftKind } from "../ingest/left-out.ts";
import { howMany, removalOf, startRemoval, wantEvents, wantVisits, type Want } from "../ingest/remove.ts";
import { RUSH, shieldNow, shieldOn } from "../ingest/shield.ts";
import { skippedOf } from "../ingest/skipped.ts";
import type { Site } from "../core/sites.ts";
import { keyView } from "../share/view.ts";
import { narrowBy, narrowedBy, object } from "./args.ts";
import type { Change, Report } from "./types.ts";

const LISTS = { pages: "paths", hosts: "hosts", addresses: "addresses", countries: "countries" } as const satisfies Record<string, LeftKind>;
const texts = (value: unknown, name: string): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || /[\n,;]/.test(item) || !item.trim())) throw new Error(`${name} must be a list of texts, one for each entry.`);
  return value as string[];
};
/** Addresses can lead to people, so they are read on the page of the settings and nowhere else. */
const shown = (kind: keyof typeof LISTS, entries: string[]) => ({ kind, holds: entries.length, entries: kind === "addresses" ? null : entries });

export const listExclusions: Report = {
  name: "list_exclusions", title: "What is not counted", right: "read", input: object({}), everybody: "It is about what is not counted, so there are no visits that it could narrow.", output: {},
  description: "What this site does not count, and why: its lists of pages, hosts and countries, how often each of them left something out in the last 30 days, the protection from fake visits that arrive in a rush, and how far a removal of visits, events or payments is. Network addresses are left out too, and only their number is said, because an address can be a person.",
  async run(site, _args, viewer) {
    const { paths = [], hosts = [], countries = [], addresses = [] } = site.left_out ?? {}, [rows, shield, removal] = await Promise.all([skippedOf(site.id, 30), shieldNow(site), removalOf(site.id)]);
    return {
      pages: paths, hosts, countries, addresses: addresses.length, leftOut: rows.filter(({ why, hits }) => hits > 0 && [...Object.values<string>(WHY), RUSH].includes(why)),
      spamProtection: { mode: site.shield, on: shieldOn(site), ...(shield && { since: shield.since, until: shield.until }) },
      // Whose payments went is for those who may see customers.
      removal: removal && { what: removal.want.kind === "payments" && !viewer.money ? "Payments" : removal.what, gone: removal.done, of: removal.of, at: removal.at, over: removal.over ?? null, ...(removal.stopped && { stopped: true }) },
      open: `${publicUrl()}/${site.id}/settings?tab=exclusions`,
    };
  },
};

const period = { from: { type: "string", description: "The first day, such as 2026-05-01 by the clock of the site, or a moment such as 2026-05-01T14:30:00Z." }, to: { type: "string", description: "The last day, which counts as a whole one, or the moment before which it ends." } };
const dryly = "Ask with dry first: it says how many there are and removes nothing.";
/** Says how many there are, and begins once whoever asks has written the name. */
async function take(site: Site, wanted: { want: Want; what: string }, { confirm, name, dry }: { confirm: unknown; name: string; dry: boolean }) {
  const { said } = await howMany(site, wanted.want);
  if (dry) return { found: said, what: wanted.what, removing: false };
  if (confirm !== name) throw new Error(`Write ${JSON.stringify(name)} as confirm to remove ${said}. Nothing brings them back.`);
  await startRemoval(site, wanted);
  return { found: said, what: wanted.what, removing: true };
}

/** What a program may change here. The list of changes takes them from this file. */
export const exclusionChanges: Change[] = [
  {
    name: "leave_out", title: "Leave visits out", right: "manage",
    input: object({ kind: { type: "string", enum: Object.keys(LISTS), description: "Which list." }, add: { type: "array", items: { type: "string" }, description: "Entries to put on it: /pricing or /admin/*, staging.example.com or *.example.com, 203.0.113.7 or 203.0.113.0/24, SE or Sweden." }, remove: { type: "array", items: { type: "string" }, description: "Entries to take off it." } }, ["kind"]),
    description: "Changes what the site does not count: pages, hosts, addresses or countries. It holds from now on, and what was counted before stays. On a service, what is left out does not count towards the plan. The answer holds the list as it is then, and for addresses only how many there are.",
    async run(site, { kind, add, remove }, _by, { dry }) {
      if (typeof kind !== "string" || !Object.hasOwn(LISTS, kind)) throw new Error(`kind must be one of ${Object.keys(LISTS).join(", ")}.`);
      const on = texts(add, "add"), off = texts(remove, "remove"), list = kind as keyof typeof LISTS;
      if (!on.length && !off.length) throw new Error("Give add or remove. Without either, nothing changes.");
      return shown(list, await changeLeftOut(site.id, LISTS[list], on, off, dry));
    },
  },
  {
    name: "remove_visits", title: "Remove visits", right: "remove", destroys: true,
    input: object({ ...period, ...narrowBy("visits"), short: { type: "boolean", description: "Only visits of one page that lasted less than a second. Default false." }, confirm: { type: "string", description: "The name of the site, written out. Not needed with dry." } }, ["from", "to"]),
    description: `Removes visits that should never have been counted, such as fake ones, with their page views and events, for good. Payments, leads and what a server sent stay, without the visit, and accounts keep where they came from. On a service, the month does not get the events back. list_exclusions says how far it is. ${dryly}`,
    async run(site, args, _by, { dry }) {
      const { filters } = await narrowedBy(site, args, "visits", keyView(["read", "visits"]));
      return take(site, wantVisits(site, { from: args.from, to: args.to, filters, short: args.short }), { confirm: args.confirm, name: site.name, dry });
    },
  },
  {
    name: "delete_events", title: "Delete an event", right: "remove", destroys: true,
    input: object({ ...period, event: { type: "string", description: "The name of the event as it is sent, from list_events." }, visitor: { type: "string", description: "Only those of one visitor, by the id that the script keeps in the browser of somebody who agreed, as frondsight_id." }, confirm: { type: "string", description: "The name of the event, written out. Not needed with dry." } }, ["from", "to", "event"]),
    description: `Deletes one event between two days, such as a test, for good. Not for payments, subscriptions, leads and page views, and not for what a connected database or payment company would bring back. Visits and accounts stay. list_exclusions says how far it is. ${dryly}`,
    async run(site, { from, to, event, visitor, confirm }, _by, { dry }) {
      const wanted = wantEvents(site, { from, to, name: event, visitor });
      return take(site, wanted, { confirm, name: wanted.want.name, dry });
    },
  },
];
