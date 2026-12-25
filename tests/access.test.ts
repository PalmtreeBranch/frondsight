import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { form, signedIn, type Browser } from "./signed-in.ts";
import { from, hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import * as ads from "../app/actions/ads.ts";
import * as alerts from "../app/actions/alerts.ts";
import * as apps from "../app/actions/apps.ts";
import * as keep from "../app/actions/keep.ts";
import * as keys from "../app/actions/keys.ts";
import { setUp, signIn, signOut } from "../app/actions/auth.ts";
import * as bots from "../app/actions/bots.ts";
import * as delivery from "../app/actions/delivery.ts";
import * as event from "../app/actions/event.ts";
import * as growth from "../app/actions/growth.ts";
import * as hooks from "../app/actions/hooks.ts";
import * as imports from "../app/actions/imports.ts";
import * as names from "../app/actions/names.ts";
import * as notes from "../app/actions/notes.ts";
import * as payments from "../app/actions/payments.ts";
import * as people from "../app/actions/people.ts";
import * as plan from "../app/actions/plan.ts";
import * as exclusions from "../app/actions/exclusions.ts";
import * as removals from "../app/actions/remove-payments.ts";
import * as search from "../app/actions/search.ts";
import * as segments from "../app/actions/segments.ts";
import * as shares from "../app/actions/shares.ts";
import * as sites from "../app/actions/site.ts";
import * as sources from "../app/actions/sources.ts";
import * as care from "../app/actions/workspace.ts";
import Login from "../app/login/page.tsx";
import New from "../app/new/page.tsx";
import SetUp from "../app/setup/page.tsx";
import { createKey } from "../lib/auth/keys.ts";
import { ADDS } from "../lib/auth/rights.ts";
import { can, onlyFor, type Right, type Role } from "../lib/auth/roles.ts";
import { closeSite, reopenSite } from "../lib/workspace/close.ts";
import type { Outside } from "../lib/core/outside.ts";
import { hashPassword } from "../lib/core/secret.ts";
import { forgetSite } from "../lib/core/sites.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { isoDate } from "../lib/query/range.ts";
import { written } from "../lib/usage/meter.ts";

/** What a page hands to a part of itself that runs in the browser arrives there as a whole, also what nobody is shown. Here it stands in the page as text. */
const { bare } = vi.hoisted(() => ({ bare: (name: string) => async (original: () => Promise<unknown>) => { const real = (await original()) as Record<string, (props: object) => unknown>, { createElement, Fragment } = await import("react"); return { ...real, [name]: (props: object) => createElement(Fragment, null, JSON.stringify(props), createElement(real[name] as never, props)) }; } }));
vi.mock("@/components/settings/notifications-form", bare("DeliveryForm"));
vi.mock("@/components/app/alert-sent", bare("SentList"));
/** The form for a new site shows here which workspaces it was given. */
vi.mock("@/components/app/new-site", () => ({ NewSite: ({ places, chosen }: Record<string, unknown>) => `[${JSON.stringify({ places, chosen })}]` }));

/** Two workspaces with the same things in them. Ann runs the first, Eve looks after its sites, Vic may read it, and Bob runs the other. */
let off = () => {}, ann: Browser, eve: Browser, vic: Browser, bob: Browser, nobody: Browser, ours: Home, theirs: Home;
/** Some of what is tried here would ask a server somewhere. Nobody answers there, so that no test calls a stranger. */
const world = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightNames?: object };
beforeEach(async () => { await reset(); world.__frondsightOutside = { instead: () => "http://127.0.0.1:9", wait: async () => {} }; world.__frondsightNames = { dns: "127.0.0.1:9" }; });
afterEach(() => { off(); off = () => {}; delete world.__frondsightOutside; delete world.__frondsightNames; });
afterAll(stop);
const refused = (error: string | RegExp) => ({ ok: false, error: typeof error === "string" ? error : expect.stringMatching(error) }), noSite = "This site no longer exists.", noWorkspace = "This workspace no longer exists.", /** With whom to ask: the owner, and nobody else. */ only = (right: Right) => refused(`${onlyFor(right)} Ask ann@example.com.`);
const JUNK = ["x", "", "x".repeat(10_000), "\0", NaN, undefined, null, {}, ["x"], 7] as string[];

type Home = Awaited<ReturnType<typeof fill>>;
async function fill(id: string, workspace: string, email: string) {
  const admin = await makeMember(email, "admin", workspace), site = await makeSite(id, { workspace_id: workspace }), site_id = id, now = new Date(), of = async (table: string, row: object) => (await insert(table, { site_id, ...row })).id as string;
  await recordBrowserHit(site, { n: "$pageview", u: "https://acme.com/", us: "newsletter", aid: "acme", uid: "jo" }, from()); await recordServerEvents(site, [{ event: "order", accountId: "acme", revenue: 50 }]);
  await of("campaigns", { id: "1200001", name: "Spring" }); await of("spend", { first_day: "2026-12-01", last_day: "2026-12-01", channel: "Email", auto_channel: "Email", utm_source: "newsletter", utm_campaign: "Spring", campaign_id: "1200001", amount: 5 }); await of("channel_rules", { field: "utm_source", op: "is", value: "newsletter", channel: "Email" });
  await of("leads", { id: "lead", source: "server", at: now, kind: "Demo", kind_key: "demo" }); await of("subscriptions", { id: "sub", source: "server", account_id: "acme", status: "active", currency: "SEK", monthly: 5, started_at: now });
  await of("signals", { kind: "host", detail: "acme.app" }); await of("stripe_connections", { key_enc: "x", key_end: "1234", heard_at: now, asked_at: now, ok_at: now }); await sql("insert into frondsight.oauth_clients (id, name, redirect_uris) values ('app', 'Claude', '{https://claude.ai/cb}') on conflict do nothing");
  await insert("site_names", { site_id, name: "stats.acme.com", created_by: admin.id });
  await sql("update frondsight.sites set hostnames = '{acme.com}', stripe_secret_enc = 'x', alert_emails = $2 where id = $1", [id, [email]]); forgetSite(id);
  return {
    id, workspace, admin, member: admin.id, app: (await insert("oauth_grants", { client_id: "app", member_id: admin.id, workspace_id: workspace, site_id, redirect_uri: "https://claude.ai/cb", turn: 1, refresh_expires_at: new Date(Date.now() + 1e9) })).id as string,
    paid: await of("payment_connections", { provider: "polar", key_enc: "x", key_end: "1234", created_by: admin.id }), hook: await of("hooks", { name: "Team", url_enc: "x", secret_enc: "x" }), key: await of("api_keys", { name: "Server", kind: "read", prefix: "fs_read_x", hash: id, created_by: admin.id }), source: await of("sources", { name: "Main", url_env: "SOURCE_MAIN_URL", mapping: "{}" }), link: await of("links", { name: "Mail", url: "https://acme.com/?utm_source=x", utm_source: "x" }), segment: await of("segments", { name: "Nordics", filters: JSON.stringify({ country: ["SE", "NO"] }) }),
    funnel: await of("funnels", { name: `Signups of ${id}`, steps: JSON.stringify([{ event: "$pageview" }, { event: "order" }]) }), rule: await of("alert_rules", { name: `Quiet at ${id}`, kind: "quiet", config: { event: { event: "order" }, days: 3 } }), sent: await of("sent", { kind: "quiet", key: "x", place: "none", rule: `Quiet at ${id}`, try_at: null, about: { type: "alert.accounts", path: `/${id}`, accounts: ["acme"], words: { subject: `Said at ${id}`, body: "x", ready: true } } }),
  };
}
async function service() {
  off = hostedOn(); ours = await fill("ours", await workspaceIn("active", { name: "Ours" }), "ann@example.com"); theirs = await fill("theirs", await workspaceIn("active", { name: "Theirs" }), "bob@example.com");
  [ann, eve, vic, bob, nobody] = await Promise.all([signedIn(ours.admin), signedIn(await makeMember("eve@example.com", "editor", ours.workspace)), signedIn(await makeMember("vic@example.com", "viewer", ours.workspace)), signedIn(theirs.admin), signedIn()]);
}
/** Pat looks after another site of the first workspace, and is in for that one alone. For the others he is a stranger. */
async function beside(): Promise<Browser> { await makeSite("beside", { workspace_id: ours.workspace, name: "Beside", hostnames: ["beside.example.com"] }); return signedIn(await makeMember("pat@example.com", "editor", ours.workspace, ["beside"])); }
/** Eve did something in every table that keeps who did it, at a site that Cleo and Pam are in for and Pat is not. */
async function busy({ id: site_id, workspace }: Home): Promise<Record<"cleo" | "pam", Browser>> {
  const by = (await sql("select id from frondsight.members where email = 'eve@example.com'"))[0].id as string, created_by = by, enc = { secret_enc: "x", created_by }, of = (table: string, row: object) => insert(table, { site_id, ...row });
  for (const kind of ["read", "write"]) await of("api_keys", { name: `Her ${kind}`, kind, prefix: "fs_her_x", hash: `her ${kind}`, created_by });
  for (const kind of ["page", "widget"]) await of("shares", { id: `her-${kind}`, kind, name: `Her ${kind}`, shows: ["web"], settings: { look: "live", figures: [], color: "blue", theme: "auto", size: 16, round: true }, created_by });
  for (const kind of ["github", "feed", "posts"]) await of("note_sources", { kind, settings: { name: "acme/shop" }, ...enc }); for (const service of ["google_search", "meta_ads"]) await of("outside", { service, kind: "person", ...enc });
  await of("hooks", { name: "Hers", url_enc: "x", ...enc }); await of("imports", { source: "csv", first_day: "2026-01-01", last_day: "2026-01-02", ready: true, created_by }); await of("payment_connections", { provider: "paddle", key_enc: "x", key_end: "1234", created_by });
  await of("notes", { at: new Date(), kind: "note", body: "Her note", made_by: "person", member_id: by }); await of("oauth_grants", { client_id: "app", member_id: by, workspace_id: workspace, redirect_uri: "https://claude.ai/cb", turn: 1, refresh_expires_at: new Date(Date.now() + 1e9) });
  await sql("update frondsight.sites set alert_emails = '{ann@example.com,eve@example.com,pat@example.com}' where id = $1", [site_id]); forgetSite(site_id);
  const only = async (email: string, role: Role) => signedIn(await makeMember(email, role, workspace, [site_id])); await beside(); const pat = (await sql("select id from frondsight.members where email = 'pat@example.com'"))[0].id as string;
  // Pat could open this site once, and added a chat. An alert is for her and for Pat, and it says why nothing arrived.
  await of("hooks", { name: "His", url_enc: "x", ...enc, created_by: pat });
  const rule_id = await of("alert_rules", { name: "For two", kind: "event", config: { event: { event: "order" }, once: false, only: [] }, to_whom: { members: [by, pat], phones: [by, pat] } }).then(row => row.id), failed = (place: string, last_error: string) => of("sent", { rule_id, kind: "event", key: "two", place, try_at: null, attempts: 1, last_error, about: { type: "alert.event", path: `/${site_id}`, words: { subject: "Order", body: "x", ready: true } } });
  await failed(`mail:${by}`, "eve@example.com stopped alerts."); await failed(`mail:${pat}`, "The mail server takes nothing for pat@example.com."); await failed(`phone:${pat}`, "Nothing took it."); await of("sent", { kind: "event", key: "none", place: "none", try_at: null, last_error: "pat@example.com stopped alerts." });
  return { cleo: await only("cleo@example.com", "viewer"), pam: await only("pam@example.com", "editor") };
}
/** Whose addresses stand in an answer, apart from where it says whom to ask and where to get help. */
const named = (answer: unknown) => [...new Set(String(answer).replace(/Ask <a [^>]*>ann@example\.com<\/a>/g, "").match(/\b\w+(?=@example\.com)/g))].filter(name => name !== "support").sort();
/** Every row that belongs to a workspace, whichever table it is in, apart from what is Pat's to change. What was counted a moment ago is one of them, and would otherwise be written while somebody compares. */
async function everything({ workspace, id }: Home) {
  const write: (now: boolean) => Promise<void> = written; await write(true);
  const tables = await sql("select distinct table_name as name from information_schema.columns where table_schema = 'frondsight' and (column_name in ('site_id', 'workspace_id') or table_name = 'workspaces')"), found: Record<string, unknown> = {};
  for (const { name } of tables) found[name] = await sql(`select r from (select to_jsonb(t) as r from frondsight.${name} t) x where (r ->> 'site_id' = $1 or $2 in (r ->> 'workspace_id', r ->> 'id')) and r ->> 'id' is distinct from 'beside' order by r::text`, [id, workspace]);
  return found;
}
/** Changes how a workspace stands, and forgets what is remembered about it. */
const stand = async ({ workspace }: Home, change: string) => { await sql(`update frondsight.workspaces set ${change} where id = $1`, [workspace]); forgetStanding(workspace); };
/** The plan is over, long after the trial. */
const lock = async (home: Home) => { await sql("delete from frondsight.billing where workspace_id = $1", [home.workspace]); await stand(home, "ended_at = now()"); };

