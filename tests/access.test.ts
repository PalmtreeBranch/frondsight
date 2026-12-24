import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { form, signedIn, type Browser } from "./signed-in.ts";
import { from, hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import * as ads from "../app/actions/ads.ts";
import * as alerts from "../app/actions/alerts.ts";
import * as apps from "../app/actions/apps.ts";
import { setUp, signIn, signOut } from "../app/actions/auth.ts";
import * as bots from "../app/actions/bots.ts";
import * as delivery from "../app/actions/delivery.ts";
import * as growth from "../app/actions/growth.ts";
import * as hooks from "../app/actions/hooks.ts";
import * as imports from "../app/actions/imports.ts";
import * as names from "../app/actions/names.ts";
import * as notes from "../app/actions/notes.ts";
import * as payments from "../app/actions/payments.ts";
import * as people from "../app/actions/people.ts";
import * as plan from "../app/actions/plan.ts";
import * as exclusions from "../app/actions/exclusions.ts";
import * as search from "../app/actions/search.ts";
import * as shares from "../app/actions/shares.ts";
import * as sites from "../app/actions/site.ts";
import * as sources from "../app/actions/sources.ts";
import * as care from "../app/actions/workspace.ts";
import Login from "../app/login/page.tsx";
import New from "../app/new/page.tsx";
import SetUp from "../app/setup/page.tsx";
import { closeSite, reopenSite } from "../lib/workspace/close.ts";
import type { Outside } from "../lib/core/outside.ts";
import { hashPassword } from "../lib/core/secret.ts";
import { forgetSite } from "../lib/core/sites.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { written } from "../lib/usage/meter.ts";

/** The form for a new site shows here which workspaces it was given. */
vi.mock("@/components/app/new-site", () => ({ NewSite: ({ places, chosen }: Record<string, unknown>) => `[${JSON.stringify({ places, chosen })}]` }));

/** Two workspaces with the same things in them. Ann runs the first, Vic may read it, and Bob runs the other. */
let off = () => {}, ann: Browser, vic: Browser, bob: Browser, nobody: Browser, ours: Home, theirs: Home;
/** Some of what is tried here would ask a server somewhere. Nobody answers there, so that no test calls a stranger. */
const world = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightNames?: object };
beforeEach(async () => { await reset(); world.__frondsightOutside = { instead: () => "http://127.0.0.1:9", wait: async () => {} }; world.__frondsightNames = { dns: "127.0.0.1:9" }; });
afterEach(() => { off(); off = () => {}; delete world.__frondsightOutside; delete world.__frondsightNames; });
afterAll(stop);
const refused = (error: string | RegExp) => ({ ok: false, error: typeof error === "string" ? error : expect.stringMatching(error) }), noSite = "This site no longer exists.", noWorkspace = "This workspace no longer exists.", onlyAdmin = /^Only an (editor or an )?admin can do this\.$/;
const JUNK = ["x", "", "x".repeat(10_000), "\0", NaN, undefined, null, {}, ["x"], 7] as string[];

