import type { Site } from "../core/sites.ts";
import { country } from "../format.ts";
import { placesNamed } from "../places/credit.ts";
import { ask } from "../query/ask.ts";
import { liveHistory, liveNow, LOGS, type LiveCount, type LogOf } from "../query/live.ts";
import { narrowBy, narrowedBy, object } from "./args.ts";
import type { Report } from "./types.ts";

const rows = <K extends string>(key: K, list: LiveCount[]) => list.map(({ value, visitors }) => ({ [key]: value ?? "Unknown", visitors }) as Record<K, string> & { visitors: number });
const counts = (what: string) => ({ type: "array", description: `The eight largest ${what} and how many visitors each has.` });
/** The first of many, for an answer that an assistant has to read. */
const FEW = 3;

/** What an account came with, which the log on the page leaves out. */
async function propsOf(site: Site, ids: string[]) {
  if (!ids.length) return new Map<string, Record<string, unknown>>();
  return new Map((await ask<{ id: string; props: Record<string, unknown> }>(site.id, "select id, props from frondsight.accounts where site_id = $1 and id = any($2::text[])", [site.id, ids])).map(({ id, props }) => [id, props]));
}

export const getLive: Report = {
  name: "get_live", title: "Right now", right: "read", input: object({ log: { type: "string", enum: Object.keys(LOGS), description: "Which events are listed, and nothing else changes: all with the pages that were opened and the default, events without them, signups, or payments with refunds." }, ...narrowBy("single") }),
  description: "Who is on the site at this moment, which is whoever did something in the last five minutes: how many visitors, on which pages, where from, on what, who they are one by one, and the latest events of the last 24 hours. Names of visitors are made up. With filters only the visitors that match are counted and only what they did is listed.",
  output: {
    visitors: { type: "integer", description: "Visitors in the last five minutes." }, minutes: { type: "array", description: "Visitors in each of the last 30 minutes, the oldest first." },
    pages: counts("pages, by the one that somebody is on"), sources: counts("sites and campaigns that they came from"), channels: counts("channels"), countries: counts("countries, by their two letters"), devices: counts("kinds of device"), browsers: counts("browsers"),
    places: { type: "array", description: "Where they are, with the largest places first. Without lat and lon only the country is known." },
    people: { type: "array", description: "Up to a hundred visitors, the latest first: the id of the visit, a made-up name, the account if they are signed in, how many visits they have made by now, up to 1,000, and what is known of this one. lastEvent is the last thing they did besides opening pages, also when a server or a payment company told of it. chance is there where something is known about how likely they are to pay. Null where visits may not be looked at one by one, and with a filter for a place where few people live." },
    log: { type: "string", description: "Which events are listed. It says events where somebody who may not see money asked for payments." },
    events: { type: "array", description: "The latest 40 events of the kind asked for, from the website, from servers, from a database and from payments, with their properties. Those that the team hid are not among them. Null in the same cases." },
  },
  async run(site, args, viewer) {
    const { filters, note } = await narrowedBy(site, args, "single", viewer), now = await liveNow(site, viewer, { filters, log: args.log as LogOf | undefined }), props = viewer.accounts ? await propsOf(site, [...new Set((now.events ?? []).flatMap(event => (event.account ? [event.account.id] : [])))]) : null;
    return {
      visitors: now.visitors, minutes: now.minutes, pages: rows("path", now.lists.page), sources: rows("source", now.lists.source), channels: rows("channel", now.lists.channel), countries: rows("country", now.lists.country), devices: rows("device", now.lists.device), browsers: rows("browser", now.lists.browser),
      places: now.places.slice(0, 50).map(({ last: _, ...place }) => place), ...(now.places.length ? await placesNamed() : {}), people: now.people?.map(({ look: _, ...person }) => person) ?? null,
      events: now.events?.map(({ account, visit, who, payer: _, ...event }) => ({ ...event, visit, who, accountId: account?.id ?? null, accountProps: (account && props?.get(account.id)) ?? null })) ?? null,
      log: now.log, ...(now.since ? { eventsSince: now.since } : {}), ...note, ...(now.few ? { notListed: "Too few people live there to show visits one by one. Choose the country, or a larger place." } : {}),
    };
  },
};

export const getLiveHistory: Report = {
  name: "get_live_history", title: "The last eight hours", right: "read", input: object({ ...narrowBy("single") }),
  description: "How many visitors were on the site at once in the last eight hours, looked at every fifteen minutes, with the pages, sources and countries that had the most of them. Use it to see when many came at the same time.",
  output: { steps: { type: "array", description: `33 moments, the oldest first. Each has at, visitors, and the ${FEW} largest pages, sources and countries.` } },
  async run(site, args, viewer) {
    const { filters, note } = await narrowedBy(site, args, "single", viewer);
    return { ...note, steps: (await liveHistory(site, { filters })).map(({ at, visitors, lists }) => ({ at, visitors, pages: rows("path", lists.page.slice(0, FEW)), sources: rows("source", lists.source.slice(0, FEW)), countries: lists.country.slice(0, FEW).map(row => ({ country: row.value ? country(row.value) : "Unknown", visitors: row.visitors })) })) };
  },
};