const quiet = { name: "Taken", kind: "quiet", config: { event: { event: "order" }, days: 9 } }, input = { name: "Taken", url_env: "SOURCE_MAIN_URL", mapping: "{}" }, row = { from: "2026-12-01", to: "", channel: "Email", source: "newsletter", campaign: "Spring", amount: "7" }, paste = "Day,Campaign,Amount\n2026-12-01,Spring,7", defaults = { channel: "Email", source: "newsletter" } as never;
/** Everything that can be done about the plan of a workspace. */
const PLAN = Object.fromEntries(Object.entries(plan).map(([name, act]) => [name, (workspace: string) => (act as (...given: unknown[]) => unknown)(workspace, "growth", "month", {})]));
const GONE = "00000000-0000-4000-8000-000000000000";
const past = { days: [["2026-01-01", "2026-01-02"]] as [string, string][], mark: "1.2.abc" };
const PAID = { from: "2026-01-01", to: "2026-01-02", source: "", account: "" };
const VISITS = { from: "2026-01-01", to: "2026-01-02", service: "", country: "", page: "", host: "", short: false };
/** Every action about a site, with the ids of things that may belong to another one. */
const ACTIONS: Record<string, (site: string, of: Home) => unknown> = {
  countedAnew: site => sites.countedAnew(site), countIn: site => sites.countIn(site, "EUR"), keepCurrency: site => sites.keepCurrency(site),
  rateAccounts: site => sites.rateAccounts(site, true), showVisits: site => sites.showVisits(site, false), saveSite: site => sites.saveSite(site, form({ name: "Taken", currency: "EUR", retention_months: "12" })), whatGoes: site => keep.whatGoes(site, 6), saveKeep: site => keep.saveKeep(site, { months: 6, totals: false, typed: "Taken" }), deleteTotals: site => keep.deleteTotals(site, "Taken"), leaveOutShort: site => sites.leaveOutShort(site, 9), acceptHost: site => sites.acceptHost(site, "acme.app"), joinHosts: site => sites.joinHosts(site, "acme.app"), hideSetup: site => sites.hideSetup(site, true),
  saveFunnel: (site, of) => sites.saveFunnel(site, of.funnel, { name: "Taken", entity: "account", ordering: "strict", window_hours: 24, steps: [{ event: "a" }, { event: "b" }] }), switchFunnel: (site, of) => sites.switchFunnel(site, of.funnel, false), orderFunnels: (site, of) => sites.orderFunnels(site, [of.funnel]), deleteFunnel: (site, of) => sites.deleteFunnel(site, of.funnel),
  setExcluded: site => sites.setExcluded(site, "acme", true), saveRule: (site, of) => alerts.saveRule(site, quiet, of.rule), toggleRule: (site, of) => alerts.toggleRule(site, of.rule, false), deleteRule: (site, of) => alerts.deleteRule(site, of.rule), testRule: site => alerts.testRule(site, quiet), sendAgain: (site, of) => alerts.sendAgain(site, Number(of.sent)),
  lookAtSource: (site, of) => sources.lookAtSource(site, of.source, "SOURCE_MAIN_URL"), testSource: site => sources.testSource(site, input), saveSource: (site, of) => sources.saveSource(site, of.source, input), syncNow: (site, of) => sources.syncNow(site, of.source), toggleSource: (site, of) => sources.toggleSource(site, of.source, false), deleteSource: (site, of) => sources.deleteSource(site, of.source, true),
  linkStripe: site => payments.linkStripe(site, form({ key: "rk_live_short" })), askStripe: site => payments.askStripe(site), saveStripe: site => payments.saveStripe(site, form({ secret: "whsec_taken" })), unlinkStripe: site => payments.unlinkStripe(site),
  saveDelivery: site => delivery.saveDelivery(site, form({ emails: "bob@example.com" })), sendTest: site => delivery.sendTest(site),
  saveLink: site => growth.saveLink(site, { name: "Taken", url: "https://acme.com/", tags: { utm_source: "taken" } as never }), deleteLink: (site, of) => growth.deleteLink(site, of.link), previewSpend: site => growth.previewSpend(site, paste, defaults), importSpend: site => growth.importSpend(site, paste, defaults), addSpend: site => growth.addSpend(site, row, true), removeSpend: site => growth.removeSpend(site, { channel: "Email", source: "newsletter", campaign: "Spring" }),
  nameCampaign: site => growth.nameCampaign(site, "1200001", "Taken"), saveChannelRules: site => growth.saveChannelRules(site, []), leadAccounts: site => growth.leadAccounts(site), tieLead: site => growth.tieLead(site, "lead", "acme"), removeLead: site => growth.removeLead(site, "lead"),
  addAddress: site => hooks.addAddress(site, form({ name: "Taken", address: "https://hooks.example.com/in" })), saveAddress: (site, of) => hooks.saveAddress(site, of.hook, form({ name: "Taken" })), switchAddress: (site, of) => hooks.switchAddress(site, of.hook, false), testAddress: (site, of) => hooks.testAddress(site, of.hook), newSecretFor: (site, of) => hooks.newSecretFor(site, of.hook), removeAddress: (site, of) => hooks.removeAddress(site, of.hook),
  linkProvider: site => payments.linkProvider(site, "polar", form({ key: "x" })), askProvider: site => payments.askProvider(site, "polar"), unlinkProvider: site => payments.unlinkProvider(site, "polar"), readEverythingAgain: site => payments.readEverythingAgain(site, "polar"), saveProducts: site => payments.saveProducts(site, "polar", { shown: ["taken"], ticked: [], nameless: true }), countOnlyTheirs: site => payments.countOnlyTheirs(site, true), countBothAgain: site => payments.countBothAgain(site), keepBoth: site => payments.keepBoth(site), saveProviderSecret: site => payments.saveProviderSecret(site, "polar", form({ secret: "long-enough" })),
  beginUpload: site => imports.beginUpload(site, "csv", past), finishUpload: site => imports.finishUpload(site, 1, 1), lookAtTool: site => imports.lookAtTool(site, "datafast", "x", ""), readTool: site => imports.readTool(site, "datafast", "x", "", past), goOnImport: site => imports.goOnImport(site, 1), countImport: site => imports.countImport(site, 1), undoImport: site => imports.undoImport(site, 1),
  saveNote: site => notes.saveNote(site, null, { text: "Taken", link: "", day: "2026-12-01", time: "" }), showNote: site => notes.showNote(site, 1, false), removeNote: site => notes.removeNote(site, 1),
  addNoteSource: site => notes.addNoteSource(site, "github", {}), changeNoteSource: site => notes.changeNoteSource(site, GONE, { enabled: false }), showConnection: site => notes.showConnection(site, GONE), removeNoteSource: site => notes.removeNoteSource(site, GONE, true),
  lookAtFeed: site => notes.lookAtFeed(site, "https://example.com/feed"), lookForWords: site => notes.lookForWords(site, "bluesky", "Taken", ""), switchNewSites: site => notes.switchNewSites(site, false),
  makeBotKey: site => bots.makeBotKey(site), saveBots: site => bots.saveBots(site, { off: ["gptbot"], hidden: true }),
  askDownload: site => care.askDownload(site, "events"), erasePerson: site => care.erasePerson(site, "user", "jo"), removeSite: site => care.removeSite(site, "Test"),
  makeCostKey: site => ads.makeCostKey(site, "google"), keepClicks: site => ads.keepClicks(site, false), makeConversions: site => ads.makeConversions(site, { platform: "google", from: "", to: "", signup: "Signup", purchase: "", consent: false }), connectMetaAds: site => ads.connectMetaAds(site, "x", "never"), chooseMetaAds: site => ads.chooseMetaAds(site, ["1"], false), readMetaAds: site => ads.readMetaAds(site, ""), endMetaAds: site => ads.endMetaAds(site, true), forgetCosts: site => ads.forgetCosts(site, "google"),
  joinCosts: site => ads.joinCosts(site, { kind: "source", says: "a", source: null }, "b"), keepCosts: site => ads.keepCosts(site, { kind: "source", says: "a", source: null }), partCosts: site => ads.partCosts(site, "source a"),
  addOwnName: site => names.addOwnName(site, "taken.acme.com"), checkOwnName: site => names.checkOwnName(site, "stats.acme.com"), removeOwnName: site => names.removeOwnName(site, "stats.acme.com"), testPath: site => names.testPath(site, "nginx", ""),
  makeWidget: site => shares.makeWidget(site, { name: "x", look: "live", figures: [], color: "blue", theme: "auto", size: 16, round: true }), shareSite: site => shares.shareSite(site, { name: "Board", shows: ["web"], password: "", ends: "never" }), changeSharing: site => shares.changeSharing(site, "x", { name: "x", shows: ["web"], password: "", newPassword: false, ends: "same" }), endSharing: site => shares.endSharing(site, "a"),
  switchShield: site => exclusions.switchShield(site, "on"), countVisits: site => exclusions.countVisits(site, VISITS), removeVisits: site => exclusions.removeVisits(site, VISITS, "Test"), stopRemoving: site => exclusions.stopRemoving(site),
  countEvents: site => exclusions.countEvents(site, { name: "signup", ...VISITS }), deleteEvents: site => exclusions.deleteEvents(site, { name: "signup", ...VISITS }, "signup"),
  countPayments: site => removals.countPayments(site, PAID), removePayments: site => removals.removePayments(site, PAID, "Test"), takeOutPayment: site => removals.takeOutPayment(site, "1"), countPaymentAgain: site => removals.countPaymentAgain(site, "1"), countAllPaymentsAgain: site => removals.countAllPaymentsAgain(site),
  saveExclusions: site => exclusions.saveExclusions(site, { paths: "/x", addresses: "", countries: "", hosts: "" }), connectSearchWithKey: site => search.connectSearchWithKey(site, "{}"), searchChoices: site => search.searchChoices(site), chooseSearch: site => search.chooseSearch(site, "sc-domain:example.com"), checkSearchNow: site => search.checkSearchNow(site), takeInSearch: site => search.takeInSearch(site, ["example.com"]), letSearchOut: site => search.letSearchOut(site, true), endSearchConsole: site => search.endSearchConsole(site),
  renameEvent: site => event.renameEvent(site, "signup", { title: "Taken", note: "", color: null }), hideEvent: site => event.hideEvent(site, "signup", true), aimAtEvent: site => event.aimAtEvent(site, "signup"),
  saveSegment: (site, of) => segments.saveSegment(site, { name: "Taken", filters: { device: "Mobile" }, on: of.segment }), editSegment: (site, of) => segments.editSegment(site, of.segment, { name: "Taken" }), shiftSegment: (site, of) => segments.shiftSegment(site, of.segment, 1), removeSegment: (site, of) => segments.removeSegment(site, of.segment),
  eraseAccount: site => sites.eraseAccount(site, "acme"), deleteSite: site => sites.deleteSite(site, "Test"),
};
/** What each of them needs. Whoever adds an action decides it here once more. */
const NEEDS: Record<Right, string[]> = {
  read: [], visits: [], money: [], notes: ["saveNote", "showNote", "removeNote"], send: [], bots: ["makeBotKey"], spend: ["previewSpend", "importSpend", "addSpend", "removeSpend", "makeCostKey"],
  manage: ["countedAnew", "countIn", "keepCurrency", "countPayments", "rateAccounts", "showVisits", "saveSite", "leaveOutShort", "acceptHost", "joinHosts", "hideSetup", "saveFunnel", "deleteFunnel", "switchFunnel", "orderFunnels", "setExcluded", "saveRule", "toggleRule", "deleteRule", "testRule", "sendAgain", "saveLink", "deleteLink", "nameCampaign", "saveChannelRules", "leadAccounts", "tieLead", "switchNewSites", "saveBots", "forgetCosts", "joinCosts", "keepCosts", "partCosts", "saveExclusions", "saveSegment", "editSegment", "shiftSegment", "removeSegment", "renameEvent", "hideEvent", "aimAtEvent", "switchShield", "countVisits", "countEvents"],
  share: ["addOwnName", "checkOwnName", "removeOwnName", "testPath", "lookAtSource", "testSource", "saveSource", "syncNow", "toggleSource", "linkStripe", "askStripe", "saveStripe", "unlinkStripe", "saveDelivery", "sendTest", "addAddress", "saveAddress", "switchAddress", "testAddress", "newSecretFor", "removeAddress", "linkProvider", "askProvider", "unlinkProvider", "readEverythingAgain", "saveProducts", "saveProviderSecret", "countOnlyTheirs", "countBothAgain", "keepBoth",
    "beginUpload", "finishUpload", "lookAtTool", "readTool", "goOnImport", "countImport", "undoImport", "addNoteSource", "changeNoteSource", "showConnection", "removeNoteSource", "lookAtFeed", "lookForWords", "connectMetaAds", "chooseMetaAds", "readMetaAds", "endMetaAds", "makeWidget", "shareSite", "changeSharing", "endSharing", "connectSearchWithKey", "searchChoices", "chooseSearch", "checkSearchNow", "takeInSearch", "letSearchOut", "endSearchConsole"],
  export: ["askDownload", "keepClicks", "makeConversions"], erase: ["removeLead", "eraseAccount", "erasePerson"], remove: ["deleteSource", "removeVisits", "deleteEvents", "stopRemoving", "removePayments", "takeOutPayment", "countPaymentAgain", "countAllPaymentsAgain", "deleteTotals"], delete: ["removeSite", "deleteSite"], people: [], keys: [], plan: ["whatGoes", "saveKeep"],
};
const neededFor = (name: string) => (Object.keys(NEEDS) as Right[]).find(right => NEEDS[right].includes(name))!;

