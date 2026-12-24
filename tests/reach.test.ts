/**
 * A connection can reach further than the site it is made for: into a database of the same server, into the own network, into
 * the account of somebody who looks after many websites. Whoever is in for one site gets no further than that site through it.
 */
import { form, signedIn, type Browser } from "./signed-in.ts";
import { fakeGoogle, type FakeGoogle, type Hit } from "./fake-google.ts";
import { fakeMeta, type FakeMeta } from "./fake-meta.ts";
import { insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { whileItWaits } from "./races.ts";
import { called, closeWorld, freshWorld, hosts, openWorld } from "./note-servers.ts";
import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { createServer, type AddressInfo, type Server } from "node:net";
import { createElement, type ComponentType } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseMetaAds, connectMetaAds, endMetaAds, readMetaAds } from "../app/actions/ads.ts";
import { addNoteSource, lookAtFeed } from "../app/actions/notes.ts";
import { testPath } from "../app/actions/names.ts";
import { linkProvider } from "../app/actions/payments.ts";
import { changeMember } from "../app/actions/people.ts";
import { checkSearchNow, chooseSearch, connectSearchWithKey, endSearchConsole, searchChoices, takeInSearch } from "../app/actions/search.ts";
import { acceptHost } from "../app/actions/site.ts";
import { deleteSource, lookAtSource, saveSource, testSource } from "../app/actions/sources.ts";
import Settings from "../app/[site]/settings/page.tsx";
import Sources from "../app/[site]/sources/page.tsx";
import { GET as begin } from "../app/api/app/[site]/search/connect/route.ts";
import { GET as back } from "../app/api/google/search/callback/route.ts";
import { MetaAds, type MetaRow } from "../components/app/ad-sources.tsx";
import { Providers } from "../components/app/providers.tsx";
import { metaState } from "../lib/ads/meta.ts";
import { can } from "../lib/auth/roles.ts";
import { noteChores } from "../lib/chores/notes.ts";
import { searchChores } from "../lib/chores/search.ts";
import type { Outside } from "../lib/core/outside.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { readOf } from "../lib/search/property.ts";