type Home = Awaited<ReturnType<typeof fill>>;
async function fill(id: string, workspace: string, email: string) {
  const admin = await makeMember(email, "admin", workspace), site = await makeSite(id, { workspace_id: workspace }), site_id = id, now = new Date(), of = async (table: string, row: object) => (await insert(table, { site_id, ...row })).id as string;
  await recordBrowserHit(site, { n: "$pageview", u: "https://acme.com/", us: "newsletter", aid: "acme", uid: "jo" }, from()); await recordServerEvents(site, [{ event: "order", accountId: "acme", revenue: 50 }]);
  await of("campaigns", { id: "1200001", name: "Spring" }); await of("spend", { first_day: "2026-12-01", last_day: "2026-12-01", channel: "Email", auto_channel: "Email", utm_source: "newsletter", utm_campaign: "Spring", campaign_id: "1200001", amount: 5 }); await of("channel_rules", { field: "utm_source", op: "is", value: "newsletter", channel: "Email" });
  await of("leads", { id: "lead", source: "server", at: now, kind: "Demo", kind_key: "demo" }); await of("subscriptions", { id: "sub", source: "server", account_id: "acme", status: "active", currency: "SEK", monthly: 5, started_at: now });
  await of("signals", { kind: "host", detail: "acme.app" }); await of("stripe_connections", { key_enc: "x", key_end: "1234", heard_at: now, asked_at: now }); await sql("insert into frondsight.oauth_clients (id, name, redirect_uris) values ('app', 'Claude', '{https://claude.ai/cb}') on conflict do nothing");
  await insert("site_names", { site_id, name: "stats.acme.com", created_by: admin.id });
  await sql("update frondsight.sites set hostnames = '{acme.com}', stripe_secret_enc = 'x', alert_emails = $2 where id = $1", [id, [email]]); forgetSite(id);
  return {
    id, workspace, admin, member: admin.id, app: (await insert("oauth_grants", { client_id: "app", member_id: admin.id, workspace_id: workspace, site_id, redirect_uri: "https://claude.ai/cb", turn: 1, refresh_expires_at: new Date(Date.now() + 1e9) })).id as string,
    paid: await of("payment_connections", { provider: "polar", key_enc: "x", key_end: "1234", created_by: admin.id }), hook: await of("hooks", { name: "Team", url_enc: "x", secret_enc: "x" }), key: await of("api_keys", { name: "Server", kind: "read", prefix: "fs_read_x", hash: id, created_by: admin.id }), source: await of("sources", { name: "Main", url_env: "SOURCE_MAIN_URL", mapping: "{}" }), link: await of("links", { name: "Mail", url: "https://acme.com/?utm_source=x", utm_source: "x" }),
    funnel: await of("funnels", { name: `Signups of ${id}`, steps: JSON.stringify([{ event: "$pageview" }, { event: "order" }]) }), rule: await of("alert_rules", { name: `Quiet at ${id}`, kind: "quiet", config: { event: { event: "order" }, days: 3 } }), sent: await of("sent", { kind: "quiet", key: "x", place: "none", rule: `Quiet at ${id}`, try_at: null, about: { type: "alert.accounts", path: `/${id}`, accounts: ["acme"], words: { subject: `Said at ${id}`, body: "x", ready: true } } }),
  };
}
async function service() {
  off = hostedOn(); ours = await fill("ours", await workspaceIn("active", { name: "Ours" }), "ann@example.com"); theirs = await fill("theirs", await workspaceIn("active", { name: "Theirs" }), "bob@example.com");
  [ann, vic, bob, nobody] = await Promise.all([signedIn(ours.admin), signedIn(await makeMember("vic@example.com", "viewer", ours.workspace)), signedIn(theirs.admin), signedIn()]);
}
/** Every row that belongs to a workspace, whichever table it is in. What was counted a moment ago is one of them, and would otherwise be written while somebody compares. */
async function everything({ workspace, id }: Home) {
  const write: (now: boolean) => Promise<void> = written; await write(true);
  const tables = await sql("select distinct table_name as name from information_schema.columns where table_schema = 'frondsight' and (column_name in ('site_id', 'workspace_id') or table_name = 'workspaces')"), found: Record<string, unknown> = {};
  for (const { name } of tables) found[name] = await sql(`select r from (select to_jsonb(t) as r from frondsight.${name} t) x where r ->> 'site_id' = $1 or $2 in (r ->> 'workspace_id', r ->> 'id') order by r::text`, [id, workspace]);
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
/** Every action about a site, with the ids of things that may belong to another one. */
const ACTIONS: Record<string, (site: string, of: Home) => unknown> = {
  rateAccounts: site => sites.rateAccounts(site, true), showVisits: site => sites.showVisits(site, false), saveSite: site => sites.saveSite(site, form({ name: "Taken", currency: "EUR", retention_months: "12" })), leaveOutShort: site => sites.leaveOutShort(site, 9), acceptHost: site => sites.acceptHost(site, "acme.app"), joinHosts: site => sites.joinHosts(site, "acme.app"), hideSetup: site => sites.hideSetup(site, true),
  saveFunnel: (site, of) => sites.saveFunnel(site, of.funnel, { name: "Taken", entity: "account", ordering: "strict", window_hours: 24, steps: [{ event: "a" }, { event: "b" }] }), deleteFunnel: (site, of) => sites.deleteFunnel(site, of.funnel),
  setExcluded: site => sites.setExcluded(site, "acme", true), saveRule: (site, of) => alerts.saveRule(site, quiet, of.rule), toggleRule: (site, of) => alerts.toggleRule(site, of.rule, false), deleteRule: (site, of) => alerts.deleteRule(site, of.rule), testRule: site => alerts.testRule(site, quiet), sendAgain: (site, of) => alerts.sendAgain(site, Number(of.sent)),
  createKey: site => sites.createKey(site, "Taken", "read"), deleteKey: (site, of) => sites.deleteKey(site, of.key),
  lookAtSource: (site, of) => sources.lookAtSource(site, of.source, "SOURCE_MAIN_URL"), testSource: site => sources.testSource(site, input), saveSource: (site, of) => sources.saveSource(site, of.source, input), syncNow: (site, of) => sources.syncNow(site, of.source), toggleSource: (site, of) => sources.toggleSource(site, of.source, false), deleteSource: (site, of) => sources.deleteSource(site, of.source, true),
  linkStripe: site => payments.linkStripe(site, form({ key: "rk_live_short" })), askStripe: site => payments.askStripe(site), saveStripe: site => payments.saveStripe(site, form({ secret: "whsec_taken" })), unlinkStripe: site => payments.unlinkStripe(site),
  saveDelivery: site => delivery.saveDelivery(site, form({ emails: "bob@example.com" })), sendTest: site => delivery.sendTest(site),
  saveLink: site => growth.saveLink(site, { name: "Taken", url: "https://acme.com/", tags: { utm_source: "taken" } as never }), deleteLink: (site, of) => growth.deleteLink(site, of.link), previewSpend: site => growth.previewSpend(site, paste, defaults), importSpend: site => growth.importSpend(site, paste, defaults), addSpend: site => growth.addSpend(site, row, true), removeSpend: site => growth.removeSpend(site, { channel: "Email", source: "newsletter", campaign: "Spring" }),
  nameCampaign: site => growth.nameCampaign(site, "1200001", "Taken"), saveChannelRules: site => growth.saveChannelRules(site, []), leadAccounts: site => growth.leadAccounts(site), tieLead: site => growth.tieLead(site, "lead", "acme"), removeLead: site => growth.removeLead(site, "lead"),
  addAddress: site => hooks.addAddress(site, form({ name: "Taken", address: "https://hooks.example.com/in" })), saveAddress: (site, of) => hooks.saveAddress(site, of.hook, form({ name: "Taken" })), switchAddress: (site, of) => hooks.switchAddress(site, of.hook, false), testAddress: (site, of) => hooks.testAddress(site, of.hook), newSecretFor: (site, of) => hooks.newSecretFor(site, of.hook), removeAddress: (site, of) => hooks.removeAddress(site, of.hook),
  linkProvider: site => payments.linkProvider(site, "polar", form({ key: "x" })), askProvider: site => payments.askProvider(site, "polar"), unlinkProvider: site => payments.unlinkProvider(site, "polar"), saveProviderSecret: site => payments.saveProviderSecret(site, "polar", form({ secret: "long-enough" })),
  beginUpload: site => imports.beginUpload(site, "csv", past), finishUpload: site => imports.finishUpload(site, 1, 1), lookAtTool: site => imports.lookAtTool(site, "datafast", "x", ""), readTool: site => imports.readTool(site, "datafast", "x", "", past), goOnImport: site => imports.goOnImport(site, 1), countImport: site => imports.countImport(site, 1), undoImport: site => imports.undoImport(site, 1),
  saveNote: site => notes.saveNote(site, null, { text: "Taken", link: "", day: "2026-12-01", time: "" }), showNote: site => notes.showNote(site, 1, false), removeNote: site => notes.removeNote(site, 1),
  addNoteSource: site => notes.addNoteSource(site, "github", {}), changeNoteSource: site => notes.changeNoteSource(site, GONE, { enabled: false }), showConnection: site => notes.showConnection(site, GONE), removeNoteSource: site => notes.removeNoteSource(site, GONE, true),
  lookAtFeed: site => notes.lookAtFeed(site, "https://example.com/feed"), lookForWords: site => notes.lookForWords(site, "bluesky", "Taken", ""), switchNewSites: site => notes.switchNewSites(site, false),
  makeBotKey: site => bots.makeBotKey(site), saveBots: site => bots.saveBots(site, { off: ["gptbot"], hidden: true }),
  askDownload: site => care.askDownload(site, "events"), erasePerson: site => care.erasePerson(site, "user", "jo"), removeSite: site => care.removeSite(site, "Test"),
  makeCostKey: site => ads.makeCostKey(site, "google"), connectMetaAds: site => ads.connectMetaAds(site, "x", "never"), chooseMetaAds: site => ads.chooseMetaAds(site, ["1"], false), readMetaAds: site => ads.readMetaAds(site, ""), endMetaAds: site => ads.endMetaAds(site, true), forgetCosts: site => ads.forgetCosts(site, "google"),
  joinCosts: site => ads.joinCosts(site, { kind: "source", says: "a", source: null }, "b"), keepCosts: site => ads.keepCosts(site, { kind: "source", says: "a", source: null }), partCosts: site => ads.partCosts(site, "source a"),
  addOwnName: site => names.addOwnName(site, "taken.acme.com"), checkOwnName: site => names.checkOwnName(site, "stats.acme.com"), removeOwnName: site => names.removeOwnName(site, "stats.acme.com"), testPath: site => names.testPath(site, "nginx", ""),
  makeWidget: site => shares.makeWidget(site, { name: "x", look: "live", figures: [], color: "blue", theme: "auto", size: 16, round: true }), shareSite: site => shares.shareSite(site, { name: "Board", money: true, password: "", ends: "never" }), endSharing: site => shares.endSharing(site, "a"),
  saveExclusions: site => exclusions.saveExclusions(site, { paths: "/x", addresses: "", countries: "", hosts: "" }), connectSearchWithKey: site => search.connectSearchWithKey(site, "{}"), searchChoices: site => search.searchChoices(site), chooseSearch: site => search.chooseSearch(site, "sc-domain:example.com"), checkSearchNow: site => search.checkSearchNow(site), endSearchConsole: site => search.endSearchConsole(site),
  eraseAccount: site => sites.eraseAccount(site, "acme"), deleteSite: site => sites.deleteSite(site, "Test"),
};

describe("an action about a site", () => {
  beforeEach(service);
  /** Whoever changes the rules of channels gets the history sorted later, and no test waits for that. */
  const call = (who: Browser, name: string, site: string, of: Home) => { who.finishes = false; who.later = []; return who.run(() => ACTIONS[name](site, of)); };

  it("is known to this test, whichever file it is in", () => {
    const all = [sites, sources, payments, delivery, growth, care, hooks, bots, imports, notes, ads, shares, search, exclusions, alerts, names].flatMap(Object.keys); expect(Object.keys(ACTIONS).sort()).toEqual(all.filter(name => !["createSite", "deleteWorkspace", "saveDetails", "readAgreement"].includes(name)).sort());
  });
  it("does nothing for a stranger, a viewer, or somebody who is not signed in", async () => {
    const before = await everything(ours);
    for (const name of Object.keys(ACTIONS)) {
      expect(await call(bob, name, "ours", ours), name).toEqual(refused(noSite)); expect(await call(bob, name, "none", ours), name).toEqual(refused(noSite));
      expect(await call(nobody, name, "ours", ours), name).toBe("/login"); expect(await call(vic, name, "ours", ours), name).toEqual(refused(onlyAdmin));
    }
    expect(await everything(ours)).toEqual(before);
  });
  it("finds nothing of another site by its id", async () => {
    const before = await everything(ours);
    for (const name of Object.keys(ACTIONS)) { await call(bob, name, "theirs", ours); expect(await everything(ours), name).toEqual(before); }
  });
  it("says for an id of somebody else's what it says for one that never was", async () => {
    const never = { ...ours, funnel: ours.workspace, rule: ours.workspace, sent: "123456789", key: ours.workspace, source: ours.workspace, link: ours.workspace };
    for (const name of ["saveFunnel", "deleteFunnel", "saveRule", "toggleRule", "deleteRule", "sendAgain", "deleteKey", "syncNow", "toggleSource", "deleteSource", "deleteLink"]) expect(await call(bob, name, "theirs", ours), name).toEqual(await call(bob, name, "theirs", never));
  });
  it("is not upset by nonsense where an id belongs", async () => {
    const before = await everything(ours);
    for (const junk of JUNK) for (const name of ["saveFunnel", "deleteFunnel", "saveRule", "toggleRule", "deleteRule", "deleteKey", "syncNow", "toggleSource", "deleteSource", "deleteLink"]) {
      // Without an id these two make a new one.
      if (!junk && ["saveFunnel", "saveRule"].includes(name)) continue;
      const said = await call(ann, name, "ours", { ...ours, funnel: junk, rule: junk, key: junk, source: junk, link: junk }); if (typeof said === "object") expect(said.error ?? "", `${name} ${junk}`).toMatch(/^$|no longer exists\.$/);
    }
    expect(await everything(ours)).toEqual(before);
  });
  it("still works while the workspace is locked where it takes something away, and nowhere else", async () => {
    await lock(ours); const open = ["deleteKey", "toggleSource", "deleteSource", "unlinkStripe", "unlinkProvider", "eraseAccount", "deleteSite", "askDownload", "erasePerson", "removeSite", "endMetaAds", "endSharing", "endSearchConsole", "checkOwnName", "removeOwnName"];
    for (const name of Object.keys(ACTIONS)) {
      const said = await call(ann, name, "ours", ours);
      if (open.includes(name)) expect(said.ok ?? true, name).toBe(true); else expect(said, name).toEqual(refused(/^The trial of this workspace has ended\./));
      // Who may not do it at all reads that first.
      expect(await call(vic, name, "ours", ours), name).toEqual(refused(["removeSite", "deleteSite"].includes(name) ? noSite : onlyAdmin));
      if (name === "removeSite") await reopenSite("ours");
    }
  });
  it("lets the secret of a webhook go while locked, and takes no new one", async () => {
    await stand(ours, "suspended_at = now()"); const secret = async () => (await sql("select stripe_secret_enc from frondsight.sites where id = 'ours'"))[0].stripe_secret_enc;
    expect(await ann.run(() => payments.saveStripe("ours", form({ secret: "whsec_new" })))).toEqual(refused(/^This workspace is suspended\./)); expect(await secret()).toBe("x");
    expect(await ann.run(() => payments.saveStripe("ours", form({})))).toEqual({ ok: true }); expect(await secret()).toBeNull();
  });
});

describe("an action about a workspace", () => {
  beforeEach(service);
  const ACTS: Record<string, (workspace: string, member: string) => unknown> = { removeMember: people.removeMember, setRole: (workspace, member) => people.setRole(workspace, member, "admin"), renameWorkspace: workspace => people.renameWorkspace(workspace, "Better"), createSite: workspace => sites.createSite(null, form({ name: "Shop", currency: "EUR", workspace })),
    deleteWorkspace: workspace => care.deleteWorkspace(workspace, "Ours", "x"), saveDetails: workspace => care.saveDetails(workspace, { company: "Taken", country: "Sweden", address: "", number: "" }), readAgreement: workspace => care.readAgreement(workspace, workspace), ...PLAN };

  it("does nothing for a stranger, a viewer, or somebody who is not signed in", async () => {
    const before = await everything(ours), { id } = await makeMember("vic@example.com", "viewer", null);
    for (const [name, act] of Object.entries(ACTS)) {
      for (const workspace of [ours.workspace, id, ...JUNK.filter(Boolean)]) expect(await bob.run(() => act(workspace, id)), name).toEqual(refused(noWorkspace));
      expect(await vic.run(() => act(ours.workspace, id)), name).toEqual(refused(onlyAdmin)); expect(await nobody.run(() => act(ours.workspace, id)), name).toBe("/login");
    }
    // Somebody from another workspace is nobody here.
    for (const member of [id, ours.member, ...JUNK]) for (const act of [ACTS.removeMember, ACTS.setRole]) expect(await bob.run(() => act(theirs.workspace, member))).toEqual({ ok: true });
    expect(await everything(ours)).toEqual(before);
  });
  it("is not there at all for what only an install of one's own has", async () => {
    for (const who of [ann, bob, nobody]) for (const act of [() => people.addMember(form({ email: "new@example.com" })), () => people.resetPassword(ours.member)]) expect(await who.run(act)).toEqual(refused("This install does not offer that."));
    expect((await sql("select count(*) as n from frondsight.members"))[0].n).toBe(3);
  });
  it("ends the connection of an app for whoever made it, and for an admin of its workspace", async () => {
    const left = async () => (await sql("select id from frondsight.oauth_grants order by id")).map(({ id }) => id), { id } = await makeMember("vic@example.com", "viewer", null), end = (who: Browser, grant: string) => who.run(() => apps.disconnectApp(grant)), all = [ours.app, theirs.app].sort();
    for (const who of [bob, vic]) expect(await end(who, ours.app)).toEqual({ ok: true }); for (const junk of JUNK) await end(ann, junk); expect(await end(nobody, ours.app)).toBe("/login"); expect(await left()).toEqual(all);
    const own = await insert("oauth_grants", { client_id: "app", member_id: id, workspace_id: ours.workspace, site_id: null, turn: 1 }), other = await insert("oauth_grants", { client_id: "app", member_id: id, workspace_id: ours.workspace, site_id: null, turn: 1 });
    await end(vic, own.id); await end(ann, other.id); expect(await left()).toEqual(all); await stand(ours, "suspended_at = now()"); await end(ann, ours.app.toUpperCase()); expect(await left()).toEqual([theirs.app]);
  });
});

describe("a page", () => {
  const folder = fileURLToPath(new URL("../app/[site]/", import.meta.url)), files = readdirSync(folder, { recursive: true }).map(String).filter(name => /(^|\/)(page|layout)\.tsx$/.test(name));
  const pages = Object.fromEntries(files.map(name => [name, { load: () => import(/* @vite-ignore */ `${folder}${name}`), params: (of: Home) => ({ id: name.startsWith("funnels") ? of.funnel : name.startsWith("alerts") ? of.rule : "acme", name: "order" }) }]));
  const idOf = async (name: string, of: Home) => (name.startsWith("visits") ? { id: (await sql("select s.id from frondsight.sessions s join frondsight.sites t on t.id = s.site_id where t.workspace_id = $1 limit 1", [of.workspace]))[0].id } : {});
  const see = async (who: Browser, name: string, site: string, of: Home) => who.show((await pages[name].load()).default, { site, ...pages[name].params(of), ...await idOf(name, of) }), free = ["layout.tsx", "settings/page.tsx"];
  /** Where somebody is led who may not write there. */
  const FOR_EDITORS: Record<string, (of: Home) => RegExp> = { "funnels/new/page.tsx": () => /^\/ours\/funnels$/, "funnels/[id]/edit/page.tsx": of => new RegExp(`^/ours/funnels/${of.funnel}$`), "alerts/new/page.tsx": () => /^\/ours\/alerts$/, "alerts/[id]/edit/page.tsx": of => new RegExp(`^/ours/alerts/${of.rule}$`) };
  beforeEach(service);

  it("is not there for a stranger, asks who is not signed in, and shows itself to a viewer", async () => {
    expect(files.length).toBeGreaterThan(15);
    for (const name of files) {
      expect(await see(bob, name, "ours", ours), name).toBe(404); expect(await see(bob, name, "none", ours), name).toBe(404); expect(await see(nobody, name, "ours", ours), name).toBe("/login");
      const shown = String(await see(vic, name, "ours", ours)); expect(shown, name).toMatch(FOR_EDITORS[name]?.(ours) ?? /^(<!--.*?-->)*</); expect(shown, name).not.toMatch(/theirs|bob@example\.com/i);
      expect(await see(ann, name, "ours", ours), name).toMatch(/^(<!--.*?-->)*</);
    }
  });
  it("shows nothing of another site by its id, and does not name it in the tab", async () => {
    for (const name of files.filter(name => /^(funnels|alerts)\/\[id\]/.test(name))) {
      expect(await see(bob, name, "theirs", ours), name).toBe(404); const { generateMetadata } = await pages[name].load(); if (!generateMetadata) continue;
      const title = (who: Browser, site: string) => who.run(async () => (await generateMetadata({ params: Promise.resolve({ site, ...pages[name].params(ours) }) })).title);
      expect(await title(vic, "ours")).toMatch(/ ours$/); for (const [who, site] of [[bob, "ours"], [bob, "theirs"], [nobody, "ours"]] as const) expect(await title(who, site)).toMatch(/^(Funnel|Alert)$/);
    }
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
    for (const tab of ["", "site", "database", "stripe", "notifications", "team", "server"]) { const shown = await open(vic, tab); expect(shown, tab).toMatch(/>Tracking</); expect(shown, tab).not.toMatch(/Delete this site|>(Site|Database|Stripe|Notifications|Team|Server)</); }
  });
  it("starts with a site that can be read", async () => {
    const start = async (who: Browser) => who.show((await import("../app/page.tsx")).default); expect([await start(ann), await start(vic), await start(bob)]).toEqual(["/ours", "/ours", "/theirs"]); expect(await start(nobody)).toContain('href="/login"');
    await sql("insert into frondsight.workspace_members (workspace_id, member_id) values ($1, $2)", [theirs.workspace, ours.member]); await stand(ours, "suspended_at = now()"); expect(await start(ann)).toBe("/theirs"); expect(await start(vic)).toBe(`/workspace/${ours.workspace}`);
    await closeSite("ours"); expect(await start(vic)).toBe(`/workspace/${ours.workspace}`);
  });
});

describe("a route of the dashboard", () => {
  const folder = fileURLToPath(new URL("../app/api/app/[site]/", import.meta.url)), names = readdirSync(folder).filter(name => !["download", "import", "search"].includes(name));
  // Files, pieces of an import and the way to Google are for admins only, so tests/data.test.ts, tests/import-page.test.ts and tests/search-page.test.ts have them.
  const ask = async (who: Browser, name: string, site: string, query = "report=accounts&account=acme&event=order") => { const route = await import(/* @vite-ignore */ `${folder}${name}/route.ts`), method = Object.keys(route)[0]; return who.ask(route[method], `/api/app/${site}/${name}?${query}`, { site }, { method, ...(method === "POST" ? { body: JSON.stringify({ entity: "account", ordering: "strict", window_hours: 24, steps: [{ event: "order" }], ...quiet }) } : {}) }); };
  const said = async (answer: Response) => ({ status: answer.status, body: await answer.text() });
  beforeEach(service);

  it("answers whoever may see the site, and says to a stranger what it says about no site", async () => {
    expect(names.length).toBeGreaterThan(6);
    for (const name of names) {
      const no = { status: 404, body: JSON.stringify({ error: noSite }) }; expect(await said(await ask(bob, name, "ours")), name).toEqual(no); expect(await said(await ask(bob, name, "none")), name).toEqual(no);
      expect(await said(await ask(nobody, name, "ours")), name).toEqual({ status: 401, body: JSON.stringify({ error: "Sign in again." }) }); expect((await said(await ask(vic, name, "ours"))).status, name).toBe(200);
    }
  });
  it("exports nothing of another site by its id", async () => {
    for (const query of [`report=alert&id=${ours.rule}`, `report=stopped&id=${ours.funnel}&step=1`]) { expect((await said(await ask(vic, "export", "ours", query))).status).toBe(200); expect((await said(await ask(bob, "export", "theirs", query))).status).toBe(404); }
  });
  it("says why while the workspace is locked, apart from what the settings show", async () => {
    await stand(ours, "suspended_at = now()"); for (const name of names) { const { status, body } = await said(await ask(vic, name, "ours")); expect(status, name).toBe(["status", "names"].includes(name) ? 200 : 402); if (status === 402) expect(JSON.parse(body).error).toMatch(/^This workspace is suspended\./); }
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
  it("offers a new site only to who runs a workspace, and names no other one", async () => {
    await service(); const offered = async (who: Browser, workspace?: string) => { const found = /\[(\{.*\})\]/.exec(String(await who.show(New, {}, workspace ? { workspace } : {})).replaceAll("&quot;", '"')); return found && JSON.parse(found[1]); };
    const only = "Only an admin of a workspace can add a site to it.", places = [{ id: ours.workspace, name: "Ours" }, { id: theirs.workspace, name: "Theirs" }], [first] = places;
    const told = await vic.show(New); expect(told).toContain(only); expect(told).toContain("mailto:ann@example.com"); expect(told).not.toMatch(/bob@|Theirs/); expect(await offered(ann)).toEqual({ places: [first] }); expect(await offered(ann, theirs.workspace)).toEqual({ places: [first] });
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
  beforeEach(async () => { ours = await fill("ours", await homeWorkspace(), "ann@example.com"); [ann, vic, nobody] = await Promise.all([signedIn(ours.admin), signedIn(await makeMember("vic@example.com", "viewer")), signedIn()]); });

  it("has no plan, and nothing to do about one", async () => {
    expect(Object.keys(PLAN)).toHaveLength(6); for (const who of [ann, vic, nobody]) for (const [name, act] of Object.entries(PLAN)) expect(await who.run(() => act(ours.workspace)), name).toEqual(refused("This install does not offer that."));
  });
  it("lets a viewer change nothing, and shows the whole team in the settings", async () => {
    const before = await everything(ours); for (const name of Object.keys(ACTIONS).filter(name => !(name in care))) { expect(await nobody.run(() => ACTIONS[name]("ours", ours)), name).toBe("/login"); expect(await vic.run(() => ACTIONS[name]("ours", ours)), name).toEqual(refused(onlyAdmin)); }
    const acts: (() => Promise<unknown>)[] = [() => people.addMember(form({ email: "new@example.com" })), () => people.resetPassword(ours.member), () => people.removeMember(ours.workspace, ours.member), () => people.setRole(ours.workspace, ours.member, "viewer"), () => sites.createSite(null, form({ name: "Shop" }))];
    for (const act of acts) { expect(await vic.run(act)).toEqual(refused(onlyAdmin)); expect(await nobody.run(act)).toBe("/login"); }
    expect(await everything(ours)).toEqual(before);
    const open = async (who: Browser, tab: string) => String(await who.show((await import("../app/[site]/settings/page.tsx")).default, { site: "ours" }, { tab })), team = await open(vic, "team"); expect(team).toContain("ann@example.com"); expect(team).toContain("Everyone here can see every site of this install."); expect(await open(ann, "server")).toContain("This server"); expect(await open(ann, "site")).toContain("Drop values that look personal");
  });
});