describe("an action about a site", () => {
  beforeEach(service);
  /** Whoever changes the rules of channels gets the history sorted later, and no test waits for that. */
  const call = (who: Browser, name: string, site: string, of: Home) => { who.finishes = false; who.later = []; return who.run(() => ACTIONS[name](site, of)); };

  it("is known to this test, whichever file it is in", () => {
    const all = [sites, sources, payments, delivery, growth, care, hooks, bots, imports, notes, ads, shares, search, exclusions, removals, alerts, names, segments, event, keep].flatMap(Object.keys); expect(Object.keys(ACTIONS).sort()).toEqual(all.filter(name => !["createSite", "deleteWorkspace", "saveDetails", "readAgreement"].includes(name)).sort());
  });
  it("does nothing for a stranger, for whoever is in for another site, for a viewer, or for somebody who is not signed in", async () => {
    const pat = await beside(), before = await everything(ours); expect(Object.values(NEEDS).flat().sort()).toEqual(Object.keys(ACTIONS).sort());
    for (const name of Object.keys(ACTIONS)) {
      expect(await call(pat, name, "ours", ours), name).toEqual(refused(noSite));
      expect(await call(bob, name, "ours", ours), name).toEqual(refused(noSite)); expect(await call(bob, name, "none", ours), name).toEqual(refused(noSite));
      expect(await call(nobody, name, "ours", ours), name).toBe("/login"); expect(await call(vic, name, "ours", ours), name).toEqual(only(neededFor(name)));
    }
    expect(await everything(ours)).toEqual(before);
  });
  it("goes as far as the role of an editor, who deletes nothing for good, takes no rows along and ends no key", async () => {
    const before = await everything(ours), may = Object.keys(ACTIONS).filter(name => can("editor", neededFor(name)));
    for (const name of Object.keys(ACTIONS).filter(name => !may.includes(name))) expect(await call(eve, name, "ours", ours), name).toEqual(only(neededFor(name)));
    expect(await everything(ours)).toEqual(before); expect(may.length).toBeGreaterThan(70);
    // What each of them says comes from behind the door: it worked, or there is no such thing over there. A form that sends back how long data is kept changes nothing about it.
    await sql("update frondsight.sites set retention_months = 12"); forgetSite("ours");
    for (const name of may) { const said = await call(eve, name, "ours", ours); expect(said.error ?? "", name).not.toMatch(/^Only an |no longer exists\.$/); }
  });
  it("needs more where numbers would go for good", async () => {
    const own = await insert("sources", { site_id: "ours", name: "Shop", url_env: "SOURCE_SHOP_URL", mapping: "{}" }), history = async (ready: boolean) => Number((await insert("imports", { site_id: "ours", source: "csv", first_day: "2026-01-01", last_day: "2026-01-02", ready, days: null })).id), left = async (table: string) => (await sql(`select count(*)::int as n from frondsight.${table} where site_id = 'ours'`))[0].n;
    // A database can be let go. Whatever it brought stays, until somebody who may delete says otherwise.
    expect(await eve.run(() => sources.deleteSource("ours", own.id, true))).toEqual(only("delete")); expect(await eve.run(() => sources.saveSource("ours", own.id, { ...input, forget: true }))).toEqual(only("delete")); expect(await left("sources")).toBe(2);
    expect(await eve.run(() => sources.deleteSource("ours", own.id))).toMatchObject({ ok: true }); expect(await left("sources")).toBe(1);
    // So it is with numbers of another tool: what does not count yet may go, and what stands in the reports is for an admin.
    const [counts, waits] = [await history(true), await history(false)]; expect(await eve.run(() => imports.undoImport("ours", counts))).toEqual(only("delete")); expect(await eve.run(() => imports.undoImport("ours", waits))).toEqual({ ok: true }); expect(await left("imports")).toBe(1);
    expect(await ann.run(() => imports.undoImport("ours", counts))).toEqual({ ok: true }); expect(await left("imports")).toBe(0);
    // And with payments of an account that somebody has left. Nobody is asked anything over there before that.
    for (const link of [(fields: Record<string, string>) => payments.linkStripe("ours", form(fields)), (fields: Record<string, string>) => payments.linkProvider("ours", "polar", form(fields))]) {
      expect(await eve.run(() => link({ key: "short", old: "drop" }))).toEqual(only("delete")); for (const [who, old] of [[eve, "keep"], [eve, "x"], [ann, "drop"]] as const) expect((await who.run(() => link({ key: "short", old }))).error).toMatch(/key|token/i);
    }
  });
  it("leaves how long data is kept to whoever looks after the plan", async () => {
    const saved = async () => (await sql("select name, retention_months, privacy_guard from frondsight.sites where id = 'ours'"))[0], fields = { name: "Shop", currency: "SEK", timezone: "Europe/Stockholm", hostnames: "acme.com" }; await sql("update frondsight.sites set retention_months = 12 where id = 'ours'"); forgetSite("ours");
    // Their form does not have the field, and nothing changes behind their back. One that was made up is refused.
    expect(await eve.run(() => sites.saveSite("ours", form(fields)))).toEqual({ ok: true }); expect(await saved()).toEqual({ name: "Shop", retention_months: 12, privacy_guard: true });
    for (const months of [6, 24, 0]) expect(await eve.run(() => keep.saveKeep("ours", { months, totals: true }))).toEqual(only("plan"));
    // A page from before the update still has the field, and must not say that it was saved.
    expect(await ann.run(() => sites.saveSite("ours", form({ ...fields, name: "Other", retention_months: "6" })))).toMatchObject({ ok: false, error: expect.stringMatching(/Load this page again/) }); expect(await saved()).toEqual({ name: "Shop", retention_months: 12, privacy_guard: true });
    expect(await ann.run(() => keep.saveKeep("ours", { months: 6, totals: true }))).toEqual({ ok: true }); expect((await saved()).retention_months).toBe(6);
  });
  it("finds nothing of another site by its id", async () => {
    const pat = await beside(), before = await everything(ours);
    for (const name of Object.keys(ACTIONS)) { await call(bob, name, "theirs", ours); expect(await everything(ours), name).toEqual(before); }
    // Not from a site of the same workspace either. There an editor gets as far as their role goes, and only what the workspace uses in all grows with it.
    await sql("update frondsight.sites set retention_months = 12 where id = 'beside'"); forgetSite("beside");
    for (const name of Object.keys(ACTIONS)) { const said = await call(pat, name, "beside", ours); expect({ ...(await everything(ours)), usage: before.usage }, name).toEqual(before); if (!can("editor", neededFor(name))) expect(said, name).toEqual(only(neededFor(name))); else expect(said.error ?? "", name).not.toMatch(/^Only |This site no longer/); }
  });
  it("says for an id of somebody else's what it says for one that never was", async () => {
    const never = { ...ours, funnel: ours.workspace, rule: ours.workspace, sent: "123456789", key: ours.workspace, source: ours.workspace, link: ours.workspace, segment: ours.workspace };
    for (const name of ["saveFunnel", "deleteFunnel", "switchFunnel", "orderFunnels", "saveRule", "toggleRule", "deleteRule", "sendAgain", "syncNow", "toggleSource", "deleteSource", "deleteLink", "editSegment", "shiftSegment", "removeSegment"]) expect(await call(bob, name, "theirs", ours), name).toEqual(await call(bob, name, "theirs", never));
  });
  it("is not upset by nonsense where an id belongs", async () => {
    const before = await everything(ours);
    for (const junk of JUNK) for (const name of ["saveFunnel", "deleteFunnel", "switchFunnel", "orderFunnels", "saveRule", "toggleRule", "deleteRule", "syncNow", "toggleSource", "deleteSource", "deleteLink", "editSegment", "shiftSegment", "removeSegment"]) {
      // Without an id these two make a new one.
      if (!junk && ["saveFunnel", "saveRule"].includes(name)) continue;
      const said = await call(ann, name, "ours", { ...ours, funnel: junk, rule: junk, key: junk, source: junk, link: junk, segment: junk }); if (typeof said === "object") expect(said.error ?? "", `${name} ${junk}`).toMatch(/^$|no longer exists\.$|^This segment was deleted\.$/);
    }
    expect(await everything(ours)).toEqual(before);
  });
  it("still works while the workspace is locked where it takes something away, and nowhere else", async () => {
    await lock(ours); const open = ["toggleSource", "deleteSource", "unlinkStripe", "unlinkProvider", "eraseAccount", "deleteSite", "askDownload", "erasePerson", "removeSite", "endMetaAds", "endSharing", "endSearchConsole", "checkOwnName", "removeOwnName"];
    for (const name of Object.keys(ACTIONS)) {
      const said = await call(ann, name, "ours", ours);
      if (open.includes(name)) expect(said.ok ?? true, name).toBe(true); else expect(said, name).toEqual(refused(/^The trial of this workspace has ended\./));
      // Who may not do it at all reads that first.
      expect(await call(vic, name, "ours", ours), name).toEqual(["removeSite", "deleteSite"].includes(name) ? refused(noSite) : only(neededFor(name)));
      if (name === "removeSite") await reopenSite("ours");
    }
  });
  it("lets the secret of a webhook go while locked, and takes no new one", async () => {
    await stand(ours, "suspended_at = now()"); const secret = async () => (await sql("select stripe_secret_enc from frondsight.sites where id = 'ours'"))[0].stripe_secret_enc;
    expect(await ann.run(() => payments.saveStripe("ours", form({ secret: "whsec_new" })))).toEqual(refused(/^This workspace is suspended\./)); expect(await secret()).toBe("x");
    expect(await ann.run(() => payments.saveStripe("ours", form({})))).toEqual({ ok: true }); expect(await secret()).toBeNull();
  });
});