/** What the parts that run in the browser are given. All of it stands in the page, shown or not. */
const { given, watched } = vi.hoisted(() => { const given: unknown[] = []; return { given, watched: (parts: Record<string, any>) => Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, (props: object) => { given.push([name, props]); return part(props); }])) }; });
vi.mock("@/components/app/source-card", async real => watched(await real<object>()));
vi.mock("@/components/app/source-builder", async real => watched(await real<object>()));
vi.mock("@/components/app/ad-sources", async real => watched(await real<object>()));
const plain = (html: string) => html.replace(/<(style|script)\b.*?<\/\1>/gs, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

beforeEach(reset);
afterAll(stop);

describe("the databases of an install of one's own", () => {
  const mapping = JSON.stringify({ events: [{ name: "orders", table: "shop.orders", id: "id", cursor: "at", time: "at", event: "ordered", account: "team_id" }] });
  const NAMES = ["SOURCE_MINE_URL", "SOURCE_THEIRS_URL", "SOURCE_FREE_URL"], REFUSED = "Only an editor or an admin who is in for every site can connect a database here. Ask kim@example.com.";
  let server: Server, knocks = 0, eve: Browser, max: Browser, kim: Browser, mine: string;
  beforeAll(async () => {
    server = createServer(socket => { knocks++; socket.destroy(); }); await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
    for (const name of NAMES) process.env[name] = `postgres://${name.toLowerCase()}:open-sesame@127.0.0.1:${(server.address() as AddressInfo).port}/shop`;
  });
  afterAll(async () => { for (const name of NAMES) delete process.env[name]; await new Promise(done => { server.close(done); }); });
  beforeEach(async () => {
    knocks = 0; given.length = 0;
    await makeSite("s1"); await makeSite("s2"); kim = await signedIn(await makeMember("kim@example.com")); eve = await signedIn(await makeMember("eve@example.com", "editor", undefined, ["s1"])); max = await signedIn(await makeMember("max@example.com", "editor"));
    for (const who of [kim, eve, max]) who.finishes = false;
    mine = (await insert("sources", { site_id: "s1", name: "Ours", url_env: "SOURCE_MINE_URL", mapping })).id as string; await insert("sources", { site_id: "s2", name: "Theirs", url_env: "SOURCE_THEIRS_URL", mapping });
  });
  const tab = async (who: Browser) => { const html: string = await who.show(props => createElement(Providers, { service: { hosted: false, support: undefined }, children: createElement(Settings as ComponentType<any>, props) } as any), { site: "s1" }, { tab: "database" }); return plain(html); };
  const tries = (name: string, id: string | null = null): (() => Promise<unknown>)[] => [() => lookAtSource("s1", id, name), () => testSource("s1", { id, url_env: name, mapping }), () => saveSource("s1", id, { name: "Mine now", url_env: name, mapping })];

  it("are named to whoever is in for every site, and not to somebody who is in for one", async () => {
    const seen = await tab(eve); expect(seen).toContain("Ours"); expect(seen).toContain(REFUSED.replace("example.com.", "example.com .")); expect(seen).not.toContain("Connect another database");
    const told = JSON.stringify(given); expect(told).toContain("SOURCE_MINE_URL"); for (const name of ["SOURCE_THEIRS_URL", "SOURCE_FREE_URL", "Theirs", "open-sesame"]) { expect(told).not.toContain(name); expect(seen).not.toContain(name); }
    for (const who of [max, kim]) { given.length = 0; expect(await tab(who)).toContain("Connect another database"); expect(JSON.stringify(given)).toContain("SOURCE_THEIRS_URL"); expect(JSON.stringify(given)).toContain("SOURCE_FREE_URL"); }
    // With nothing connected there is nothing to choose from, and the way out is named.
    await sql("delete from frondsight.sources where site_id = 's1'"); given.length = 0; const empty = await tab(eve); expect(empty).toContain("Only an editor or an admin who is in for every site can connect a database here."); expect(empty).not.toContain("SOURCE_"); expect(given).toEqual([]);
  });
  it("are refused in the same words whether there is such a setting or not, and nobody knocks at one", async () => {
    for (const name of ["SOURCE_THEIRS_URL", "SOURCE_FREE_URL", "SOURCE_NOT_THERE_URL", "DATABASE_URL", ""]) for (const id of [null, mine]) for (const work of tries(name, id)) expect(await eve.run(work), name).toEqual({ ok: false, error: REFUSED });
    expect(knocks).toBe(0); expect(await sql("select site_id, name, url_env from frondsight.sources order by site_id")).toEqual([{ site_id: "s1", name: "Ours", url_env: "SOURCE_MINE_URL" }, { site_id: "s2", name: "Theirs", url_env: "SOURCE_THEIRS_URL" }]);
    // Somebody who is in for every site gets as far as before.
    for (const who of [max, kim]) { const before = knocks; expect(await who.run(() => lookAtSource("s1", null, "SOURCE_FREE_URL"))).toMatchObject({ ok: false, error: expect.not.stringMatching(/^Only an editor/) }); expect(knocks).toBeGreaterThan(before); }
  });
  it("can be changed where they are connected, until an admin takes one away", async () => {
    expect(await eve.run(() => lookAtSource("s1", mine, "SOURCE_MINE_URL"))).toMatchObject({ ok: false, error: expect.not.stringMatching(/^Only an editor/) }); expect(knocks).toBeGreaterThan(0);
    expect(await eve.run(() => saveSource("s1", mine, { name: "Our shop", url_env: "SOURCE_MINE_URL", mapping }))).toEqual({ ok: true, id: mine });
    expect(await kim.run(() => deleteSource("s1", mine))).toMatchObject({ ok: true }); const before = knocks;
    for (const work of tries("SOURCE_MINE_URL")) expect(await eve.run(work)).toEqual({ ok: false, error: REFUSED }); expect(knocks).toBe(before);
  });
});

describe("the own network of an install", () => {
  const RSS = "<rss><channel><title>Minutes</title><item><title>Who leaves</title><link>https://inside.example.org/1</link><pubDate>Mon, 21 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>", INSIDE = "This address leads into your own network. Ask an admin to add it.";
  const holder = globalThis as unknown as { __frondsightOutside?: Outside }, key = { key: `ck_${"a".repeat(40)}`, secret: `cs_${"b".repeat(40)}` };
  let eve: Browser, max: Browser, kim: Browser, world: Outside;
  beforeAll(async () => { await openWorld(); world = holder.__frondsightOutside!; });
  afterAll(closeWorld);
  beforeEach(async () => {
    freshWorld(); await makeSite("s1"); await makeSite("s2");
    kim = await signedIn(await makeMember("kim@example.com")); eve = await signedIn(await makeMember("eve@example.com", "editor", undefined, ["s1"])); max = await signedIn(await makeMember("max@example.com", "editor"));
    for (const who of [kim, eve, max]) who.finishes = false;
    hosts["inside.example.org"] = () => ({ body: RSS }); hosts["blog.example.org"] = url => (url.pathname === "/feed.xml" ? { body: RSS } : url.pathname === "/page" ? { body: "<html><head><link rel='alternate' type='application/rss+xml' href='https://inside.example.org/feed.xml'></head></html>" } : { status: 302, headers: { location: "https://inside.example.org/feed.xml" } });
    strict();
  });
  /** Only the blog is somewhere on the internet. Every other name leads to a machine beside this one, and is answered for only when somebody asks without looking where it leads. */
  function strict() { holder.__frondsightOutside = { ...world, instead: url => (url.host === "blog.example.org" ? world.instead!(url) : undefined), find: async () => ["93.184.216.34", "10.0.0.7"], open: () => { throw new Error("It was called"); } }; }
  const open = () => { holder.__frondsightOutside = world; };
  const follow = (who: Browser, url: string) => who.run(() => addNoteSource("s1", "feed", { url, as: "mention" })), feeds = () => sql("select settings, error, ok_at is not null as ok from frondsight.note_sources order by created_at");
  const round = async () => { const [chore] = noteChores; await sql("update frondsight.note_sources set asked_at = null"); await chore.run((await siteById("s1", true))!, { state: {}, now: new Date(), signal: AbortSignal.timeout(20_000) }); };

  it("is not looked at through a feed that an editor names, however it leads there", async () => {
    for (const who of [eve, max]) for (const url of ["https://inside.example.org/feed.xml", "https://10.0.0.7/feed.xml", "https://blog.example.org/on", "https://blog.example.org/page"]) {
      expect(await who.run(() => lookAtFeed("s1", url)), url).toEqual({ ok: false, error: INSIDE }); expect(await follow(who, url), url).toEqual({ ok: false, error: INSIDE });
    }
    // Without https nobody could say whether the other side is who it says it is.
    expect(await eve.run(() => lookAtFeed("s1", "http://127.0.0.1:5432/"))).toMatchObject({ ok: false, error: expect.stringContaining("https://") });
    expect(called.filter(address => address.includes("inside"))).toEqual([]); expect(await feeds()).toEqual([]);
    expect(await eve.run(() => lookAtFeed("s1", "https://blog.example.org/feed.xml"))).toMatchObject({ ok: true, title: "Minutes" }); expect(await follow(eve, "https://blog.example.org/feed.xml")).toMatchObject({ ok: true });
  });
  it("is not looked at later either, when a name leads there one day", async () => {
    open(); expect(await follow(eve, "https://inside.example.org/feed.xml")).toMatchObject({ ok: true }); expect(await follow(kim, "https://blog.example.org/feed.xml")).toMatchObject({ ok: true }); strict(); called.length = 0;
    await round(); expect(called).toEqual(["https://blog.example.org/feed.xml"]); expect((await feeds()).map(({ settings, error, ok }) => [settings.url, error, ok])).toEqual([["https://inside.example.org/feed.xml", INSIDE, false], ["https://blog.example.org/feed.xml", null, true]]);
    // An admin adds the same address, and it is asked like every other of theirs. Nobody else can do that for them.
    open(); expect(await follow(max, "https://inside.example.org/feed.xml")).toEqual({ ok: false, error: "This feed is followed already." }); expect(await follow(kim, "https://inside.example.org/feed.xml")).toMatchObject({ ok: true }); expect(await follow(kim, "https://inside.example.org/feed.xml")).toEqual({ ok: false, error: "This feed is followed already." });
    await round(); expect((await feeds()).map(({ settings, error, ok }) => [settings, error, ok])).toEqual([[{ url: "https://inside.example.org/feed.xml", as: "mention", name: "Minutes" }, null, true], [{ url: "https://blog.example.org/feed.xml", as: "mention", name: "Minutes" }, null, true]]);
  });
  it("is not looked at by testing the way through a site, whatever an editor calls the address of theirs", async () => {
    let knocks = 0; const beside = createServer(socket => { knocks++; socket.destroy(); }); await new Promise<void>(done => { beside.listen(0, "127.0.0.1", done); });
    const at = (who: Browser, address: string) => who.run(() => testPath("s1", "nginx", address)), here = `http://127.0.0.1:${(beside.address() as AddressInfo).port}`, refused = (text: string) => ({ ok: true, tried: { tone: "danger", title: "Your site could not be asked", text } });
    try {
      for (const who of [eve, max]) {
        // The last one is on the internet, and leads on.
        for (const address of ["inside.example.org", "https://10.0.0.7", "blog.example.org"]) expect(await at(who, address), address).toMatchObject(refused("This address leads into your own network, so only an admin can test it."));
        expect(await at(who, here)).toMatchObject(refused("This is not an address that can be called. It has to begin with https://.")); expect(await at(who, here.replace("http:", "https:"))).toMatchObject(refused(expect.stringMatching(/^Leave out the :\d+\./)));
      }
      expect(knocks).toBe(0); expect(called.filter(address => address.includes("inside"))).toEqual([]);
      expect(await at(kim, here)).toMatchObject({ ok: true, tried: { steps: [{ asked: `GET ${here}/stats/f.js` }] } }); expect(knocks).toBe(1);
    } finally { await new Promise(done => { beside.close(done); }); }
  });
  it("is not asked for payments because an editor says that a shop is there", async () => {
    for (const who of [eve, max]) expect(await who.run(() => linkProvider("s1", "woocommerce", form({ shop: "https://inside.example.org/shop", ...key })))).toEqual({ ok: false, error: INSIDE });
    // Twice in one form: the one that is looked at is the one that is called.
    const twice = form({ shop: "https://blog.example.org", ...key }); twice.append("shop", "https://inside.example.org"); expect(await eve.run(() => linkProvider("s1", "woocommerce", twice))).toEqual({ ok: false, error: INSIDE });
    // Nor for a key that an editor has made.
    const { connectPayments } = await import("../lib/reports/payments.ts"), site = (await siteById("s1"))!; for (const role of ["editor", undefined] as const) await expect(connectPayments.run(site, { provider: "woocommerce", shop: "https://inside.example.org/shop", ...key }, { kind: "key", id: "1", name: "Server" }, { dry: true, may: role && (right => can(role, right)) })).rejects.toThrow(INSIDE);
    expect(called).toEqual([]); open();
    const asked = await kim.run(() => linkProvider("s1", "woocommerce", form({ shop: "https://inside.example.org/shop", ...key }))); expect(asked).toMatchObject({ ok: false, error: expect.not.stringContaining("network") }); expect(called[0]).toContain("https://inside.example.org/shop/wp-json/wc/v3/orders");
  });
});

describe("the Google account of whoever connected Search Console", () => {
  const SECRET = ["GOCSPX", "made-up-for-tests"].join("-"), CLIENT = "1234-abc.apps.example", ROBOT = "frondsight@example-project.iam.gserviceaccount.com", WHOLE = "sc-domain:agency.test", OTHER = "sc-domain:other-customer.test";
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const holder = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightKept?: unknown; __frondsightGoogle?: unknown }, day = (before: number) => new Date(Date.now() - before * 86_400_000).toISOString().slice(0, 10);
  const hit = (term: string, page: string): Hit => ({ day: day(6), term, page, country: "swe", device: "DESKTOP", clicks: 4, shown: 40, position: 3 }), sees = (...urls: string[]) => urls.map(siteUrl => ({ siteUrl, permissionLevel: "siteOwner" }));
  let google: FakeGoogle, ann: Browser, eve: Browser, max: Browser, kim: Browser, vic: Browser, annId: string;
  beforeAll(async () => { google = await fakeGoogle(); });
  afterAll(() => google.close());
  beforeEach(async () => {
    delete holder.__frondsightKept; delete holder.__frondsightGoogle; holder.__frondsightOutside = { instead: url => (/(^|\.)googleapis\.com$/.test(url.hostname) ? `http://127.0.0.1:${google.port}` : undefined), wait: async () => {} };
    Object.assign(process.env, { PUBLIC_URL: "https://stats.example.com", GOOGLE_SEARCH_CLIENT_ID: CLIENT, GOOGLE_SEARCH_CLIENT_SECRET: SECRET }); google.counted = day(3); google.asked.length = 0;
    google.clients.set(CLIENT, { secret: SECRET, back: "https://stats.example.com/api/google/search/callback" }); google.keys.set(ROBOT, { key: createPublicKey(pair.publicKey), id: "0a1b2c" });
    for (const account of ["ann", ROBOT]) google.accounts.set(account, sees(WHOLE, OTHER));
    google.hits.set(WHOLE, [hit("shop hours", "https://shop.agency.test/hours"), hit("secret plan", "https://secret.agency.test/plan")]); google.hits.set(OTHER, [hit("strange brand", "https://other-customer.test/")]); google.hits.set("https://secret.agency.test/", [hit("secret plan", "https://secret.agency.test/plan")]);
    await makeSite("s1", { hostnames: ["shop.agency.test"] }); await makeSite("s2", { hostnames: ["agency.test"] });
    kim = await signedIn(await makeMember("kim@example.com")); const member = await makeMember("ann@example.com"); annId = member.id; ann = await signedIn(member);
    eve = await signedIn(await makeMember("eve@example.com", "editor", undefined, ["s1"])); max = await signedIn(await makeMember("max@example.com", "editor")); vic = await signedIn(await makeMember("vic@example.com", "viewer"));
  });
  afterEach(() => { for (const name of ["PUBLIC_URL", "GOOGLE_SEARCH_CLIENT_ID", "GOOGLE_SEARCH_CLIENT_SECRET"]) delete process.env[name]; delete holder.__frondsightOutside; });
  const connect = async (who: Browser, site = "s1") => { const answer = await who.ask(begin, `/api/app/${site}/search/connect`, { site }); await who.run(() => back(new Request(google.agree(answer.headers.get("location")!, "ann")))); };
  const terms = async (who: Browser) => plain(await who.show(Sources, { site: "s1" }, { view: "search" }));
  /** The settings of a site are for whoever may change it, and its domains are among them. */
  const domains = async (...names: string[]) => { await sql("update frondsight.sites set hostnames = $1 where id = 's1'", [names]); forgetSite("s1"); };
  const daily = async () => searchChores.find(({ id }) => id === "search-check")!.run((await siteById("s1", true))!, { state: {}, now: new Date(), signal: AbortSignal.timeout(20_000) });
  const everybody = () => Object.entries({ ann, kim, max, eve, vic }), LEFT = "The terms of secret.agency.test are left out, because it was added after";

  it("is read for the domains that the site had when they connected it, whatever becomes of its settings", async () => {
    await connect(ann); const look = async (about: string) => { for (const [name, who] of everybody()) { const seen = await terms(who); expect(seen, `${name}, ${about}`).toContain("shop hours"); expect(seen, `${name}, ${about}`).not.toContain("secret plan"); } };
    await look("as it was connected"); for (const [name, who] of everybody()) expect(await terms(who), name).not.toContain("left out");
    expect(await eve.run(() => acceptHost("s1", "secret.agency.test"))).toEqual({ ok: true }); await look("with one more domain");
    // Asking Google again, choosing the same once more and the look of every day do not widen it either.
    for (const who of [eve, max, kim]) { expect(await who.run(() => checkSearchNow("s1"))).toEqual({ ok: true }); expect(await who.run(() => chooseSearch("s1", WHOLE))).toEqual({ ok: true }); }
    await daily(); await look("after everybody tried");
    // Without a domain of its own below that of the account, the whole account would stand here.
    for (const names of [["secret.agency.test"], ["agency.test"], ["elsewhere.test"], []]) { await domains(...names); await look(`with ${names}`); await eve.run(() => checkSearchNow("s1")); await daily(); await look(`with ${names}, asked again`); }
    const patterns = google.asked.flatMap(({ body }) => (body?.dimensions ? [JSON.stringify(body.dimensionFilterGroups ?? null)] : [])); expect(patterns.length).toBeGreaterThan(0); for (const pattern of patterns) { expect(pattern).toContain("shop"); expect(pattern).not.toContain("secret"); }
    // What is below a domain that they agreed to is part of it, and can stand alone.
    google.hits.get(WHOLE)!.push(hit("european hours", "https://eu.shop.agency.test/hours")); await domains("eu.shop.agency.test"); const less = await terms(eve); expect(less).toContain("european hours"); expect(less).not.toContain("shop hours"); expect(less).not.toContain("left out");
  });
  it("is not kept when somebody took them out while Google was asked", async () => {
    const answer = await ann.ask(begin, "/api/app/s1/search/connect", { site: "s1" }), home = "frondsight.workspaces where id = (select workspace_id from frondsight.sites where id = 's1')", kept = async () => (await sql("select site_id from frondsight.outside")).length;
    let led: string | null = ""; expect(await whileItWaits(async () => { led = (await ann.run(() => back(new Request(google.agree(answer.headers.get("location")!, "ann"))))).headers.get("location"); }, home, `delete from frondsight.workspace_members where member_id = '${annId}'`)).toBe("done"); expect(led).toBe("/"); expect(await kept()).toBe(0);
    expect(await whileItWaits(async () => { const said = await max.run(() => connectSearchWithKey("s1", JSON.stringify({ type: "service_account", client_email: ROBOT, private_key: pair.privateKey, private_key_id: "0a1b2c", token_uri: "https://oauth2.googleapis.com/token" }))); if (!said.ok) throw new Error(said.error); }, home, "update frondsight.workspace_members set role = 'viewer' where member_id = (select id from frondsight.members where email = 'max@example.com')")).toContain("Only an editor or an admin can do this."); expect(await kept()).toBe(0);
  });
  it("ends at the sites that they lose, and nowhere else", async () => {
    const home = (await siteById("s1"))!.workspace_id, now = (role: string, ...sites: string[]) => kim.run(() => changeMember(home, annId, { role: role as "editor", sites }, [])), at = async () => (await sql("select o.site_id, split_part(m.email, '@', 1) as by from frondsight.outside o join frondsight.members m on m.id = o.created_by order by 1")).map(row => `${row.site_id} ${row.by}`);
    for (const site of ["s1", "s2"]) await connect(ann, site); expect(await now("editor", "s1", "s2")).toMatchObject({ ok: true }); expect(await at()).toEqual(["s1 ann", "s2 ann"]);
    expect(await now("editor", "s1")).toMatchObject({ ok: true }); expect(await at()).toEqual(["s1 ann"]); expect(await terms(vic)).toContain("shop hours");
    // What somebody else connected there has nothing to do with them.
    await connect(max, "s1"); await now("editor", "s2"); expect(await at()).toEqual(["s1 max"]);
  });
  it("takes a domain in that came later when they say so, and nobody else can", async () => {
    // One that is there before they connect is named to them.
    const before = async (...names: string[]) => { await domains(...names); return terms(ann); }; expect(await before("shop.agency.test", "secret.agency.test")).toContain("Everybody who sees this site will see the search terms of shop.agency.test and secret.agency.test."); expect(await before()).toContain("Everybody who sees this site will see these search terms."); expect(await before("shop.agency.test")).toContain("the search terms of shop.agency.test.");
    await connect(ann); await eve.run(() => acceptHost("s1", "secret.agency.test"));
    const mine = await terms(ann); expect(mine).toContain(`${LEFT} you connected Search Console.`); expect(mine).toContain("Take it in");
    for (const who of [eve, max, kim]) { const seen = await terms(who); expect(seen).toContain(`${LEFT} ann@example.com connected Search Console.`); expect(seen).toContain("They can take it in. Or disconnect Search Console, and connect it with an account of your own."); expect(seen).not.toContain("Take it in"); expect(await who.run(() => takeInSearch("s1", ["secret.agency.test"]))).toMatchObject({ ok: false, error: expect.stringContaining("Only whoever connected") }); }
    const looks = await terms(vic); expect(looks).toContain("The terms of secret.agency.test are not in these numbers, because this domain was added after Search Console was connected."); for (const word of ["ann@example.com", "take it in"]) expect(looks).not.toContain(word);
    // One that came while they looked is not taken in with it, and neither is one that the site does not have.
    await eve.run(() => acceptHost("s1", "more.agency.test")); expect(await ann.run(() => takeInSearch("s1", ["secret.agency.test", "never.agency.test"]))).toEqual({ ok: true });
    expect(await sql("select settings -> 'hosts' as hosts from frondsight.outside")).toEqual([{ hosts: ["shop.agency.test", "secret.agency.test"] }]); expect(await terms(ann)).toContain("The terms of more.agency.test are left out"); await domains("shop.agency.test", "secret.agency.test");
    for (const [name, who] of everybody()) { const seen = await terms(who); expect(seen, name).toContain("shop hours"); expect(seen, name).toContain("secret plan"); expect(seen, name).not.toMatch(/left out|not in these numbers/); }
  });
  it("names the other websites in it to nobody else, and lets nobody else choose them", async () => {
    await connect(ann); for (const host of ["other-customer.test", "secret.agency.test", "test"]) expect(await eve.run(() => acceptHost("s1", host))).toEqual({ ok: true });
    google.accounts.set("ann", sees(WHOLE, OTHER, "https://secret.agency.test/")); const list = async (who: Browser) => (await who.run(() => searchChoices("s1"))).choices.map(({ siteUrl }: { siteUrl: string }) => siteUrl).sort();
    for (const who of [eve, max, kim]) { expect(await list(who)).toEqual([WHOLE]); for (const other of [OTHER, "https://secret.agency.test/"]) expect(await who.run(() => chooseSearch("s1", other))).toMatchObject({ ok: false }); expect(await terms(who)).toContain("shop hours"); }
    expect(await list(ann)).toEqual(["https://secret.agency.test/", WHOLE, OTHER].sort());
    expect(await ann.run(() => chooseSearch("s1", OTHER))).toEqual({ ok: true }); expect(await terms(eve)).toContain("strange brand");
    // It does not move on to another of theirs by itself either, when the one that was chosen is gone.
    await connect(ann); expect(await ann.run(() => chooseSearch("s1", WHOLE))).toEqual({ ok: true }); await sql("update frondsight.outside set settings = settings || '{\"hosts\": [\"shop.agency.test\"]}'"); google.accounts.set("ann", sees(OTHER, "https://secret.agency.test/"));
    for (const who of [eve, kim]) { await who.run(() => checkSearchNow("s1")); expect(await sql("select settings ->> 'property' as property from frondsight.outside")).toEqual([{ property: null }]); expect(await terms(who)).toContain("Choose which property of Search Console belongs to this site."); }
  });
  it("does not let a domain in because whoever connected it chooses a property", async () => {
    await connect(ann); await eve.run(() => acceptHost("s1", "secret.agency.test")); const agreed = async () => (await sql("select settings -> 'hosts' as hosts from frondsight.outside"))[0].hosts;
    // Away to another one and back again.
    for (const url of [OTHER, WHOLE]) expect(await ann.run(() => chooseSearch("s1", url))).toEqual({ ok: true }); expect(await terms(eve)).not.toContain("secret plan"); expect(await terms(ann)).toContain(LEFT); expect(await agreed()).toEqual(["shop.agency.test", "other-customer.test"]);
    // Nor because they connect it once more, when the permission has run out. The button for that says nothing about domains.
    await connect(ann); expect(await terms(ann)).toContain(LEFT); expect(await terms(eve)).not.toContain("secret plan"); expect(await agreed()).toEqual(["shop.agency.test", "other-customer.test"]);
    // Nor after somebody took away every domain that has to do with it. The whole property would stand there.
    await domains("elsewhere.test"); await connect(ann); for (const [name, who] of everybody()) { const seen = await terms(who); expect(seen, name).toContain("shop hours"); expect(seen, name).not.toContain("secret plan"); }
    // A site that had the wrong domain when it was connected: what they choose then counts, and no more than that.
    await ann.run(() => endSearchConsole("s1")); await domains("typo.test"); await connect(ann); expect(await terms(ann)).toContain("Choose which property"); await domains("shop.agency.test"); expect(await ann.run(() => chooseSearch("s1", WHOLE))).toEqual({ ok: true }); expect(await terms(eve)).toContain("shop hours");
    await eve.run(() => acceptHost("s1", "secret.agency.test")); expect(await terms(eve)).not.toContain("secret plan"); expect(await agreed()).toEqual(["typo.test", "shop.agency.test"]);
  });
  it("is not opened by a domain that half the world stands below", async () => {
    const list = async (who: Browser) => (await who.run(() => searchChoices("s1"))).choices.map(({ siteUrl }: { siteUrl: string }) => siteUrl).sort();
    // It was there already when they connected it, so it is one of those that they agreed to.
    await eve.run(() => acceptHost("s1", "test")); await connect(ann); for (const who of [eve, max, kim]) { expect(await list(who)).toEqual([WHOLE]); expect(await who.run(() => chooseSearch("s1", OTHER))).toMatchObject({ ok: false }); }
    await domains("test"); await connect(ann); for (const [name, who] of everybody()) { const seen = await terms(who); expect(seen, name).toContain("shop hours"); expect(seen, name).not.toContain("secret plan"); }
    await ann.run(() => endSearchConsole("s1")); await connect(ann); expect(await list(eve)).toEqual([]); expect(await terms(eve)).toContain("Choose which property");
    // What stands under a domain of the site is theirs to choose, and an address with a path on it is not somebody else's.
    google.accounts.set("ann", sees(WHOLE, OTHER, "https://shop.agency.test/en/")); await ann.run(() => endSearchConsole("s1")); await domains("shop.agency.test"); await connect(ann); expect(await list(eve)).toEqual(["https://shop.agency.test/en/", WHOLE]);
  });
  it("counts for a key as well, and somebody new connects anew when whoever brought it is gone", async () => {
    const key = JSON.stringify({ type: "service_account", project_id: "example-project", private_key_id: "0a1b2c", private_key: pair.privateKey, client_email: ROBOT, client_id: "1" });
    expect(await ann.run(() => connectSearchWithKey("s1", key))).toEqual({ ok: true }); expect(await terms(eve)).toContain("Connected by ann@example.com with a key."); await eve.run(() => acceptHost("s1", "secret.agency.test")); expect(await terms(eve)).not.toContain("secret plan");
    await sql("delete from frondsight.members where id = $1", [annId]); const seen = await terms(eve); expect(seen).toContain(`${LEFT} Search Console was connected. Disconnect Search Console and connect it once more to take it in.`); expect(seen).toContain("Connected with a key."); expect(await eve.run(() => searchChoices("s1"))).toMatchObject({ choices: [{ siteUrl: WHOLE }] });
    expect(await max.run(() => connectSearchWithKey("s1", key))).toEqual({ ok: true }); expect(await terms(eve)).toContain("secret plan");
  });
  it("is held to the domains of today when it was connected before anybody wrote them down", async () => {
    await connect(ann); await sql("update frondsight.outside set settings = settings - 'hosts'"); expect(await terms(eve)).toContain("shop hours"); await eve.run(() => checkSearchNow("s1"));
    expect(await sql("select settings -> 'hosts' as hosts from frondsight.outside")).toEqual([{ hosts: ["shop.agency.test"] }]); await eve.run(() => acceptHost("s1", "secret.agency.test")); expect(await terms(eve)).not.toContain("secret plan");
  });
  it("tells whether another site stands on it to nobody but them", async () => {
    const end = async (who: Browser) => { const { ok, told } = await who.run(() => endSearchConsole("s1")); expect(ok).toBe(true); return told as string; }, said: string[] = [];
    for (const who of [eve, max, kim]) { await connect(ann); said.push(await end(who)); await connect(ann); await connect(ann, "s2"); said.push(await end(who)); expect(await sql("select site_id from frondsight.outside")).toEqual([{ site_id: "s2" }]); await ann.run(() => endSearchConsole("s2")); }
    expect(new Set(said)).toEqual(new Set(["The terms of this site are deleted. The permission at Google ends as well, unless whoever gave it uses it for another site."]));
    await connect(ann); await connect(ann, "s2"); expect(await end(ann)).toContain("because another site uses it"); await ann.run(() => endSearchConsole("s2")); await connect(ann); expect(await end(ann)).toContain("Google is told in a moment");
  });
  it("is cut by plain rules", () => {
    const cut = (now: string[], agreed: string[], siteUrl = WHOLE) => { const { hosts, narrowed, later } = readOf(siteUrl, now, agreed); return [hosts, narrowed, later]; };
    expect(cut(["shop.agency.test"], ["shop.agency.test"])).toEqual([["shop.agency.test"], true, []]);
    expect(cut(["shop.agency.test", "blog.agency.test", "elsewhere.test"], ["shop.agency.test"])).toEqual([["shop.agency.test"], true, ["blog.agency.test"]]);
    expect(cut(["agency.test"], ["shop.agency.test"])).toEqual([["shop.agency.test"], true, ["agency.test"]]);
    expect(cut(["notshop.agency.test"], ["shop.agency.test"])).toEqual([["shop.agency.test"], true, ["notshop.agency.test"]]);
    expect(cut([], ["shop.agency.test", "blog.agency.test"])).toEqual([["shop.agency.test", "blog.agency.test"], true, []]);
    expect(cut(["blog.agency.test"], ["shop.agency.test", "blog.agency.test"])).toEqual([["blog.agency.test"], true, []]);
    // Whoever agreed to all of it agreed to every part of it.
    for (const agreed of [["agency.test"], [], ["elsewhere.test"]]) { expect(cut(["shop.agency.test"], agreed)).toEqual([["shop.agency.test"], true, []]); expect(cut(["agency.test", "shop.agency.test"], agreed)).toEqual([["agency.test"], false, []]); }
    expect(cut(["anything.test"], ["shop.agency.test"], "https://www.agency.test/")).toEqual([["agency.test"], false, []]);
  });
});

