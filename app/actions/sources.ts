"use server";
import { after } from "next/server";
import { refresh } from "next/cache";
import { CONNECTS, openSite, whomToAsk } from "@/lib/auth/access.ts";
import { one, sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { sentNames } from "@/lib/query/known.ts";
import type { Place } from "@/lib/sync/address.ts";
import { addSource, changeSource, formerMapping, onlyOnce, removeSource } from "@/lib/sync/change.ts";
import { checkSource, exploreSource } from "@/lib/sync/check.ts";
import { placeOf, readerLogin, sourceUrl } from "@/lib/sync/connection.ts";
import { grantSql, parseMapping } from "@/lib/sync/mapping.ts";
import { listSources, syncSoon, syncSource } from "@/lib/sync/run.ts";
import { askForRead } from "@/lib/sync/status.ts";
import { roomFor } from "@/lib/workspace/caps.ts";
import { idOf, run, word } from "./run.ts";

/**
 * What a form says about where the database is. On an install of one's own that is the name of a setting of this server. A service
 * takes the address itself, and never a name, or a customer would read the databases of whoever runs it. One that is stored already
 * does not go back to the browser, so a form that leaves it empty means that one. The settings of a server name the databases of all
 * its sites, so whoever is in for some works with those that are connected here, and hears the same of any other name, set or not.
 */
type Opened = Awaited<ReturnType<typeof openSite>>;
async function given({ member, site }: Opened, where: unknown): Promise<Place | undefined> {
  if (hosted()) { const address = typeof where === "string" ? where.trim() : ""; return address ? { address } : undefined; }
  const env = word(where, 80);
  if (!member.all && !(await one("select 1 from frondsight.sources where site_id = $1 and url_env = $2", [site.id, env]))) throw new Error(`${CONNECTS}${await whomToAsk(site.workspace_id)}`);
  return { env };
}
const placeIn = async (opened: Opened, id: string | null, where: unknown): Promise<Place> => await given(opened, where) ?? (id ? placeOf(opened.site.id, id) : { address: "" });

function readMapping(text: string) {
  let data: unknown;
  try { data = JSON.parse(text); } catch (error) { throw new Error(`The mapping is not valid JSON: ${(error as Error).message}`); }
  return parseMapping(data);
}

/** The names of tables and columns, and what the suggestions have to know about this site. */
export const lookAtSource = async (siteId: string, id: string | null, where: string) => run(async () => {
  const opened = await openSite(siteId, "share"), { site } = opened, known = idOf(id);
  // Nobody fills in the whole form, only to read at the end that there is no room for one more, or that this one is connected already.
  if (!id) await roomFor("databases", site.id);
  const place = await placeIn(opened, known, where);
  await onlyOnce(site.id, place, known);
  const [found, sent, sources, connected, former] = await Promise.all([exploreSource(place, site), sentNames(site.id), listSources(site.id), sql<{ name: string }>("select 'stripe' as name from frondsight.stripe_connections where site_id = $1 union all select provider from frondsight.payment_connections where site_id = $1", [site.id]), id ? undefined : formerMapping(site.id, place)]);
  // A second database can bring the same event as the first.
  const others = sources.filter(source => source.id !== known).flatMap(source => (source.mapping.events ?? []).flatMap(stream => (typeof stream.event === "string" ? [stream.event] : [])));
  return { ...found, former, site: { signup: site.signup_event, currency: site.currency, sent: [...new Set([...sent, ...others])], stripe: connected.length > 0 || !!site.stripe_secret_enc, keys: connected.map(row => row.name) } };
});
/** `id` is the one that is changed, if there is one. `url_env` holds what the form says about the place. */
export const testSource = async (siteId: string, input: { id?: string | null; url_env: string; mapping: string }) => run(async () => {
  const opened = await openSite(siteId, "share"), { site } = opened, place = await placeIn(opened, idOf(input.id), input.url_env), mapping = readMapping(input.mapping), check = await checkSource(place, mapping, site);
  return { check, grants: grantSql(mapping, { rls: check.rls, role: check.user && !check.mighty ? check.user : undefined }), login: readerLogin(place) };
});
/** `forget` also removes the events of lines that are no longer read. */
export const saveSource = async (siteId: string, id: string | null, input: { name: string; url_env: string; mapping: string; forget?: boolean }) => run(async () => {
  const opened = await openSite(siteId, input.forget === true ? "delete" : "share"), { site } = opened, place = await given(opened, input.url_env), mapping = readMapping(input.mapping), name = word(input.name, 60) || "Database";
  if (place && "env" in place) sourceUrl(place.env);
  // Without a new address, one that is connected already stays where it is.
  const next = { name, mapping, place }, forget = input.forget === true, known = idOf(id);
  if (id) await changeSource(site.id, known!, next, forget);
  const source = known ?? await addSource(site.id, next, forget);
  // The first read can take minutes, so it runs after the answer. The page shows how far it got. A service reads in the background, and saving has asked for it.
  if (!hosted()) after(() => syncSoon(source).catch(error => console.error("[frondsight] first sync failed:", error.message)));
  refresh();
  return { id: source };
});
/** `later` says that it is read in the background. A service reads nothing for a click, or a large database would hold up the pages of everybody else. */
export const syncNow = async (siteId: string, id: string) => run(async () => {
  const { site } = await openSite(siteId, "share"), source = await one<{ id: string }>("select id from frondsight.sources where site_id = $1 and id = $2", [site.id, idOf(id)]);
  if (!source) throw new Error("This source no longer exists.");
  if (hosted()) { await askForRead(site.id, source.id); refresh(); return { events: 0, subscriptions: 0, leads: 0, skipped: false, later: true }; }
  const result = await syncSource(source.id); refresh();
  if (result.error) throw new Error(result.error);
  return { events: result.events, subscriptions: result.subscriptions, leads: result.leads, skipped: !!result.skipped, later: false };
});
export const toggleSource = async (siteId: string, id: string, enabled: boolean) => run(async () => { const { site } = await openSite(siteId, "share", { locked: "fine" }); await sql("update frondsight.sources set enabled = $3 where site_id = $1 and id = $2", [site.id, idOf(id), enabled === true]); refresh(); });
export const deleteSource = async (siteId: string, id: string, forget = false) => run(async () => { const { site } = await openSite(siteId, forget === true ? "delete" : "share", { locked: "fine" }), removed = await removeSource(site.id, idOf(id)!, forget === true); refresh(); return removed; });