/** What somebody reads on a page, without its tags. */
const text = (page: unknown) => String(page).replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "");

describe("an action about a workspace", () => {
  beforeEach(service);
  const ACTS: Record<string, (workspace: string, member: string) => unknown> = { removeMember: (workspace, member) => people.removeMember(workspace, member, []), changeMember: (workspace, member) => people.changeMember(workspace, member, { role: "admin", sites: null }, []), renameWorkspace: workspace => people.renameWorkspace(workspace, "Better"), createSite: workspace => sites.createSite(null, form({ name: "Shop", currency: "EUR", workspace })),
    giveOwnership: (workspace, member) => people.giveOwnership(workspace, member, "x"), invite: workspace => people.invite(workspace, { email: "new@example.com", role: "admin", sites: null }), resendInvitation: people.resendInvitation, withdrawInvitation: people.withdrawInvitation,
    deleteWorkspace: workspace => care.deleteWorkspace(workspace, "Ours", "x"), saveDetails: workspace => care.saveDetails(workspace, { company: "Taken", country: "Sweden", address: "", number: "" }), readAgreement: workspace => care.readAgreement(workspace, workspace), ...PLAN };

  it("does nothing for a stranger, a viewer, whoever is in for some sites, or somebody who is not signed in", async () => {
    const pat = await beside(), before = await everything(ours), { id } = await makeMember("vic@example.com", "viewer", null);
    for (const [name, act] of Object.entries(ACTS)) {
      for (const workspace of [ours.workspace, id, ...JUNK.filter(Boolean)]) expect(await bob.run(() => act(workspace, id)), name).toEqual(refused(noWorkspace));
      const right: Right = ["removeMember", "changeMember", "giveOwnership", "invite", "resendInvitation", "withdrawInvitation"].includes(name) ? "people" : name === "createSite" ? "manage" : "plan";
      expect(await vic.run(() => act(ours.workspace, id)), name).toEqual(only(right)); expect(await nobody.run(() => act(ours.workspace, id)), name).toBe("/login");
      // An editor adds sites, and has no say about people and the plan.
      if (right !== "manage") expect(await eve.run(() => act(ours.workspace, id)), name).toEqual(only(right));
      // Whoever would not see the new site does not add one.
      expect(await pat.run(() => act(ours.workspace, id)), name).toEqual(right === "manage" ? refused(`${ADDS} Ask ann@example.com.`) : only(right));
    }
    // Somebody from another workspace is nobody here, and reads like an id that never was.
    for (const member of [id, ours.member, ...JUNK]) {
      expect(await bob.run(() => ACTS.removeMember(theirs.workspace, member))).toEqual({ ok: true, withdrawn: [], ended: [] });
      expect(await bob.run(() => ACTS.changeMember(theirs.workspace, member))).toEqual(refused("This person no longer has access."));
    }
    expect(await everything(ours)).toEqual(before);
  });
  it("is not there at all for what only an install of one's own has", async () => {
    for (const who of [ann, bob, nobody]) for (const act of [() => people.addMember({ email: "new@example.com", role: "viewer", sites: null }), () => people.resetPassword(ours.member)]) expect(await who.run(act)).toEqual(refused("This install does not offer that."));
    expect((await sql("select count(*) as n from frondsight.members"))[0].n).toBe(4);
  });
  it("touches no key and no app of somebody else, whatever is sent", async () => {
    const { id } = await makeMember("vic@example.com", "viewer", null), before = await everything(ours), wanted = { name: "Taken", rights: ["read"], sites: null } as never;
    const ACTS: Record<keyof typeof keys, (workspace: string, key: string) => unknown> = { makeKey: workspace => keys.makeKey(workspace, wanted), changeKey: (workspace, key) => keys.changeKey(workspace, key, wanted), renewKey: (workspace, key) => keys.renewKey(workspace, key, "now"), revokeKey: keys.revokeKey, takeOverKey: keys.takeOverKey };
    expect(Object.keys(ACTS).sort()).toEqual(Object.keys(keys).sort()); expect(Object.keys(apps).sort()).toEqual(["allowApp", "changeApp", "disconnectApp"]);
    for (const [name, act] of Object.entries(ACTS)) {
      for (const workspace of [ours.workspace, id, ...JUNK.filter(Boolean)]) expect(await bob.run(() => act(workspace, ours.key)), name).toEqual(refused(noWorkspace)); expect(await nobody.run(() => act(ours.workspace, ours.key)), name).toBe("/login");
      if (name === "makeKey") continue;
      // The key of somebody else reads like one that never was: for whoever is in another workspace, for a viewer and for an editor here.
      for (const key of [ours.key, GONE, ...JUNK]) { expect(await bob.run(() => act(theirs.workspace, key)), name).toEqual(refused("This key no longer exists.")); if (name !== "takeOverKey") for (const who of [vic, eve]) expect(await who.run(() => act(ours.workspace, key)), name).toEqual(refused("This key no longer exists.")); }
    }
    for (const who of [ann, eve, bob]) for (const app of [theirs.app, GONE, ...JUNK]) if (who !== bob) expect(await who.run(() => apps.changeApp(app, { sites: null, rights: ["read"] }))).toEqual(refused("This app is no longer connected."));
    expect(await everything(ours)).toEqual(before);
    // Ending one is possible at any time, and nothing else is while the workspace is locked.
    await lock(ours); for (const name of ["makeKey", "changeKey", "renewKey", "takeOverKey"] as const) expect(await ann.run(() => ACTS[name](ours.workspace, ours.key)), name).toEqual(refused(/^The trial of this workspace has ended\./)); expect(await ann.run(() => keys.revokeKey(ours.workspace, ours.key))).toEqual({ ok: true });
  });
  it("ends the connection of an app for whoever made it, and for an admin of its workspace", async () => {
    const left = async () => (await sql("select id from frondsight.oauth_grants order by id")).map(({ id }) => id), { id } = await makeMember("vic@example.com", "viewer", null), end = (who: Browser, grant: string) => who.run(() => apps.disconnectApp(grant)), all = [ours.app, theirs.app].sort();
    for (const who of [bob, vic, eve]) expect(await end(who, ours.app)).toEqual({ ok: true }); for (const junk of JUNK) await end(ann, junk); expect(await end(nobody, ours.app)).toBe("/login"); expect(await left()).toEqual(all);
    const own = await insert("oauth_grants", { client_id: "app", member_id: id, workspace_id: ours.workspace, site_id: null, turn: 1 }), other = await insert("oauth_grants", { client_id: "app", member_id: id, workspace_id: ours.workspace, site_id: null, turn: 1 });
    await end(vic, own.id); await end(ann, other.id); expect(await left()).toEqual(all); await stand(ours, "suspended_at = now()"); await end(ann, ours.app.toUpperCase()); expect(await left()).toEqual([theirs.app]);
  });
});