describe("the ad accounts behind a token of Meta", () => {
  const TOKEN = ["EAAB", "made-up-token-for-tests"].join(""), REFUSED = "Only whoever connected Meta, or an editor or an admin who is in for every site, can choose the ad accounts. Ask kim@example.com.", ON_PAGE = REFUSED.replace(/\.$/, " .");
  const holder = globalThis as unknown as { __frondsightOutside?: Outside };
  let meta: FakeMeta, ivy: Browser, eve: Browser, max: Browser, kim: Browser;
  beforeAll(async () => { meta = await fakeMeta(); });
  afterAll(() => meta.close());
  beforeEach(async () => {
    given.length = 0; holder.__frondsightOutside = { instead: url => (url.hostname === "graph.facebook.com" ? `http://127.0.0.1:${meta.port}` : undefined), wait: async () => {} };
    for (const [id, name] of [["11111", "Acme"], ["22222", "Strange customer"], ["33333", "Another strange one"]]) meta.accounts.set(id, { name, currency: "EUR", zone: "UTC", ran: [] }); meta.tokens.set(TOKEN, ["11111", "22222", "33333"]);
    await makeSite("s1"); await makeSite("s2"); kim = await signedIn(await makeMember("kim@example.com")); max = await signedIn(await makeMember("max@example.com", "editor"));
    ivy = await signedIn(await makeMember("ivy@example.com", "editor", undefined, ["s1"])); eve = await signedIn(await makeMember("eve@example.com", "editor", undefined, ["s1"]));
    expect(await ivy.run(() => connectMetaAds("s1", TOKEN, "never"))).toEqual({ ok: true });
  });
  afterEach(() => { delete holder.__frondsightOutside; });
  /** What the page gives to the browser of somebody, and what stands there when they open it. */
  const costs = async (who: Browser) => {
    given.length = 0; await who.show(Sources, { site: "s1" }, { view: "spend" }); const parts: { row: MetaRow }[] = [], find = (value: any): void => { if (Array.isArray(value)) value.forEach(find); else if (value?.props) { if (value.props.row?.accounts) parts.push(value.props); find(value.props.children); } }; for (const [, props] of given as [string, any][]) find(props.children);
    expect(parts).toHaveLength(1); return { sent: JSON.stringify(parts[0].row), seen: plain(await who.show(() => createElement(Providers, { service: { hosted: false, support: undefined }, children: createElement(MetaAds, parts[0] as any) } as any))) };
  };

  it("are named and chosen by whoever connected it, and by somebody who is in for every site", async () => {
    for (const who of [ivy, max, kim]) { const { sent, seen } = await costs(who); for (const name of ["Acme", "Strange customer", "Another strange one"]) { expect(sent).toContain(name); expect(seen).toContain(name); } expect(seen).toContain("Save accounts"); expect(seen).toContain("Choose the ad accounts to read."); }
    const before = await costs(eve); expect(before.sent).not.toMatch(/trange|Acme|\d{5}/); expect(before.seen).toContain("No ad account is chosen yet, so no costs come."); expect(before.seen).toContain(ON_PAGE); for (const word of ["Save accounts", "Choose the ad accounts to read."]) expect(before.seen).not.toContain(word);
    for (const ids of [["22222"], ["99999"], []]) expect(await eve.run(() => chooseMetaAds("s1", ids, false))).toEqual({ ok: false, error: REFUSED }); expect((await metaState("s1")).problem?.why).toBe("choose");
    expect(await ivy.run(() => chooseMetaAds("s1", ["11111"], false))).toEqual({ ok: true });
    const after = await costs(eve); expect(after.sent).toContain("Acme"); expect(after.sent).not.toMatch(/trange|22222|33333/); expect(after.seen).toContain("Acme"); expect(after.seen).toContain(ON_PAGE); expect(after.seen).not.toContain("Save accounts");
    // Whoever is asked without saying for whom hears no more than that either.
    expect((await metaState("s1")).accounts.map(({ name }) => name)).toEqual(["Acme"]);
    for (const who of [max, kim]) expect(await who.run(() => chooseMetaAds("s1", ["11111", "22222"], false))).toEqual({ ok: true }); expect((await costs(eve)).sent).not.toContain("33333");
  });
  it("leave everything else to whoever may connect, and a token of their own is theirs", async () => {
    await ivy.run(() => chooseMetaAds("s1", ["11111"], false)); expect(await eve.run(() => readMetaAds("s1", ""))).toEqual({ ok: true }); const { seen } = await costs(eve); for (const word of ["Read again now", "New token", "Disconnect"]) expect(seen).toContain(word);
    const HERS = ["EAAB", "another-made-up-token"].join(""); meta.accounts.set("44444", { name: "Eve's own", currency: "EUR", zone: "UTC", ran: [] }); meta.tokens.set(HERS, ["11111", "44444"]);
    expect(await eve.run(() => connectMetaAds("s1", HERS, "never"))).toEqual({ ok: true }); expect((await costs(eve)).sent).toContain("Eve's own"); expect(await eve.run(() => chooseMetaAds("s1", ["44444"], false))).toEqual({ ok: true });
    const other = await costs(ivy); expect(other.sent).toContain("Eve's own"); expect(other.sent).not.toContain("Acme"); expect(await ivy.run(() => chooseMetaAds("s1", ["11111"], false))).toEqual({ ok: false, error: REFUSED });
    expect(await ivy.run(() => endMetaAds("s1", false))).toMatchObject({ ok: true });
  });
});
