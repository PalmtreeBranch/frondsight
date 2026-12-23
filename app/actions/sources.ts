"use server";
import { after } from "next/server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { one, sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { sentNames } from "@/lib/query/known.ts";
import { addSource, changeSource, formerMapping, removeSource } from "@/lib/sync/change.ts";
import { checkSource, exploreSource } from "@/lib/sync/check.ts";
import { readerLogin, sourceUrl } from "@/lib/sync/connection.ts";
import { grantSql, parseMapping } from "@/lib/sync/mapping.ts";
import { listSources, syncSoon, syncSource } from "@/lib/sync/run.ts";
import { idOf, run, word } from "./run.ts";

/**
 * A source names a setting of this server. With many customers nobody may name one, or they would read the databases of whoever
 * runs it. Stub: the feature "databases" takes an address from the customer instead.
 */
const byName = (given: unknown) => { if (hosted()) throw new Error("Databases cannot be connected here yet."); return word(given, 80); };

function readMapping(text: string) {
  let data: unknown;
  try { data = JSON.parse(text); } catch (error) { throw new Error(`The mapping is not valid JSON: ${(error as Error).message}`); }
  return parseMapping(data);
}

/** The names of tables and columns, and what the suggestions have to know about this site. */
export const lookAtSource = async (siteId: string, id: string | null, urlEnv: string) => run(async () => {
  const { site } = await openSite(siteId, "admin"), env = byName(urlEnv), known = idOf(id);
  const [found, sent, sources, stripe, former] = await Promise.all([exploreSource(env), sentNames(site.id), listSources(site.id), one("select 1 from frondsight.stripe_connections where site_id = $1", [site.id]), id ? undefined : formerMapping(site.id, env)]);
  // A second database can bring the same event as the first.
  const others = sources.filter(source => source.id !== known).flatMap(source => (source.mapping.events ?? []).flatMap(stream => (typeof stream.event === "string" ? [stream.event] : [])));
  return { ...found, former, site: { signup: site.signup_event, currency: site.currency, sent: [...new Set([...sent, ...others])], stripe: !!stripe || !!site.stripe_secret_enc, stripeKey: !!stripe } };
});
export const testSource = async (siteId: string, input: { url_env: string; mapping: string }) => run(async () => {
  const { site } = await openSite(siteId, "admin"), env = byName(input.url_env), mapping = readMapping(input.mapping), check = await checkSource(env, mapping, site);
  return { check, grants: grantSql(mapping, { rls: check.rls, role: check.user && !check.mighty ? check.user : undefined }), login: readerLogin(env) };
});
/** `forget` also removes the events of lines that are no longer read. */
export const saveSource = async (siteId: string, id: string | null, input: { name: string; url_env: string; mapping: string; forget?: boolean }) => run(async () => {
  const { site } = await openSite(siteId, "admin"), env = byName(input.url_env), mapping = readMapping(input.mapping), name = word(input.name, 60) || "Database";
  sourceUrl(env);
  const next = { name, url_env: env, mapping }, forget = input.forget === true, known = idOf(id);
  if (id) await changeSource(site.id, known!, next, forget);
  const source = known ?? await addSource(site.id, next, forget);
  // The first read can take minutes, so it runs after the answer. The page shows how far it got.
  after(() => syncSoon(source).catch(error => console.error("[frondsight] first sync failed:", error.message)));
  refresh();
  return { id: source };
});
/** `later` says that it is read in the background. A service reads nothing for a click, or a large database would hold up the pages of everybody else. */
export const syncNow = async (siteId: string, id: string) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  const [source] = await sql<{ id: string }>(hosted() ? "update frondsight.sources set wanted_at = now() where site_id = $1 and id = $2 returning id" : "select id from frondsight.sources where site_id = $1 and id = $2", [site.id, idOf(id)]);
  if (!source) throw new Error("This source no longer exists.");
  if (hosted()) { refresh(); return { events: 0, subscriptions: 0, leads: 0, skipped: false, later: true }; }
  const result = await syncSource(source.id); refresh();
  if (result.error) throw new Error(result.error);
  return { events: result.events, subscriptions: result.subscriptions, leads: result.leads, skipped: !!result.skipped, later: false };
});
export const toggleSource = async (siteId: string, id: string, enabled: boolean) => run(async () => { const { site } = await openSite(siteId, "admin", { locked: "fine" }); await sql("update frondsight.sources set enabled = $3 where site_id = $1 and id = $2", [site.id, idOf(id), enabled === true]); refresh(); });
export const deleteSource = async (siteId: string, id: string, forget = false) => run(async () => { const { site } = await openSite(siteId, "admin", { locked: "fine" }), removed = await removeSource(site.id, idOf(id)!, forget === true); refresh(); return removed; });