describe("a page", () => {
  const folder = fileURLToPath(new URL("../app/[site]/", import.meta.url)), files = readdirSync(folder, { recursive: true }).map(String).filter(name => /(^|\/)(page|layout)\.tsx$/.test(name));
  const pages = Object.fromEntries(files.map(name => [name, { load: () => import(/* @vite-ignore */ `${folder}${name}`), params: (of: Home) => ({ id: name.startsWith("funnels") ? of.funnel : name.startsWith("alerts") ? of.rule : "acme", name: "order" }) }]));
  const idOf = async (name: string, of: Home) => (name.startsWith("visits") ? { id: (await sql("select s.id from frondsight.sessions s join frondsight.sites t on t.id = s.site_id where t.workspace_id = $1 limit 1", [of.workspace]))[0].id } : {});
  const see = async (who: Browser, name: string, site: string, of: Home) => who.show((await pages[name].load()).default, { site, ...pages[name].params(of), ...await idOf(name, of) }), free = ["layout.tsx", "settings/page.tsx"];
  beforeEach(service);

  it("is not there for a stranger or for whoever is in for another site, asks who is not signed in, and shows itself to a viewer", async () => {
    const pat = await beside(); expect(files.length).toBeGreaterThan(15);
    for (const name of files) {
      expect(await see(pat, name, "ours", ours), name).toBe(404);
      expect(await see(bob, name, "ours", ours), name).toBe(404); expect(await see(bob, name, "none", ours), name).toBe(404); expect(await see(nobody, name, "ours", ours), name).toBe("/login");
      const shown = String(await see(vic, name, "ours", ours)); expect(shown, name).toMatch(/^(<!--.*?-->)*</); expect(shown, name).not.toMatch(/theirs|bob@example\.com/i);
      // A page that is not for their role says so, and leads on. Every other one is there.
      const says = text(shown).includes(`${onlyFor("manage")} Ask ann@example.com.`); expect(says, name).toBe(["funnels/new/page.tsx", "funnels/[id]/edit/page.tsx", "alerts/new/page.tsx", "alerts/[id]/edit/page.tsx", "import/page.tsx"].includes(name)); if (says) expect(shown, name).toMatch(name.startsWith("import") ? /href="\/ours\/settings[?"]/ : name.startsWith("funnels") ? /href="\/ours\/funnels"/ : /href="\/ours"/);
      for (const who of [ann, eve]) { const whole = String(await see(who, name, "ours", ours)); expect(whole, name).toMatch(/^(<!--.*?-->)*</); expect(text(whole), name).not.toContain(onlyFor("manage")); }
    }
  });
  it("shows nothing of another site by its id, and does not name it in the tab", async () => {
    for (const name of files.filter(name => /^(funnels|alerts)\/\[id\]/.test(name))) {
      expect(await see(bob, name, "theirs", ours), name).toBe(404); const { generateMetadata } = await pages[name].load(); if (!generateMetadata) continue;
      const title = (who: Browser, site: string) => who.run(async () => (await generateMetadata({ params: Promise.resolve({ site, ...pages[name].params(ours) }) })).title);
      expect(await title(vic, "ours")).toMatch(/ ours$/); for (const [who, site] of [[bob, "ours"], [bob, "theirs"], [nobody, "ours"]] as const) expect(await title(who, site)).toMatch(/^(Funnel|Alert)$/);
    }
  });
  it("shows whoever is in for one site that site, and no trace of the others or of the people there", async () => {
    const pat = await beside(); let there = 0;
    for (const name of files) {
      const shown = await see(pat, name, "beside", ours); if (shown === 404) { expect(name).toMatch(/\[(id|name)\]/); continue; } there++;
      // The owner is whom to ask, and the only one of the others who is ever named.
      expect(shown, name).toMatch(/^(<!--.*?-->)*</); expect(shown.replace(/Ask <a [^>]*>ann@example\.com<\/a>/g, "").match(/.{60}(\/ours|ann@|eve@|vic@|\/workspace\/|Add a site).{60}/)?.[0] ?? "", name).toBe(""); expect(text(shown), name).not.toMatch(/of the trial|Choose a plan/);
    }
    expect(there).toBeGreaterThan(15);
  });
  it("does not tell whoever is in for some sites who else did something there", async () => {
    const who = await busy(ours), tabs = ["site", "install", "database", "payments", "exclusions", "bots", "sharing", "api", "notifications"], { default: Page } = await pages["settings/page.tsx"].load();
    // To show that all of it is there: whoever is in for every site reads who wrote the note.
    expect(named(await see(vic, "notes/page.tsx", "ours", ours))).toEqual(["eve"]); expect(named(await ann.show(Page, { site: "ours" }, { tab: "api" }))).toContain("eve");
    for (const me of ["cleo", "pam"] as const) {
      // An editor chooses who gets the messages of a site and of an alert, among those who may open it.
      for (const name of files) { const shown = await see(who[me], name, "ours", ours), others = named(shown).filter(name => name !== me); expect(shown, name).toMatch(/^(<!--.*?-->)*</); if (me === "pam" && name.startsWith("alerts/")) expect(["ann", "cleo", "eve", "vic"], name).toEqual(expect.arrayContaining(others)); else expect(others, `${me} at ${name}`).toEqual([]); }
      for (const tab of tabs) expect(named(await who[me].show(Page, { site: "ours" }, { tab })), `${me} at ${tab}`).toEqual(me === "pam" && tab === "notifications" ? ["ann", "cleo", "eve", "pam", "vic"] : []);
    }
    // What was sent names nobody who may not open the site any more.
    const sent = async (me: Browser) => me.show((await pages["alerts/page.tsx"].load()).default, { site: "ours" }, { tab: "sent" }); expect(named(await sent(who.cleo))).toEqual([]);
    for (const me of [who.pam, eve]) expect(named(await sent(me))).toEqual(["eve"]);
  });
  it("leads to the plan while the workspace is locked, apart from the settings", async () => {
    await lock(ours);
    for (const name of files) for (const who of [ann, vic]) expect(await see(who, name, "ours", ours), name).toEqual(free.includes(name) ? expect.stringMatching(/^(<!--.*?-->)*</) : `/workspace/${ours.workspace}`);
    expect(await see(bob, "page.tsx", "ours", ours)).toBe(404); expect(await see(bob, "page.tsx", "theirs", theirs)).toMatch(/</);
    // The name of a funnel is a part of the reports.
    const { generateMetadata } = await pages["funnels/[id]/page.tsx"].load(); expect(await vic.run(() => generateMetadata({ params: Promise.resolve({ site: "ours", id: ours.funnel }) }))).toEqual({ title: "Funnel" });
  });
  it("is gone with the site, and for whoever was removed a second ago", async () => {
    await sql("delete from frondsight.workspace_members where role = 'viewer'"); for (const name of files) expect(await see(vic, name, "ours", ours), name).toBe(404);
    await closeSite("ours"); for (const name of files) expect(await see(ann, name, "ours", ours), name).toBe(404);
  });
  it("shows no setting of the server, and offers none", async () => {
    const { load } = pages["settings/page.tsx"], open = async (who: Browser, tab: string) => String(await who.show((await load()).default, { site: "ours" }, { tab }));
    for (const tab of ["site", "team", "server"]) { const shown = await open(ann, tab); expect(shown).toContain("Delete this site"); expect(shown).not.toMatch(/>(Team|Server|This server|People)</); expect(shown).not.toContain("Drop values that look personal"); }
    process.env.SOURCE_MAIN_URL = "postgres://reader:secret@127.0.0.1:1/x"; try { expect(await open(ann, "database")).not.toContain("SOURCE_OTHER_URL"); } finally { delete process.env.SOURCE_MAIN_URL; }
    for (const tab of ["", "team", "server", "nonsense", "site", "database", "exclusions", "bots", "sharing", "notifications"]) {
      const shown = await open(vic, tab), barred = ["site", "database", "exclusions", "bots", "sharing", "notifications"].includes(tab); expect(shown, tab).toMatch(/>Tracking</); expect(shown, tab).not.toMatch(/Delete this site|>(Site|Database|Stripe|Notifications|Team|Server)</);
      expect(text(shown).includes(`${onlyFor("share")} Ask ann@example.com.`), tab).toBe(barred); expect(shown.includes("On your website"), tab).toBe(!barred);
    }
  });
  it("shows whoever only reads how the payments come in, and nothing that connects them", async () => {
    const { load } = pages["settings/page.tsx"], open = async (who: Browser, tab: string) => text(String(await who.show((await load()).default, { site: "ours" }, { tab, open: "stripe" })));
    // The tab had another name once, and links to that still lead to it.
    for (const tab of ["payments", "stripe"]) { const shown = await open(vic, tab); expect(shown).toContain("Payment providers"); expect(shown).toMatch(/StripeOn.*Asked just now\./); expect(shown).toContain(`${onlyFor("share")} Ask ann@example.com.`); expect(shown).not.toMatch(/1234|Manage|Connect|Disconnect|Set up a webhook|igning secret|\/api\/stripe|Not connected/); }
    const shown = await open(eve, "payments"); expect(shown).toMatch(/with the key that ends in 1234.*Read everything again.*Disconnect.*webhook.*PolarOn/s); expect(shown).not.toMatch(/Only an |has to do this/);
  });
  it("offers an editor what editors may do, and says who does the rest", async () => {
    const { load } = pages["settings/page.tsx"], open = async (who: Browser, tab: string) => String(await who.show((await load()).default, { site: "ours" }, { tab })), told = "An admin has to do this. Ask ann@example.com.";
    const site = await open(eve, "site"); expect(site).toContain("Save changes"); expect(site).toContain("Delete this site"); expect(text(site)).toContain(told); expect(site).not.toContain(">Delete site<"); expect(site).not.toContain("Keep totals by day"); expect(text(site)).toContain("How long data is kept"); expect(await open(ann, "site")).toContain(">Delete site<");
    for (const tab of ["database", "payments", "exclusions", "bots", "sharing", "notifications"]) expect(text(await open(eve, tab)), tab).not.toMatch(/Only an |has to do this/);
    // Apps and keys of others are for whoever manages keys.
    expect(await open(eve, "api")).toContain("The apps that you connected."); expect(await open(ann, "claude")).toContain("You see all of them.");
  });
  it("starts with a site that can be read", async () => {
    const start = async (who: Browser) => who.show((await import("../app/page.tsx")).default); expect([await start(ann), await start(vic), await start(bob)]).toEqual(["/ours", "/ours", "/theirs"]); expect(await start(eve)).toBe("/ours"); expect(await start(nobody)).toContain('href="/login"');
    await sql("insert into frondsight.workspace_members (workspace_id, member_id) values ($1, $2)", [theirs.workspace, ours.member]); await stand(ours, "suspended_at = now()"); expect(await start(ann)).toBe("/theirs"); expect(await start(vic)).toBe(`/workspace/${ours.workspace}`);
    await closeSite("ours"); expect(await start(vic)).toBe(`/workspace/${ours.workspace}`);
  });
});

describe("a route of the dashboard", () => {
  const folder = fileURLToPath(new URL("../app/api/app/[site]/", import.meta.url)), names = readdirSync(folder).filter(name => !["download", "import", "search"].includes(name));
  // Files, pieces of an import and the way to Google are for admins only, so tests/data.test.ts, tests/import-page.test.ts and tests/search-page.test.ts have them.
  const ask = async (who: Browser, name: string, site: string, query = "report=accounts&account=acme&event=order") => { const route = await import(/* @vite-ignore */ `${folder}${name}/route.ts`), method = Object.keys(route)[0]; return who.ask(route[method], `/api/app/${site}/${name}?${query}`, { site }, { method, ...(method === "POST" ? { body: JSON.stringify({ report: "get_overview", entity: "account", ordering: "strict", window_hours: 24, steps: [{ event: "order" }], address: "/ours", ...quiet }) } : {}) }); };
  const said = async (answer: Response) => ({ status: answer.status, body: await answer.text() });
  const pictures = () => sql("insert into frondsight.site_icons (site_id, host, type, body) select id, 'example.com', 'image/png', 'x' from frondsight.sites");
  beforeEach(service);

  it("answers whoever may see the site, and says to a stranger what it says about no site", async () => {
    expect(names.length).toBeGreaterThan(6);
    const pat = await beside(); await pictures();
    for (const name of names) {
      const no = { status: 404, body: JSON.stringify({ error: noSite }) }; expect(await said(await ask(pat, name, "ours")), name).toEqual(no); expect((await ask(pat, name, "beside")).ok, name).toBe(true);
      expect(await said(await ask(bob, name, "ours")), name).toEqual(no); expect(await said(await ask(bob, name, "none")), name).toEqual(no);
      expect(await said(await ask(nobody, name, "ours")), name).toEqual({ status: 401, body: JSON.stringify({ error: "Sign in again." }) }); expect((await ask(vic, name, "ours")).ok, name).toBe(true);
    }
  });
  it("does not tell whoever is in for some sites who else did something there", async () => {
    const who = await busy(ours), today = isoDate(new Date(), "Europe/Stockholm"), query = `report=accounts&account=acme&event=order&from=${today}&to=${today}`; await pictures();
    expect(named((await said(await ask(vic, "notes", "ours", query))).body)).toEqual(["eve"]);
    for (const name of names) for (const me of ["cleo", "pam"] as const) { const { status, body } = await said(await ask(who[me], name, "ours", query)); expect([200, 204], name).toContain(status); expect(named(body), `${me} at ${name}`).toEqual([]); }
    // Nor does it name somebody who may not open the site any more, where it says why a message did not arrive.
    const sent = async (me: Browser) => (await said(await ask(me, "export", "ours", "report=sent"))).body; expect(named(await sent(who.cleo))).toEqual([]);
    for (const me of [who.pam, eve]) { const table = await sent(me); expect(named(table)).toEqual(["eve"]); for (const line of ["eve@example.com stopped alerts.", "The mail server takes nothing for this address.", "This address stopped alerts."]) expect(table).toContain(line); }
  });
  it("exports nothing of another site by its id", async () => {
    for (const query of [`report=alert&id=${ours.rule}`, `report=stopped&id=${ours.funnel}&step=1`, `report=reached&id=${ours.funnel}&step=2`]) { expect((await said(await ask(vic, "export", "ours", query))).status).toBe(200); expect((await said(await ask(bob, "export", "theirs", query))).status).toBe(404); }
  });
  it("says why while the workspace is locked, apart from what the settings show", async () => {
    await pictures(); await stand(ours, "suspended_at = now()"); for (const name of names) { const { status, body } = await said(await ask(vic, name, "ours")); expect(status, name).toBe(["icon", "names", "status"].includes(name) ? 200 : 402); if (status === 402) expect(JSON.parse(body).error).toMatch(/^This workspace is suspended\./); }
  });
});

describe("an address that takes a key", () => {
  // What programs read to make their own calls holds nothing of any site, and neither does the answer at an address that does not exist, so they ask for no key. Raw rows and the lists of sites, reports and changes ask something else of a key, see tests/api-rows.test.ts and tests/api-sites.test.ts.
  const folder = fileURLToPath(new URL("../app/api/", import.meta.url)), names = [...readdirSync(`${folder}v1/`, { recursive: true }).map(String).filter(name => name.endsWith("route.ts") && !/^(openapi\.json|\[\.\.\.rest\]|export|sites|(reports|changes)\/route)/.test(name)).map(name => `v1/${name}`), "mcp/route.ts"], reads = names.filter(name => /reports|mcp/.test(name));
  beforeEach(service);

  it("opens what whoever made the key may do at that very moment, and nothing once the site is not theirs", async () => {
    expect(names.length).toBeGreaterThan(9); expect(reads.length).toBe(2);
    const { id } = (await sql("select id from frondsight.members where email = 'eve@example.com'"))[0], keys = { read: await createKey("ours", "Hers", "read", id), write: await createKey("ours", "Hers", "write", id) };
    /** The addresses that take one of the two keys. What each of them says to an empty question is its own affair. */
    const open = async () => {
      const taken: string[] = []; for (const name of names) {
        const route = await import(/* @vite-ignore */ `${folder}${name}`), method = route.POST ? "POST" : "GET", init = { method, headers: { authorization: `Bearer ${keys[reads.includes(name) ? "read" : "write"]}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) };
        if (![401, 403].includes((await nobody.run(() => route[method](new Request(`https://stats.example.com/api/${name.replace("/route.ts", "")}`, init), { params: Promise.resolve({ name: "get_overview" }) }))).status)) taken.push(name);
      }
      return taken;
    };
    const change = (what: string) => sql(`update frondsight.workspace_members set ${what} where member_id = $1`, [id]);
    expect(await open()).toEqual(names.filter(name => name !== "v1/erase/route.ts")); await change("role = 'admin'"); expect(await open()).toEqual(names); await change("role = 'viewer'"); expect(await open()).toEqual(reads);
    await beside(); await change("role = 'editor', only_sites = '{beside}'"); expect(await open()).toEqual([]); await change("only_sites = '{beside,ours}'"); expect(await open()).toEqual(names.filter(name => name !== "v1/erase/route.ts"));
    await sql("delete from frondsight.workspace_members where member_id = $1", [id]); expect(await open()).toEqual([]);
  });
});

describe("a door before any site", () => {
  const words = "correct horse battery", enter = (who: Browser, email: string, password = words, next = "") => who.run(() => signIn(null, form({ email, password, next }))), start = (who: Browser) => who.run(() => setUp(null, form({ email: "first@example.com", password: words }))), wrong = refused("The email or password is wrong.");
  const person = async (email: string) => insert("members", { email, password_hash: await hashPassword(words) });

  it("lets nobody become the first admin of a service, not even while it is empty", async () => {
    off = hostedOn(); nobody = await signedIn(); expect(await nobody.show(SetUp)).toBe(404); expect(await start(nobody)).toEqual(refused("This install does not offer that.")); expect(await sql("select 1 from frondsight.members")).toEqual([]);
    expect(await nobody.show(Login)).toContain("Sign in"); expect(await nobody.show(New)).toBe("/login"); expect(await nobody.run(signOut)).toBe("/login");
  });
  it("lets the first one in on an install of one's own, and shows the next one where to sign in", async () => {
    nobody = await signedIn(); expect(await nobody.show(SetUp)).toContain("Create the first admin"); expect(await nobody.show(Login)).toBe("/setup"); expect(await nobody.show(New)).toBe("/setup"); expect(await nobody.run(signOut)).toBe("/setup"); expect(await start(nobody)).toBe("/");
    const other = await signedIn(); expect(await other.show(SetUp)).toBe("/login"); expect(await start(other)).toEqual(refused("This install already has an admin. Sign in instead.")); expect(await nobody.show(Login)).toBe("/"); expect(await nobody.show(New)).not.toMatch(/workspace/i); expect(await nobody.run(signOut)).toBe("/login"); expect(await nobody.show(New)).toBe("/login");
  });
  it("opens for the right password, and does not say which addresses it knows", async () => {
    off = hostedOn(); await person("jo@example.com"); const jo = await signedIn();
    expect([await enter(jo, "jo@example.com", "wrong"), await enter(jo, "none@example.com"), await enter(jo, "none@example.com", "x".repeat(300))]).toEqual([wrong, wrong, wrong]); expect(await jo.show(New)).toBe("/login");
    expect(await enter(jo, " Jo@Example.com ", words, "/shop?range=7d")).toBe("/shop?range=7d"); expect(await jo.show(New)).toBe("/workspace/new"); for (const next of ["https://evil.example", "//evil.example", "/\\evil.example"]) expect(await enter(jo, "jo@example.com", words, next)).toBe("/");
  });
  it("stays shut for an account that has no password yet, whatever somebody types", async () => {
    off = hostedOn(); await insert("members", { email: "jo@example.com" }); const jo = await signedIn();
    // The first one stood in this file once, for addresses that nobody has.
    for (const typed of ["no account uses this password", "", " ", "null", "undefined", words]) expect(await enter(jo, "jo@example.com", typed), typed).toEqual(wrong);
    expect(await jo.show(New)).toBe("/login");
  });
  it("offers a new site only to who runs a workspace, and names no other one", async () => {
    await service(); const offered = async (who: Browser, workspace?: string) => { const found = /\[(\{.*\})\]/.exec(String(await who.show(New, {}, workspace ? { workspace } : {})).replaceAll("&quot;", '"')); return found && JSON.parse(found[1]); };
    const only = "Only an editor or an admin who is in for every site can add one.", places = [{ id: ours.workspace, name: "Ours" }, { id: theirs.workspace, name: "Theirs" }], [first] = places;
    const told = await vic.show(New); expect(told).toContain(only); expect(told).toContain("mailto:ann@example.com"); expect(told).not.toMatch(/bob@|Theirs/); expect(await offered(ann)).toEqual({ places: [first] }); expect(await offered(eve)).toEqual({ places: [first] }); expect(await offered(ann, theirs.workspace)).toEqual({ places: [first] });
    // Somebody who only reads one of them is not led to put a site into the other by mistake.
    await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'viewer')", [theirs.workspace, ours.member]); expect(await offered(ann)).toEqual({ places: [first] }); expect(await ann.show(New, {}, { workspace: theirs.workspace })).toContain(only); await sql("update frondsight.workspace_members set role = 'admin'");
    const third = await workspaceIn("active"); expect(await offered(ann)).toEqual({ places }); expect(await offered(ann, theirs.workspace)).toEqual({ places, chosen: theirs.workspace }); expect(await offered(ann, third)).toEqual({ places });
  });
});

describe("a workspace that asks for too much", () => {
  // As if it were ten minutes later. A page is allowed again after 60 ms, and a busy machine needs longer than that to ask.
  const empty = () => limits.pages.allow(ours.workspace, 1_000, Date.now() + 600_000);
  const overview = async (who: Browser, site: string) => who.show((await import("../app/[site]/page.tsx")).default, { site }), props = async (who: Browser, site: string, name = "props") => who.ask((await import(/* @vite-ignore */ fileURLToPath(new URL(`../app/api/app/[site]/${name}/route.ts`, import.meta.url)))).GET, `/api/app/${site}/${name}`, { site });

  it("hears that there is a lot going on, and slows down nobody else", async () => {
    await service(); empty();
    await expect(overview(ann, "ours")).rejects.toMatchObject({ digest: "busy" }); empty(); const answer = await props(vic, "ours"); expect([answer.status, answer.headers.get("retry-after"), (await answer.json()).error]).toEqual([503, "10", "There is a lot going on right now. Try again in a few seconds."]);
    // Every open tab asks for the live number, so it does not count.
    expect((await props(ann, "ours", "live")).status).toBe(200); expect(await overview(bob, "theirs")).toMatch(/</); expect((await props(bob, "theirs")).status).toBe(200);
  });
  it("is something that an install of one's own does not know", async () => {
    ours = await fill("ours", await homeWorkspace(), "ann@example.com"); ann = await signedIn(ours.admin); empty(); expect(await overview(ann, "ours")).toMatch(/</); expect((await props(ann, "ours")).status).toBe(200);
  });
});

describe("an install of one's own", () => {
  beforeEach(async () => { ours = await fill("ours", await homeWorkspace(), "ann@example.com"); [ann, eve, vic, nobody] = await Promise.all([signedIn(ours.admin), signedIn(await makeMember("eve@example.com", "editor")), signedIn(await makeMember("vic@example.com", "viewer")), signedIn()]); });

  it("has no plan, and nothing to do about one", async () => {
    expect(Object.keys(PLAN)).toHaveLength(6); for (const who of [ann, vic, nobody]) for (const [name, act] of Object.entries(PLAN)) expect(await who.run(() => act(ours.workspace)), name).toEqual(refused("This install does not offer that."));
  });
  it("lets a viewer change nothing, and shows the whole team in the settings", async () => {
    const before = await everything(ours); for (const name of Object.keys(ACTIONS).filter(name => !(name in care))) { expect(await nobody.run(() => ACTIONS[name]("ours", ours)), name).toBe("/login"); expect(await vic.run(() => ACTIONS[name]("ours", ours)), name).toEqual(only(neededFor(name))); }
    const acts: (() => Promise<unknown>)[] = [() => people.addMember({ email: "new@example.com", role: "viewer", sites: null }), () => people.resetPassword(ours.member), () => people.removeMember(ours.workspace, ours.member, []), () => people.changeMember(ours.workspace, ours.member, { role: "viewer", sites: null }, []), () => people.giveOwnership(ours.workspace, ours.member, "x")];
    for (const act of acts) { for (const who of [vic, eve]) expect(await who.run(act)).toEqual(only("people")); expect(await nobody.run(act)).toBe("/login"); }
    expect(await vic.run(() => sites.createSite(null, form({ name: "Shop" })))).toEqual(refused("Only an editor or an admin who is in for every site can add one."));
    expect(await everything(ours)).toEqual(before);
    const open = async (who: Browser, tab: string) => String(await who.show((await import("../app/[site]/settings/page.tsx")).default, { site: "ours" }, { tab })), team = await open(vic, "team"); expect(team).toContain("ann@example.com"); expect(team).toContain("Everybody sees all sites, or only those that an admin chose for them."); expect(team).not.toContain("Add somebody"); expect(await open(ann, "team")).toContain("Add somebody"); expect(await open(ann, "server")).toContain("This server"); expect(await open(ann, "site")).toContain("Drop values that look personal");
    // The guard for personal data and the state of the server are for whoever runs the install.
    expect(await open(eve, "site")).not.toContain("Drop values that look personal"); expect(text(await open(eve, "server"))).toContain("Only an admin can do this. Ask ann@example.com."); expect(await eve.run(() => sites.saveSite("ours", form({ name: "Shop", currency: "SEK" })))).toEqual({ ok: true }); expect((await sql("select privacy_guard from frondsight.sites"))[0].privacy_guard).toBe(true);
  });
});
