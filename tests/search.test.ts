import { createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { ANSWERS, fakeGoogle, type FakeGoogle, type Hit } from "./fake-google.ts";
import { openMailbox } from "./mailbox.ts";
import { searchChores, searchTrouble } from "../lib/chores/search.ts";
import { pool, tx } from "../lib/core/db.ts";
import type { Outside } from "../lib/core/outside.ts";
import { decrypt, encrypt } from "../lib/core/secret.ts";
import { classify } from "../lib/ingest/channel.ts";
import type { Filters } from "../lib/query/filters.ts";
import { resolveRange, type RangeInput } from "../lib/query/range.ts";
import { dropOldAnswers, LINES } from "../lib/search/answers.ts";
import { beginSignIn, checkSearch, connectionOf, connectSearchKey, disconnectSearch, endSearch, finishSignIn, mayShow, openSearch, returnAddress, revokePending, searchProperties, searchState, setDoors, setProperty, type Who } from "../lib/search/connection.ts";
import { COUNTRIES } from "../lib/search/countries.ts";
import { askable } from "../lib/search/filters.ts";
import { googleDay, inTurn, readServiceKey, SearchProblem } from "../lib/search/google.ts";
import { chooseProperty, pagesPattern, propertyOf, textPattern, usable, wholeSite } from "../lib/search/property.ts";
import { addUpLines, guessFor, searchReport, type SearchAsk } from "../lib/search/terms.ts";
import { fromGoogle, searchWorth, shareOut, withWorth } from "../lib/search/worth.ts";
import { sendDue } from "../lib/alerts/due.ts";
import { siteById, type Site } from "../lib/core/sites.ts";

const world = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightKept?: unknown; __frondsightGoogle?: unknown };
const CLIENT = "1234-abc.apps.example", SECRET = ["GOCSPX", "made-up-for-tests"].join("-"), BACK = "https://stats.example.com/api/google/search/callback", DOMAIN = "sc-domain:example.com";
const NOW = new Date("2026-12-23T12:00:00Z"), pair = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const ROBOT = "frondsight@example-project.iam.gserviceaccount.com", keyFile = (over: object = {}) => JSON.stringify({ type: "service_account", project_id: "example-project", private_key_id: "0a1b2c", private_key: pair.privateKey, client_email: ROBOT, client_id: "1", token_uri: "https://evil.example.net/token", ...over });

let google: FakeGoogle, site: Site, jo: Who, joId: string, undo: () => void;
beforeAll(async () => { google = await fakeGoogle(); });
afterAll(async () => { await google.close(); await stop(); });
beforeEach(async () => {
  await reset();
  delete world.__frondsightKept; delete world.__frondsightGoogle;
  world.__frondsightOutside = { instead: url => (/(^|\.)googleapis\.com$/.test(url.hostname) ? `http://127.0.0.1:${google.port}` : undefined), wait: async () => {} };
  Object.assign(process.env, { PUBLIC_URL: "https://stats.example.com", GOOGLE_SEARCH_CLIENT_ID: CLIENT, GOOGLE_SEARCH_CLIENT_SECRET: SECRET });
  for (const list of [google.accounts, google.hits, google.codes, google.refresh, google.access, google.keys, google.clients, google.agents] as { clear(): void }[]) list.clear();
  for (const list of [google.asked, google.tokens, google.revoked, google.instead]) list.length = 0;
  Object.assign(google, { counted: "2026-12-20", days: null, most: 0 });
  google.clients.set(CLIENT, { secret: SECRET, back: BACK });
  google.accounts.set("jo", [{ siteUrl: DOMAIN, permissionLevel: "siteOwner" }, { siteUrl: "https://other-customer.test/", permissionLevel: "siteFullUser" }]);
  site = await makeSite("s1", { hostnames: ["example.com"], timezone: "Europe/Stockholm", currency: "SEK" });
  joId = (await makeMember("jo@example.com")).id; jo = { member: joId, session: "cookie of jo" };
  undo = () => {};
});
afterEach(() => { undo(); vi.restoreAllMocks(); for (const name of ["PUBLIC_URL", "GOOGLE_SEARCH_CLIENT_ID", "GOOGLE_SEARCH_CLIENT_SECRET"]) delete process.env[name]; delete world.__frondsightOutside; });

const may = async (id: string) => (id === "s1" ? site : (await import("../lib/core/sites.ts")).siteById(id, true));
/** The whole way: our link, the page of Google, and back. */
async function signIn(who = jo, account = "jo", siteId = "s1") { return finishSignIn(google.agree(await beginSignIn(siteId, who), account).searchParams, who, may); }
const DAY = 86_400_000, dayOf = (back: number) => new Date(Date.parse("2026-12-23") - back * DAY).toISOString().slice(0, 10);
const hit = (over: Partial<Hit> = {}): Hit => ({ day: "2026-12-10", term: "acme pricing", page: "https://example.com/pricing", country: "swe", device: "DESKTOP", clicks: 1, shown: 10, position: 3, ...over });
const report = (options: SearchAsk = {}, input: RangeInput = { range: "30d" }) => searchReport(site, resolveRange(input, site.timezone, NOW), { now: NOW, ...options });
const why = (work: Promise<unknown>) => work.then(() => "worked", error => { if (!(error instanceof SearchProblem)) throw error; return error.why; });
/** Lets the time pass for what the database keeps. */
const age = (table: "outside_answers" | "leases", minutes: number) => sql(`update frondsight.${table} set ${table === "leases" ? "until = until" : "at = at"} - ${minutes} * interval '1 minute'`);
const ready = () => sql("update frondsight.outside set settings = settings - 'wait'");
const everything = async () => JSON.stringify([await sql("select * from frondsight.outside"), await sql("select * from frondsight.outside_answers"), await sql("select * from frondsight.chores"), await sql("select * from frondsight.leases")]);

describe("which property belongs to a site", () => {
  const listed = usable({ siteEntry: [{ siteUrl: DOMAIN, permissionLevel: "siteOwner" }, { siteUrl: "https://www.example.com/", permissionLevel: "siteFullUser" }, { siteUrl: "https://shop.example.com/", permissionLevel: "siteRestrictedUser" }, { siteUrl: "http://example.org/", permissionLevel: "siteUnverifiedUser" }, { siteUrl: "sc-creator-profile:tiktok.com/user/xyz", permissionLevel: "siteOwner" }] });
  it("takes the one that covers the site, and names the hosts when it covers more", () => {
    expect(listed).toEqual([DOMAIN, "https://www.example.com/", "https://shop.example.com/"]);
    expect(chooseProperty(listed, ["example.com"])).toEqual({ siteUrl: DOMAIN, hosts: ["example.com"], narrowed: false });
    expect(chooseProperty(listed, ["shop.example.com"])).toEqual({ siteUrl: "https://shop.example.com/", hosts: ["shop.example.com"], narrowed: false });
    expect(chooseProperty(listed, ["app.example.com"])).toEqual({ siteUrl: DOMAIN, hosts: ["app.example.com"], narrowed: true });
    expect(chooseProperty(listed, ["app.example.com", "help.example.com"])!.hosts).toEqual(["app.example.com", "help.example.com"]);
    expect(chooseProperty(["http://example.com/", "https://www.example.com/", "https://example.com/blog/"], ["example.com"])!.siteUrl).toBe("https://www.example.com/");
    expect([chooseProperty(listed, ["example.org"]), chooseProperty(listed, ["notexample.com"]), chooseProperty(listed, []), chooseProperty([], ["example.com"])]).toEqual([null, null, null, null]);
    // A second name of the site is good enough.
    expect(chooseProperty(listed, ["example.net", "shop.example.com"])!.siteUrl).toBe("https://shop.example.com/");
  });
  it("reads a list with half of what belongs in it", () => {
    for (const answer of [null, {}, [], "text", { siteEntry: null }, { siteEntry: {} }]) expect(usable(answer)).toEqual([]);
    expect(usable({ siteEntry: [null, 3, {}, { siteUrl: 5 }, { siteUrl: "javascript:alert(1)" }, { siteUrl: "https://" }, { siteUrl: "sc-domain:a b" }, { siteUrl: "https://a.test/" }] })).toEqual(["https://a.test/"]);
  });
  it("writes patterns that match a page as it is kept here, and no other", () => {
    const fits = (paths: string[], hosts = ["example.com"]) => { const regex = new RegExp(pagesPattern(hosts, paths), "u"); return (address: string) => regex.test(address); };
    const start = "^https?://([^/]+\\.)?example\\.com(:\\d+)?/";
    expect(wholeSite(["example.com"])).toBe(start);
    expect(pagesPattern(["example.com"], ["/"])).toBe(`${start}([?#].*)?$`); expect(pagesPattern(["example.com"], ["/orders/:id"])).toBe(`${start}orders/[^/?#]+/?([?#].*)?$`);
    expect(["https://example.com/blog", "https://www.example.com/blog/", "http://example.com:8080/blog?page=2"].map(fits(["/blog"]))).toEqual([true, true, true]);
    expect(["https://example.com/blog/post", "https://example.com/blogs", "https://notexample.com/blog", "https://example.com.evil.test/blog"].map(fits(["/blog"]))).toEqual([false, false, false, false]);
    expect(["https://example.com/blogg/r%C3%A4ksm%C3%B6rg%C3%A5s", "https://example.com/blogg/räksmörgås", "https://example.com/blogg/raksmorgas"].map(fits(["/blogg/räksmörgås"]))).toEqual([true, true, false]);
    const long = `/blog/${"a".repeat(80)}`, longest = `/${Array.from({ length: 6 }, () => "b".repeat(60)).join("/")}`.slice(0, 300);
    expect([`https://example.com${long}bcd`, `https://example.com${long}bcd/more`, `https://example.com/blog/${"a".repeat(79)}`].map(fits([long]))).toEqual([true, false, false]);
    expect([`https://example.com${longest}and-on/and/on`, "https://example.com/b"].map(fits([longest]))).toEqual([true, false]);
    // A star stands for the page itself and everything below, like in every other filter.
    expect(["/blog", "/blog/", "/blog/a/b", "/blog?x=1", "/blogs"].map(path => fits(["/blog/*"])(`https://example.com${path}`))).toEqual([true, true, true, true, false]);
    expect(["/blog", "/blogs/a", "/a/blog"].map(path => fits(["/blog*"])(`https://example.com${path}`))).toEqual([true, true, false]);
    expect(["/", "/a/b"].map(path => fits(["/*"])(`https://example.com${path}`))).toEqual([true, true]);
    expect(["https://a.test/x", "https://www.b.test/y/", "https://c.test/x"].map(fits(["/x", "/y"], ["a.test", "b.test"]))).toEqual([true, true, false]);
    expect(["/a(b", "/a[b", "/a+b", "/100%", "/a?b"].map(path => fits([path])(`https://example.com${new URL(`http://x${path.replace(/[%?]/g, encodeURIComponent)}`).pathname}`))).toEqual([true, true, true, true, true]);
    const has = new RegExp(textPattern(["example.com"], ["Blog", "prix élevé"]).slice(4), "iu");
    expect(["https://example.com/my-BLOG/x", "https://example.com/prix%20%C3%A9lev%C3%A9", "https://example.com/?q=blog"].map(address => has.test(address))).toEqual([true, true, false]);
  });
});

describe("filters in Google's words", () => {
  const property = propertyOf(DOMAIN, ["example.com"]), ask = (filters: Filters, of = property) => askable(filters, of), one = (filters: Filters) => ask(filters).groups[0];
  it("knows pages, countries and devices, and names the rest", () => {
    expect(ask({})).toEqual({ groups: [], left: [], nothing: false });
    expect(one({ country: "DE" })).toEqual({ groupType: "and", filters: [{ dimension: "country", operator: "equals", expression: "deu" }] });
    expect(one({ country: ["DE", "AT"], device: "Mobile" })).toEqual({ groupType: "and", filters: [{ dimension: "device", operator: "equals", expression: "MOBILE" }], filterLists: [{ dimension: "country", expressions: ["aut", "deu"] }] });
    expect(one({ "country.not": ["SE", "NO"] }).filters).toEqual([{ dimension: "country", operator: "notEquals", expression: "nor" }, { dimension: "country", operator: "notEquals", expression: "swe" }]);
    expect(one({ country: "(none)" }).filters).toEqual([{ dimension: "country", operator: "equals", expression: "zzz" }]);
    expect(one({ "page.not": "/careers/*" }).filters![0]).toMatchObject({ dimension: "page", operator: "excludingRegex" });
    expect(ask({ browser: "Chrome", event: "signup", utm_campaign: "spring", channel: "Email" }).left).toEqual(expect.arrayContaining(["browser", "event", "utm_campaign", "channel"]));
    expect(COUNTRIES.size).toBe(250);
  });
  it("lets through what is true of every click it counts", () => {
    expect(ask({ channel: ["Organic search", "Referral"], referrer: "google.com", "utm_source.not": "newsletter", utm_medium: "(none)", "referrer.has": "google" })).toEqual({ groups: [], left: [], nothing: false });
    expect(ask({ "channel.not": "Organic search" }).left).toEqual(["channel"]);
  });
  it("asks nothing when nothing can be left", () => {
    expect(ask({ country: "XX" }).nothing).toBe(true); expect(ask({ device: "Desktop", "device.not": "Desktop" }).nothing).toBe(true); expect(ask({ entry: "(none)" }).nothing).toBe(true);
  });
  it("names the hosts when the property holds more than the site", () => {
    const wide = propertyOf(DOMAIN, ["app.example.com"]);
    expect(ask({}, wide).groups[0].filters).toEqual([{ dimension: "page", operator: "includingRegex", expression: wholeSite(["app.example.com"]) }]);
    expect(ask({ page: "/x" }, wide).groups[0].filters).toHaveLength(1); expect(ask({ "page.not": "/x" }, wide).groups[0].filters).toHaveLength(2);
  });
  it("does not send an expression that is too long for Google", () => { expect(ask({ page: Array.from({ length: 90 }, (_, i) => `/a-page-with-a-long-name-that-goes-on-for-a-while-and-then-for-a-little-longer/${i}`) })).toEqual({ groups: [], left: ["page"], nothing: false }); });
});

describe("signing in at Google", () => {
  it("connects a site, and keeps nothing that can be read", async () => {
    const address = new URL(await beginSignIn("s1", jo));
    expect(Object.fromEntries(address.searchParams)).toMatchObject({ client_id: CLIENT, redirect_uri: BACK, scope: "https://www.googleapis.com/auth/webmasters.readonly", access_type: "offline", code_challenge_method: "S256" });
    expect(await everything()).not.toContain(address.searchParams.get("state"));
    expect(await finishSignIn(google.agree(address.href, "jo").searchParams, jo, may)).toEqual({ siteId: "s1", why: null });
    expect(await searchState("s1")).toMatchObject({ signIn: true, connected: true, kind: "person", by: { id: joId, email: "jo@example.com" }, property: { siteUrl: DOMAIN, name: "example.com with everything below it" }, problem: null, doors: { api: false, shared: false }, until: null });
    const [token] = google.refresh.keys(), all = await everything();
    expect(all).not.toContain(token); for (const access of google.access.keys()) expect(all).not.toContain(access);
    expect(decrypt((await connectionOf("s1"))!.secret_enc)).toBe(token);
    // Google packs its answers for a program that says so, and learns nothing about who is asking.
    expect([...google.agents]).toEqual([expect.stringMatching(/^FrondSight\/\S+ \(gzip\)$/)]);
  });
  it("takes what comes back once, soon, and only from the same browser of the same person", async () => {
    const back = async () => google.agree(await beginSignIn("s1", jo), "jo").searchParams, sam: Who = { member: (await makeMember("sam@example.com")).id, session: "cookie of sam" };
    const mine = await back();
    expect(await finishSignIn(mine, sam, may)).toEqual({ siteId: null, why: "stale" });
    // Whoever tried it with the wrong browser has used it up.
    expect(await finishSignIn(mine, jo, may)).toEqual({ siteId: null, why: "stale" });
    expect((await finishSignIn(await back(), { ...jo, session: "another browser" }, may)).why).toBe("stale");
    const old = await back(); await age("leases", 16);
    expect((await finishSignIn(old, jo, may)).why).toBe("stale");
    const wrong = await back(); wrong.set("state", "x".repeat(43));
    expect((await finishSignIn(wrong, jo, may)).why).toBe("stale"); expect((await finishSignIn(new URLSearchParams({ code: "4/0abc" }), jo, may)).why).toBe("stale");
    const good = await back(), [first, second] = await Promise.all([finishSignIn(good, jo, may), finishSignIn(good, jo, may)]);
    expect([first.why, second.why].sort()).toEqual([null, "stale"].sort());
    expect(google.tokens.filter(form => form.get("grant_type") === "authorization_code")).toHaveLength(1);
  });
  it("asks once more whether this person may change the site", async () => {
    const given = google.agree(await beginSignIn("s1", jo), "jo").searchParams;
    expect(await finishSignIn(given, jo, async () => null)).toEqual({ siteId: null, why: "stale" });
    expect(await connectionOf("s1")).toBeUndefined(); expect(google.tokens).toHaveLength(0);
  });
  it("says what came of a no, of half a yes, and of a Google that does not answer", async () => {
    const state = async () => new URL(await beginSignIn("s1", jo)).searchParams.get("state")!, back = async (more: Record<string, string>) => finishSignIn(new URLSearchParams({ state: await state(), ...more }), jo, may);
    expect(await back({ error: "access_denied" })).toEqual({ siteId: "s1", why: "refused" }); expect((await back({ error: "server_error" })).why).toBe("later"); expect((await back({ code: "4/0unknown" })).why).toBe("stale"); expect((await back({})).why).toBe("stale");
    const answers: [object, string][] = [[{ body: { access_token: "a", scope: "openid" } }, "partly"], [{ body: { access_token: "a" } }, "partly"], [{ body: {} }, "later"], [{ html: "<html>Sorry</html>" }, "later"], [{ status: 502, html: "<html>Bad gateway</html>" }, "later"], [{ cut: true }, "later"], [{ status: 401, body: { error: "invalid_client" } }, "install"], [{ status: 400, body: { error: "disabled_client" } }, "install"], [{ status: 400, body: { error: "invalid_request" } }, "wrong"]];
    for (const [give, expected] of answers) { google.instead.push({ path: /token/, give }); expect((await back({ code: "4/0x" })).why, JSON.stringify(give)).toBe(expected); }
    expect(await connectionOf("s1")).toBeUndefined();
  });
  it("keeps the permission when only the list of properties does not come", async () => {
    google.instead.push(...[1, 2].map(() => ({ path: /sites$/, give: { status: 503, body: {} } })));
    expect(await signIn()).toEqual({ siteId: "s1", why: "later" });
    expect(await searchState("s1")).toMatchObject({ connected: true, property: null });
    await ready(); expect((await checkSearch(site)).property!.siteUrl).toBe(DOMAIN);
  });
  it("is offered only where Google sends people back to", async () => {
    const at = (address?: string) => { if (address) process.env.PUBLIC_URL = address; else delete process.env.PUBLIC_URL; return returnAddress(); };
    expect([at("https://stats.example.org"), at("http://localhost:3000"), at("http://127.0.0.1:3000")]).toEqual(["https://stats.example.org/api/google/search/callback", "http://localhost:3000/api/google/search/callback", "http://127.0.0.1:3000/api/google/search/callback"]);
    for (const address of [undefined, "http://stats.example.org", "https://192.168.1.5", "https://stats", "https://stats.lan", "https://stats.internal", "https://[::1]"]) expect(at(address), address).toBeNull();
    expect((await searchState("s1")).signIn).toBe(false); expect(await why(beginSignIn("s1", jo))).toBe("install");
    at("https://stats.example.com"); delete process.env.GOOGLE_SEARCH_CLIENT_SECRET;
    expect(await searchState("s1")).toMatchObject({ signIn: false, connected: false, returnAddress: BACK });
  });
  it("remembers when a permission ends that was given for a time", async () => {
    google.days = 7; await signIn();
    const { until } = await searchState("s1");
    expect(Math.round((until!.getTime() - Date.now()) / DAY)).toBe(7);
    expect(searchTrouble(await searchState("s1"), new Date())).toMatchObject({ key: `search:until:${until!.toISOString().slice(0, 10)}`, subject: "Search Console will stop soon" });
  });
});

describe("the key of a service account", () => {
  beforeEach(() => { google.keys.set(ROBOT, { key: createPublicKey(pair.publicKey), id: "0a1b2c" }); });
  it("connects, and never goes to the address in the file", async () => {
    google.accounts.set(ROBOT, [{ siteUrl: DOMAIN, permissionLevel: "siteRestrictedUser" }]);
    await connectSearchKey(site, joId, keyFile());
    expect(await searchState("s1")).toMatchObject({ connected: true, kind: "key", address: ROBOT, property: { siteUrl: DOMAIN }, problem: null });
    const all = await everything();
    expect(all).not.toContain("PRIVATE KEY"); expect(all).not.toContain(ROBOT); expect(decrypt((await connectionOf("s1"))!.secret_enc)).not.toContain("evil");
    expect(JSON.stringify(await searchState("s1"))).not.toContain("PRIVATE");
  });
  it("waits for somebody to add the address", async () => {
    await connectSearchKey(site, joId, keyFile());
    expect(await searchState("s1")).toMatchObject({ connected: true, address: ROBOT, property: null, problem: { why: "choose" } });
    google.accounts.set(ROBOT, [{ siteUrl: DOMAIN, permissionLevel: "siteRestrictedUser" }]);
    expect((await checkSearch(site)).property!.siteUrl).toBe(DOMAIN);
  });
  it("says what is wrong with something else that was pasted", async () => {
    const small = generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey.export({ type: "pkcs8", format: "pem" }), curve = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
    const wrong: [string, RegExp][] = [["", /not a key/], ["{", /not a key/], ["null", /not a key/], ['"text"', /not a key/], ["x".repeat(70_000), /too long/], ['{"web":{"client_id":"1"}}', /client for signing in/], ['{"type":"authorized_user"}', /Service accounts/], [keyFile({ client_email: "jo@example.com" }), /no address/], [keyFile({ private_key: "PRIVATE_KEY" }), /private key/], [keyFile({ private_key: small }), /private key/], [keyFile({ private_key: curve }), /private key/]];
    for (const [text, words] of wrong) { expect(() => readServiceKey(text)).toThrow(words); await expect(connectSearchKey(site, joId, text)).rejects.toThrow(words); }
    expect(await connectionOf("s1")).toBeUndefined(); expect(google.tokens).toHaveLength(0);
  });
  it("keeps no key that Google does not know, and says when one was deleted", async () => {
    expect(await why(connectSearchKey(site, joId, keyFile({ private_key_id: "gone" })))).toBe("key"); expect(await connectionOf("s1")).toBeUndefined();
    google.accounts.set(ROBOT, [{ siteUrl: DOMAIN, permissionLevel: "siteRestrictedUser" }]); await connectSearchKey(site, joId, keyFile());
    google.keys.clear(); google.access.clear(); delete world.__frondsightKept;
    expect(await why(report())).toBe("key"); expect((await searchState("s1")).problem!.text).toContain("Make a new one in Google Cloud");
  });
  it("says when it is our clock that is wrong", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * 3_600_000 });
    google.instead.push({ path: /token/, give: { status: 400, body: { error: "invalid_grant", error_description: "Invalid JWT: Token must be a short-lived token (60 minutes) and in a reasonable timeframe. Check your iat and exp values in the JWT claim." } } });
    try { expect(await why(connectSearchKey(site, joId, keyFile()))).toBe("clock"); } finally { vi.useRealTimers(); }
  });
});

describe("choosing a property", () => {
  it("shows the list of an account to the one who connected it, and to others only what belongs to the site", async () => {
    await signIn();
    const sam = (await makeMember("sam@example.com")).id;
    expect((await searchProperties(site, joId)).map(choice => [choice.siteUrl, choice.fits, choice.chosen])).toEqual([[DOMAIN, true, true], ["https://other-customer.test/", false, false]]);
    expect((await searchProperties(site, sam)).map(choice => choice.siteUrl)).toEqual([DOMAIN]);
    expect(await why(setProperty(site, sam, "https://other-customer.test/"))).toBe("denied"); expect(await why(setProperty(site, joId, "https://elsewhere.test/"))).toBe("denied");
    await setProperty(site, joId, "https://other-customer.test/");
    expect((await searchState("s1")).property!.siteUrl).toBe("https://other-customer.test/"); expect((await openSearch(site)).property).toEqual({ siteUrl: "https://other-customer.test/", hosts: ["other-customer.test"], narrowed: false });
  });
  it("keeps the one that was chosen for as long as the account sees it, and drops the answers of another", async () => {
    google.accounts.get("jo")!.push({ siteUrl: "https://www.example.com/", permissionLevel: "siteFullUser" });
    google.hits.set(DOMAIN, [hit()]); google.hits.set("https://www.example.com/", [hit({ clicks: 7 })]);
    await signIn(); expect((await report()).total.clicks).toBe(1);
    await setProperty(site, joId, "https://www.example.com/");
    expect(await sql("select 1 from frondsight.outside_answers")).toHaveLength(0); expect((await report()).total.clicks).toBe(7);
    await checkSearch(site); expect((await searchState("s1")).property!.siteUrl).toBe("https://www.example.com/");
    google.accounts.set("jo", [{ siteUrl: DOMAIN, permissionLevel: "siteOwner" }]); await checkSearch(site);
    expect((await searchState("s1")).property!.siteUrl).toBe(DOMAIN);
  });
  it("says so when there is none", async () => {
    google.accounts.set("jo", []);
    expect(await signIn()).toEqual({ siteId: "s1", why: null });
    expect((await searchState("s1")).problem).toEqual({ why: "choose", text: "Choose which property of Search Console belongs to this site.", link: null }); expect(await why(report())).toBe("choose"); expect(await searchProperties(site, joId)).toEqual([]);
  });
});

describe("terms, pages, countries and devices", () => {
  /** Ten days with four terms and what Google keeps to itself, and the ten days before with less. */
  const some = (): Hit[] => Array.from({ length: 10 }, (_, i) => dayOf(12 - i)).flatMap(day => [
    hit({ day, term: "acme pricing", clicks: 15, shown: 100, position: 2 }), hit({ day, term: "acme", clicks: 12, shown: 60, position: 1, page: "https://www.example.com/" }),
    hit({ day, term: "how to plan", clicks: 10, shown: 300, position: 8, page: "https://example.com/blog/how-to/", device: "MOBILE", country: "deu" }), hit({ day, term: "planning tool", clicks: 7, shown: 200, position: 11, device: "TABLET", country: "zzz" }),
    hit({ day, term: null, clicks: 10, shown: 50, position: 4 }), hit({ day, term: "never clicked", clicks: 0, shown: 40, position: 30 }),
  ]).concat(Array.from({ length: 10 }, (_, i) => hit({ day: dayOf(42 - i), term: "acme pricing", clicks: 5, shown: 50, position: 4 })), Array.from({ length: 10 }, (_, i) => hit({ day: dayOf(42 - i), term: "never clicked", clicks: 0, shown: 20, position: 40 })));
  beforeEach(async () => { google.hits.set(DOMAIN, some()); await signIn(); google.asked.length = 0; });

  it("shows what Google shows, and the rest as a row of its own", async () => {
    const found = await report();
    expect(found).toMatchObject({ by: "query", property: { siteUrl: DOMAIN }, asked: { from: "2026-11-24", to: "2026-12-23" }, until: "2026-12-20", compared: { from: "2026-10-25", to: "2026-11-20" }, total: { clicks: 540, shown: 7_500 }, left: [] });
    expect(found.rows.map(row => [row.value, row.clicks, row.shown, row.position])).toEqual([["acme pricing", 150, 1_000, 2], ["acme", 120, 600, 1], ["how to plan", 100, 3_000, 8], ["planning tool", 70, 2_000, 11]]);
    expect(found.rows[0]).toMatchObject({ rate: .15, before: { clicks: 50, shown: 500, rate: .1, position: 4 } });
    // What Google does not say about the period before is not the same as nothing.
    expect(found.rows[1].before).toBeNull();
    expect(found.rest).toMatchObject({ clicks: 100, shown: 900 }); expect(found.rest!.position).toBeCloseTo((50 * 10 * 4 + 40 * 10 * 30) / 900, 6);
    expect(found.unclicked).toMatchObject([{ value: "never clicked", clicks: 0, shown: 400, before: { clicks: 0, shown: 200 } }]);
    expect(found.rows.reduce((sum, row) => sum + row.clicks, found.rest!.clicks)).toBe(found.total.clicks);
    expect(found.before).toMatchObject({ clicks: 50, shown: 700 });
    expect(found.notes).toEqual(["Google counts two to three days late. These numbers reach until 20 Dec 2026."]);
    // Two questions about this period and one about the period before.
    expect(google.asked.map(({ body }) => [body.dimensions.join(), body.startDate, body.endDate])).toEqual([["date", "2026-10-25", "2026-12-23"], ["query", "2026-11-24", "2026-12-23"], ["query", "2026-10-25", "2026-11-20"]]);
  });
  it("gives every day, and leaves the ones open that are not counted yet", async () => {
    const { days } = await report();
    expect(days).toHaveLength(30); expect(days[0]).toEqual({ day: "2026-11-24", clicks: 0, shown: 0, rate: null, position: null });
    expect(days.find(({ day }) => day === "2026-12-15")).toMatchObject({ clicks: 54, shown: 750 }); expect(days.slice(-3).map(({ day, clicks }) => [day, clicks])).toEqual([["2026-12-21", null], ["2026-12-22", null], ["2026-12-23", null]]);
  });
  it("lists pages the way we keep them, countries in two letters, and devices by our names", async () => {
    google.hits.get(DOMAIN)!.push(hit({ day: dayOf(5), page: "https://example.com/orders/12345678?mail=jo@example.com", clicks: 2 }), hit({ day: dayOf(5), page: "http://www.example.com/orders/87654321#top", clicks: 3 }));
    const pages = await report({ by: "page" });
    expect(pages.rows.map(row => [row.value, row.clicks])).toEqual([["/pricing", 320], ["/", 120], ["/blog/how-to", 100], ["/orders/:id", 5]]); expect(pages.rest).toBeNull();
    expect(pages.notes).toContain("With pages Google counts every page that it showed, so these numbers can be higher than those of the whole site.");
    expect(google.asked.every(({ body }) => body.aggregationType === "byPage")).toBe(true); expect(JSON.stringify(await sql("select answer from frondsight.outside_answers"))).not.toMatch(/jo@|12345678/);
    expect((await report({ by: "country" })).rows.map(row => [row.value, row.clicks])).toEqual([["SE", 375], ["DE", 100], [null, 70]]);
    expect((await report({ by: "device" })).rows.map(row => [row.value, row.clicks])).toEqual([["Desktop", 375], ["Mobile", 100], ["Tablet", 70]]);
  });
  it("counts a page that was shown beside another one once for a site, and twice by page", async () => {
    google.hits.set(DOMAIN, [hit({ day: dayOf(5), clicks: 3, shown: 10 }), hit({ day: dayOf(5), clicks: 1, shown: 10, page: "https://example.com/" })]);
    expect((await report()).total.shown).toBe(10); expect((await report({ by: "page" })).total.shown).toBe(20);
  });
  it("says by what one page is found, and where one term leads", async () => {
    const page = await report({ filters: { page: "/pricing" } });
    expect(page.rows.map(row => row.value)).toEqual(["acme pricing", "planning tool"]); expect(page.total.clicks).toBe(320);
    expect((await report({ filters: { "page.not": "/pricing" } })).rows.map(row => row.value)).toEqual(["acme", "how to plan"]);
    expect((await report({ filters: { entry: "/blog/*", country: "DE" } })).rows.map(row => row.value)).toEqual(["how to plan"]);
    const term = await report({ by: "page", term: "acme pricing" });
    expect(term.rows.map(row => [row.value, row.clicks])).toEqual([["/pricing", 150]]); expect(term.days.find(({ day }) => day === dayOf(5))!.clicks).toBe(15);
  });
  it("names a filter that Google cannot follow", async () => {
    const one = await report({ filters: { browser: "Chrome" } });
    expect(one.left).toEqual(["browser"]); expect(one.notes[0]).toBe("Google cannot filter by browser, so this filter does not count here."); expect(one.total.clicks).toBe(540);
    expect((await report({ filters: { browser: "Chrome", os: "Windows" } })).notes[0]).toMatch(/^Google cannot filter by \w.* and \w.*, so these filters do not count here\.$/);
    google.asked.length = 0; const none = await report({ filters: { country: "XX" } });
    expect(none).toMatchObject({ rows: [], rest: null, total: { clicks: 0, rate: null, position: null } }); expect(google.asked).toHaveLength(0);
  });
  it("holds a period that goes on against as many days as Google has counted", async () => {
    // Fourteen days alike. The last seven are three days short of what Google has counted.
    google.hits.set(DOMAIN, Array.from({ length: 40 }, (_, i) => hit({ day: dayOf(i), clicks: 10 })));
    const { total, before, compared, until, rows } = await report({}, { range: "7d" });
    expect([until, compared, total.clicks, before!.clicks, rows[0].clicks, rows[0].before!.clicks]).toEqual(["2026-12-20", { from: "2026-12-10", to: "2026-12-13" }, 40, 40, 40, 40]);
    google.counted = "2026-12-18"; await sql("delete from frondsight.outside_answers");
    // Google is slower than usual. A site that is seen every day shows that.
    expect(await report({}, { range: "7d" })).toMatchObject({ until: "2026-12-18", total: { clicks: 20 }, before: { clicks: 20 } });
    // A small one that nobody looked for since then does not.
    google.hits.set(DOMAIN, [hit({ day: "2026-12-10" }), hit({ day: "2026-11-30" })]); google.counted = "2026-12-20"; await sql("delete from frondsight.outside_answers");
    expect(await report()).toMatchObject({ until: "2026-12-20", total: { clicks: 2 } });
  });
  it("has nothing for today, and says why", async () => {
    for (const range of ["today", "24h", "yesterday"]) expect(await report({}, { range })).toMatchObject({ until: null, rows: [], days: [], total: { clicks: 0 }, notes: ["Google counts two to three days late, so there is nothing yet for this period. Choose a longer one."] });
    expect(await report({}, { from: "2027-01-01", to: "2027-01-05" })).toMatchObject({ until: null, rows: [] });
  });
  it("goes back sixteen months and no further, and names the months that Google counted wrongly", async () => {
    google.hits.get(DOMAIN)!.push(hit({ day: "2025-09-01", clicks: 1 }), hit({ day: "2025-08-01", clicks: 100 }));
    const all = await report({}, { from: "2025-01-01", to: "2026-12-23" });
    expect(all.total.clicks).toBe(591); expect(all.compared).toBeNull(); expect(all.notes).toEqual(["Google keeps 16 months, so these numbers begin on 23 Aug 2025.", "Google counts two to three days late. These numbers reach until 20 Dec 2026.", "Google says that it counted times shown, click rate and position wrongly from 13 May 2025 to 27 Apr 2026. The clicks are right."]);
    expect((await report({}, { range: "12m" })).notes).toContain("Google keeps 16 months, so there is nothing to compare this period with.");
    expect((await report({}, { range: "30d", versus: "year" })).compared).toEqual({ from: "2025-11-24", to: "2025-12-20" });
    expect(await report({}, { range: "30d", versus: "none" })).toMatchObject({ compared: null, before: null }); expect(await report({}, { from: "2024-01-01", to: "2024-02-01" })).toMatchObject({ until: null, rows: [], days: [] });
    // One that is long over has been counted to its end.
    expect(await report({}, { from: "2026-10-01", to: "2026-10-31" })).toMatchObject({ until: "2026-10-31", notes: [] });
  });
  it("adds up as Google does, with the position weighted by how often it was shown", () => {
    // Fourteen days as Google's documentation prints them. The plain average of the positions would be 6.991368.
    const days = [[31897, 468486, 6.81207122518], [32975, 460266, 6.62655942433], [32779, 459599, 6.58126758326], [30116, 435308, 6.71409668557], [25188, 380444, 7.00998570092], [14829, 272324, 7.6309910254], [17896, 318094, 7.56606223318], [33377, 487274, 6.77552260125], [33885, 484241, 6.70545451542], [32622, 466250, 6.64417372654], [31317, 447306, 6.61534832978], [25932, 393791, 7.15718998149], [15451, 275493, 7.69994518917], [18358, 318193, 7.34048517724]];
    const sum = addUpLines(days.map(([clicks, shown, position], i) => [[`day ${i}`], clicks, shown, position]));
    expect(sum).toMatchObject({ clicks: 376_622, shown: 5_667_069 }); expect(sum.rate).toBeCloseTo(.066458, 6); expect(sum.position).toBeCloseTo(6.92094, 5);
    expect(addUpLines([])).toEqual({ clicks: 0, shown: 0, rate: null, position: null }); expect(addUpLines([[["x"], 1, 10, null], [["y"], 1, 10, 4]]).position).toBe(4);
  });
  it("keeps a term with a script in it as text, and lets nobody be named", async () => {
    const script = "<script>alert(1)</script>", bell = "a\u0007b\u202ec";
    google.hits.set(DOMAIN, [script, "=HYPERLINK(\"http://x\")", "jo.smith@example.com login", "+46 70 123 45 67", bell, "x".repeat(500)].map((term, i) => hit({ term, clicks: 10 - i, day: dayOf(6) })));
    const found = await report();
    expect(found.rows.map(row => row.value)).toEqual([script, "=HYPERLINK(\"http://x\")", expect.stringMatching(/^a ?b ?c$/), "x".repeat(200)]);
    // Two are taken out, and stand in the row for the rest.
    expect(found.rest!.clicks).toBe(8 + 7); expect(JSON.stringify(await sql("select answer from frondsight.outside_answers"))).not.toMatch(/jo\.smith|123 45/);
  });
  it("counts whole days of the site, and Google's days begin in California", () => {
    expect([["2026-12-23T07:59:59Z", "2026-12-22"], ["2026-12-23T08:00:00Z", "2026-12-23"], ["2026-07-01T06:59:59Z", "2026-06-30"], ["2026-07-01T07:00:00Z", "2026-07-01"]].map(([at, day]) => googleDay(new Date(at)) === day)).toEqual([true, true, true, true]);
  });
});

describe("answers that are kept", () => {
  const hits = () => google.hits.set(DOMAIN, Array.from({ length: 25 }, (_, i) => hit({ day: dayOf(5 + i), clicks: 4 })));
  beforeEach(async () => { hits(); await signIn(); google.asked.length = 0; });
  it("asks once in six hours, and once for everybody who looks at the same time", async () => {
    const [one, two, three] = await Promise.all([report(), report(), report()]);
    expect(google.asked).toHaveLength(3); expect(two).toEqual(one); expect(three).toEqual(one);
    await age("outside_answers", 5 * 60); await report(); expect(google.asked).toHaveLength(3);
    await age("outside_answers", 70); await report(); expect(google.asked).toHaveLength(6);
    expect(google.most).toBe(1);
  });
  it("shows what Google said today when it does not answer now, and says so", async () => {
    const good = await report();
    await age("outside_answers", 7 * 60);
    google.instead.push(...[1, 2].map(() => ({ path: /query$/, give: { status: 503, body: {} } })));
    const late = await report();
    expect(late.total).toEqual(good.total); expect(late.notes).toContain("Google does not answer right now. It will be asked again soon."); expect(late.at!.getTime()).toBeLessThan(Date.now() - 6 * 3_600_000);
    // For a while nobody asks again, whatever is wanted.
    google.asked.length = 0; await report(); expect(await why(report({ by: "page" }))).toBe("later"); expect(google.asked).toHaveLength(0);
    await ready(); expect((await report()).at!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });
  it("deletes what is older than a day, and never shows it", async () => {
    await report(); await age("outside_answers", 25 * 60);
    google.instead.push(...[1, 2].map(() => ({ path: /query$/, give: { status: 500, body: {} } })));
    expect(await why(report())).toBe("later");
    expect(await dropOldAnswers()).toBe(3); expect(await sql("select 1 from frondsight.outside_answers")).toHaveLength(0);
  });
  it("keeps a hundred answers for a site and a thousand terms in each", async () => {
    google.hits.set(DOMAIN, Array.from({ length: 1_400 }, (_, i) => hit({ day: dayOf(6), term: `term ${i}`, clicks: 2_000 - i })));
    const { rows, rest, total } = await report();
    expect(rows).toHaveLength(LINES); expect(rows[0].value).toBe("term 0"); expect(rest!.clicks).toBe(total.clicks - rows.reduce((sum, row) => sum + row.clicks, 0)); expect(rest!.clicks).toBeGreaterThan(200_000);
    await sql("insert into frondsight.outside_answers (site_id, service, question, answer, at) select 's1', 'google_search', 'old ' || i, '[]', now() - interval '3 hours' - i * interval '1 minute' from generate_series(1, 120) i");
    await report({ by: "device" });
    const left = await sql("select question from frondsight.outside_answers"); expect(left).toHaveLength(100); expect(left.map(row => row.question)).toContain("old 1"); expect(left.map(row => row.question)).not.toContain("old 120");
  });
  it("keeps nothing for a connection that was ended while Google was answering", async () => {
    google.instead.push({ path: /query$/, give: { wait: 300 } });
    const asked = report().then(() => "worked", error => (error as Error).message);
    await new Promise(resolve => setTimeout(resolve, 100)); await disconnectSearch("s1"); await asked;
    expect(await sql("select 1 from frondsight.outside_answers")).toHaveLength(0); expect(await sql("select 1 from frondsight.outside")).toHaveLength(0);
  });
  it("holds no connection to the database while Google is slow, and asks for one site after the other", async () => {
    google.instead.push({ path: /query$/, give: { wait: 400 } });
    const asked = Promise.all([report(), report({ by: "device" })]);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(google.now).toBe(1); expect(pool().totalCount - pool().idleCount).toBe(0);
    await asked; expect(google.most).toBe(1);
  });
  it("lets go of whoever leaves, and answers the others", async () => {
    google.instead.push({ path: /query$/, give: { wait: 300 } });
    const leaving = new AbortController(), range = resolveRange({ range: "30d" }, site.timezone, NOW), gone = searchReport(site, range, { now: NOW, signal: leaving.signal }).then(() => "stayed", error => (error as Error).message), stays = report();
    await new Promise(resolve => setTimeout(resolve, 100)); const at = performance.now(); leaving.abort(new Error("closed the tab"));
    expect(await gone).toBe("closed the tab"); expect(performance.now() - at).toBeLessThan(100); expect((await stays).total.clicks).toBe(100); expect(google.asked).toHaveLength(3);
  });
  it("says so when too many wait, and blames neither Google nor the connection", async () => {
    const slow = inTurn("s1", () => new Promise(resolve => setTimeout(resolve, 200))), line = Array.from({ length: 100 }, () => inTurn("s1", async () => 0));
    expect(await why(report())).toBe("full"); expect((await connectionOf("s1"))!.settings.wait).toBeUndefined();
    await Promise.all([slow, ...line]); expect((await report()).total.clicks).toBe(100);
  });
  it("asks for four sites at once, and no more", async () => {
    const sites = await Promise.all(Array.from({ length: 7 }, (_, i) => makeSite(`t${i}`, { hostnames: ["example.com"] })));
    for (const { id } of sites) await sql("insert into frondsight.outside (site_id, service, kind, secret_enc, settings, created_by) select $1, service, kind, secret_enc, settings, created_by from frondsight.outside where site_id = 's1'", [id]);
    google.most = 0; google.instead.push(...Array.from({ length: 7 }, () => ({ path: /query$/, give: { wait: 150 } })));
    await Promise.all(sites.map(one => searchReport(one, resolveRange({ range: "7d" }, "UTC", NOW), { now: NOW })));
    expect(google.most).toBe(4);
  });
});

describe("when Google says no", () => {
  beforeEach(async () => { google.hits.set(DOMAIN, [hit({ clicks: 4 })]); await signIn(); google.asked.length = 0; });
  const say = (give: object, times = 1) => google.instead.push(...Array.from({ length: times }, () => ({ path: /query$/, give })));
  it("asks for a new right once, when the old one is refused", async () => {
    google.access.clear();
    expect((await report()).total.clicks).toBe(4); expect(google.tokens.filter(form => form.get("grant_type") === "refresh_token")).toHaveLength(1);
    expect((await searchState("s1")).problem).toBeNull();
  });
  it("ends when the person took the permission away, and shows nothing of it any more", async () => {
    await report(); google.end("jo"); await age("outside_answers", 7 * 60);
    expect(await why(report())).toBe("ended"); expect((await searchState("s1")).problem).toEqual({ why: "ended", text: "Google has ended this connection. Connect once more.", link: null });
    // What is kept is not shown either, and Google is not asked again.
    google.asked.length = 0; google.tokens.length = 0; expect(await why(report())).toBe("ended"); expect([...google.asked, ...google.tokens]).toEqual([]);
    expect(await signIn()).toEqual({ siteId: "s1", why: null }); expect((await report()).total.clicks).toBe(4); expect((await searchState("s1")).problem).toBeNull();
  });
  it("waits a quarter of an hour after too many questions, and a day after the second time", async () => {
    const wait = async () => Math.round((Date.parse((await connectionOf("s1"))!.settings.wait!.until) - Date.now()) / 60_000);
    say({ status: 403, body: ANSWERS.quota }); expect(await why(report())).toBe("busy"); expect(await wait()).toBe(15);
    google.asked.length = 0; expect(await why(report())).toBe("busy"); expect(google.asked).toHaveLength(0);
    await sql(`update frondsight.outside set settings = jsonb_set(settings, '{wait,until}', to_jsonb(now()::text))`);
    say({ status: 429, body: {}, headers: { "retry-after": "3600" } }); expect(await why(report())).toBe("busy"); expect(await wait()).toBe(24 * 60);
    await ready(); expect((await report()).total.clicks).toBe(4); expect((await connectionOf("s1"))!.settings.wait).toBeUndefined();
  });
  it("puts every refusal in words", async () => {
    const answers: [object, string, number?][] = [[{ status: 403, body: ANSWERS.denied(DOMAIN) }, "denied"], [{ status: 403, body: ANSWERS.noList }, "denied"], [{ status: 404, body: {} }, "denied"], [{ status: 403, body: ANSWERS.off }, "off"], [{ status: 400, body: { error: { code: 400, message: "Invalid value", errors: [{ reason: "invalidParameter" }] } } }, "wrong"], [{ status: 403, html: "<html>Forbidden</html>" }, "denied"], [{ status: 200, html: "<html>Sign in</html>" }, "later"], [{ cut: true }, "later", 2], [{ status: 200, body: [] }, "worked"], [{ status: 200, body: { rows: "none" } }, "worked"]];
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [give, expected, times] of answers) {
      await sql("delete from frondsight.outside_answers"); await ready(); google.instead.length = 0; say(give, times);
      expect(await why(report()), JSON.stringify(give)).toBe(expected);
    }
    expect(log).toHaveBeenCalledTimes(1); expect(JSON.stringify(log.mock.calls)).not.toMatch(/ya29|1\/\/0/);
    google.instead.length = 0; await ready(); say({ status: 403, body: ANSWERS.off }); await why(report({ by: "device" }));
    expect((await searchState("s1")).problem).toMatchObject({ why: "off", link: "https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=100000000000" });
  });
  it("reads rows that lack something", async () => {
    google.hits.clear(); say({ body: { rows: [{ keys: ["2026-12-10"], clicks: 5, impressions: 50, position: 2 }, { keys: ["2026-12-11"], clicks: 5 }] } }); say({ body: { rows: [{ keys: ["good"], clicks: 3 }, { keys: ["odd"], clicks: "7", impressions: -4, position: 0 }, { clicks: 9 }, { keys: [null], clicks: 9 }, null, { keys: [], clicks: 1 }] } });
    expect(await report()).toMatchObject({ total: { clicks: 10, shown: 50, position: 2 }, rows: [{ value: "good", clicks: 3, shown: 0, rate: null, position: null }], rest: { clicks: 7 } });
  });
  it("gives up after ten seconds in all, and shows the totals when only the period before is missing", async () => {
    await sql("delete from frondsight.outside_answers"); google.hits.get(DOMAIN)!.push(hit({ day: dayOf(40) }));
    google.instead.push({ path: /query$/, give: {} }, { path: /query$/, give: {} }, { path: /query$/, give: { status: 503, body: {} } }, { path: /query$/, give: { status: 503, body: {} } });
    const found = await report();
    expect(found.total.clicks).toBe(4); expect(found.before!.clicks).toBe(1); expect(found.rows[0].before).toBeNull(); expect(found.notes).toContain("Google did not answer for the period before, so there are only the totals to compare with.");
  });
  it("says that APP_SECRET has changed", async () => {
    await sql("update frondsight.outside set secret_enc = 'v1.gone'"); delete world.__frondsightKept;
    expect(await why(report())).toBe("ended"); expect((await searchState("s1")).problem!.text).toContain("APP_SECRET");
  });
});

describe("ending a connection", () => {
  const waiting = async () => (await sql("select id, site_id, state from frondsight.chores where id like 'revoke:%'"));
  beforeEach(async () => { google.hits.set(DOMAIN, [hit()]); await signIn(); });
  it("tells Google when the last site of a person goes, and not before", async () => {
    const two = await makeSite("s2", { hostnames: ["example.com"] });
    expect(await signIn(jo, "jo", "s2")).toEqual({ siteId: "s2", why: null });
    await tx(async db => { expect(await endSearch(db, { sites: ["s1"] })).toBe(0); await db.query("delete from frondsight.sites where id = 's1'"); });
    expect(await waiting()).toEqual([]); expect((await searchReport(two, resolveRange({ range: "30d" }, "UTC", NOW), { now: NOW })).total.clicks).toBe(1);
    const [, token] = google.refresh.keys();
    await tx(async db => { expect(await endSearch(db, { sites: ["s2"] })).toBe(1); await db.query("delete from frondsight.sites where id = 's2'"); });
    const rows = await waiting(); expect(rows).toHaveLength(1); expect(rows[0].site_id).toBeNull(); expect(JSON.stringify(rows)).not.toContain(token); expect(google.revoked).toEqual([]);
    expect(await revokePending()).toBe(1); expect(google.revoked).toEqual(["jo"]); expect(await waiting()).toEqual([]);
  });
  it("ends both when both go at once, and with a person who leaves", async () => {
    undo = hostedOn();
    await makeSite("s2", { hostnames: ["example.com"], workspace_id: site.workspace_id }); await makeMember("jo@example.com", "admin", (await makeSite("s3", { hostnames: ["example.com"] })).workspace_id);
    await signIn(jo, "jo", "s2"); await signIn(jo, "jo", "s3");
    // Leaving one workspace, or losing some sites, leaves the others alone.
    expect(await tx(db => endSearch(db, { member: joId, of: ["s1", "s2"] }))).toBe(0); expect(await sql("select site_id from frondsight.outside")).toEqual([{ site_id: "s3" }]);
    await signIn(); expect(await tx(db => endSearch(db, { member: joId }))).toBe(1); expect(await sql("select 1 from frondsight.outside")).toHaveLength(0); expect(await waiting()).toHaveLength(1);
  });
  it("sees the other one when two people end the last two connections of one at the same moment", async () => {
    await makeSite("s2", { hostnames: ["example.com"] }); await signIn(jo, "jo", "s2");
    await Promise.all(["s1", "s2"].map(id => tx(async db => { await endSearch(db, { sites: [id] }); await new Promise(resolve => setTimeout(resolve, 100)); })));
    expect(await waiting()).toHaveLength(1);
  });
  it("leaves the key of a robot alone when somebody leaves, and tells what is left to do", async () => {
    google.keys.set(ROBOT, { key: createPublicKey(pair.publicKey), id: "0a1b2c" }); google.accounts.set(ROBOT, [{ siteUrl: DOMAIN, permissionLevel: "siteRestrictedUser" }]);
    await connectSearchKey(site, joId, keyFile());
    // The yes from before belongs to nobody any more.
    expect(await waiting()).toHaveLength(1); expect(await tx(db => endSearch(db, { member: joId }))).toBe(0); expect((await connectionOf("s1"))!.kind).toBe("key");
    expect(await disconnectSearch("s1")).toContain("Delete the key in Google Cloud as well"); expect(await disconnectSearch("s1")).toBe("Search Console was not connected."); expect(await waiting()).toHaveLength(1);
  });
  it("takes the old permission back before a new one is given, and never after", async () => {
    expect(await disconnectSearch("s1", joId)).toBe("The terms are deleted, and Google is told in a moment that the permission has ended.");
    const address = await beginSignIn("s1", jo); expect(google.revoked).toEqual(["jo"]); expect(await waiting()).toEqual([]);
    // Google did not hear it, and in the meantime the same person has connected again.
    await sql("insert into frondsight.chores (id, state, next_at) values ('revoke:late', $1, now() + interval '1 hour')", [{ token: encrypt("1//0old"), member: joId }]);
    expect((await finishSignIn(google.agree(address, "jo").searchParams, jo, may)).why).toBeNull(); expect(await waiting()).toEqual([]);
    await insert("chores", { id: "revoke:x", state: { token: (await connectionOf("s1"))!.secret_enc, member: joId } }); expect(await revokePending()).toBe(1); expect(google.revoked).toEqual(["jo"]);
  });
  it("tries again when Google does not answer, and stops after two days", async () => {
    await disconnectSearch("s1");
    for (let i = 0; i < 10; i++) { google.instead.push(...[1, 2].map(() => ({ path: /revoke/, give: { status: 503, body: {} } }))); expect(await revokePending()).toBe(0); await sql("update frondsight.chores set next_at = now()"); google.instead.length = 0; }
    expect(await waiting()).toEqual([]);
    await insert("chores", { id: "revoke:y", state: { token: encrypt("1//0nobody-knows"), member: null } }); await insert("chores", { id: "revoke:z", state: { token: "unreadable" } });
    expect(await revokePending()).toBe(2); expect(await waiting()).toEqual([]);
  });
  it("gives the connection to whoever connected last, and their account decides who else may see the terms", async () => {
    google.accounts.set("sam", [{ siteUrl: DOMAIN, permissionLevel: "siteOwner" }]);
    const sam: Who = { member: (await makeMember("sam@example.com")).id, session: "cookie of sam" };
    await setDoors("s1", joId, { api: true, shared: true }); expect(await Promise.all((["app", "api", "shared", "download"] as const).map(door => mayShow("s1", door)))).toEqual([true, true, true, false]);
    await expect(setDoors("s1", sam.member, { api: false, shared: false })).rejects.toThrow("Only the person who connected");
    await signIn(); expect(await mayShow("s1", "api")).toBe(true);
    await signIn(sam, "sam"); expect(await searchState("s1")).toMatchObject({ by: { email: "sam@example.com" }, doors: { api: false, shared: false } }); expect(await waiting()).toHaveLength(1);
    expect(await mayShow("s1", "shared")).toBe(false); expect(await mayShow("s9", "api")).toBe(false);
  });
});

describe("what visitors from Google brought", () => {
  let n = 0;
  /** Somebody who came like this, signed up, and paid. */
  async function buyer(visit: Record<string, unknown>, amount: number | null, day = dayOf(8)) {
    const id = `acc${++n}`, seen = new Date(`${day}T09:00:00Z`), later = new Date(`${day}T10:00:00Z`);
    const { id: session } = await insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `p${n}`, account_id: id, started_at: seen, last_at: seen, pageviews: 1, entry_path: "/", exit_path: "/", channel: "Organic search", auto_channel: "Organic search", referrer_host: "google.com", device: "Desktop", country: "SE", ...visit });
    await insert("accounts", { site_id: "s1", id, created_at: later, first_seen_at: seen });
    if (amount) await insert("events", { site_id: "s1", session_id: session, account_id: id, name: "payment", ts: later, source: "server", revenue: amount, currency: "SEK" });
  }
  const google_ = (page: string, more: object = {}) => ({ entry_path: page, exit_path: page, ...more });
  /** The example of the sheet: a page that earned 1,000 with 100 clicks, and one that earned 50 with 200. */
  const example = () => google.hits.set(DOMAIN, [hit({ day: dayOf(8), term: "acme pricing", clicks: 30 }), hit({ day: dayOf(8), term: "acme cost", clicks: 20 }), hit({ day: dayOf(8), term: null, clicks: 50 }), ...([["how to plan", 80], ["acme pricing", 20], [null, 100]] as const).map(([term, clicks]) => hit({ day: dayOf(8), term, clicks, page: "https://example.com/blog/how-to" }))]);
  const worth = (filters: Filters = {}) => searchWorth(site, resolveRange({ range: "30d" }, site.timezone, NOW), { filters, now: NOW });
  const revenue = (map: Map<string, { revenue: number }>) => Object.fromEntries([...map].map(([key, row]) => [key, Math.round(row.revenue * 100) / 100]));
  beforeEach(async () => { example(); await signIn(); google.asked.length = 0; });

  it("shares the money of a page out over the terms that led to it", async () => {
    await buyer(google_("/pricing"), 1_000); await buyer(google_("/blog/how-to"), 50);
    await buyer(google_("/pricing", { channel: "Paid search", utm_source: "google", click_id: "gclid" }), 7_000); await buyer(google_("/pricing", { channel: "Email", referrer_host: null, utm_source: "newsletter" }), 9_000);
    const found = await worth();
    expect(revenue(found.pages)).toEqual({ "/pricing": 1_000, "/blog/how-to": 50 }); expect(revenue(found.terms)).toEqual({ "acme pricing": 305, "acme cost": 200, "how to plan": 20 });
    expect(found.total).toEqual({ leads: 0, signups: 2, customers: 2, revenue: 1_050 }); expect(found.unknown.revenue).toBeCloseTo(525, 6); expect(found.unknown.customers).toBeCloseTo(2 - .5 - .5, 6); expect(found.problem).toBeNull();
    const table = withWorth(await report(), found);
    expect(table.estimate).toBe(true); expect(table.rows.map(row => [row.value, Math.round(row.worth!.revenue)])).toEqual([["how to plan", 20], ["acme pricing", 305], ["acme cost", 200]]); expect(table.rest!.revenue).toBeCloseTo(525, 6);
    const pages = withWorth(await report({ by: "page" }), found); expect(pages.estimate).toBe(false); expect(pages.rows.map(row => [row.value, row.worth!.revenue])).toEqual([["/blog/how-to", 50], ["/pricing", 1_000]]); expect(pages.rest!.revenue).toBe(0);
    expect(withWorth(await report({ by: "device" }), found).rows[0].worth).toBeNull();
  });
  it("asks Google nothing as long as nobody bought anything", async () => {
    await insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: "p0", started_at: new Date(`${dayOf(8)}T09:00:00Z`), last_at: new Date(`${dayOf(8)}T09:00:00Z`), pageviews: 1, entry_path: "/pricing", channel: "Organic search", auto_channel: "Organic search", referrer_host: "google.com" });
    expect(await worth()).toMatchObject({ total: { revenue: 0 }, problem: null }); expect(google.asked).toEqual([]);
  });
  it("follows the filters of the report beside it", async () => {
    await buyer(google_("/pricing"), 1_000); await buyer(google_("/blog/how-to", { country: "DE" }), 50); await buyer(google_("/pricing", { device: "Mobile" }), 100);
    expect(revenue((await worth({ page: "/pricing" })).pages)).toEqual({ "/pricing": 1_100 }); expect(revenue((await worth({ "page.not": "/pricing" })).pages)).toEqual({ "/blog/how-to": 50 });
    expect(revenue((await worth({ country: "SE", device: "Mobile" })).pages)).toEqual({ "/pricing": 100 }); expect(revenue((await worth({ entry: "/blog/*" })).pages)).toEqual({ "/blog/how-to": 50 });
    // Google cannot tell browsers apart, so the money beside its numbers is that of everybody too.
    expect((await worth({ browser: "Chrome" })).total.revenue).toBe(1_150);
  });
  it("gives our own numbers when Google does not answer", async () => {
    await buyer(google_("/pricing"), 1_000);
    google.instead.push(...[1, 2].map(() => ({ path: /query$/, give: { status: 503, body: {} } })));
    const found = await worth(); expect(found).toMatchObject({ total: { revenue: 1_000 }, unknown: { revenue: 1_000 }, problem: "Google does not answer right now. It will be asked again soon." }); expect(found.terms.size).toBe(0);
    await disconnectSearch("s1"); expect((await worth()).problem).toBe("Search Console is not connected.");
  });
  it("never gives a term more than the page brought", () => {
    const pages = new Map([["/a", { leads: 0, signups: 0, customers: 1, revenue: 100 }]]);
    // Google's own numbers do not always add up.
    const terms = shareOut(pages, [[["/a"], 5, 0, null]], [[["/a", "x"], 6, 0, null], [["/a", "y"], 4, 0, null], [["/b", "z"], 4, 0, null], [["/a", "zero"], 0, 9, null]]);
    expect(revenue(terms)).toEqual({ x: 60, y: 40 });
  });
  it("knows the same hosts as the channel of a visit", () => {
    const hosts = ["google.com", "google.se", "google.co.uk", "images.google.com", "m.google.de", "docs.google.com", "mail.google.com", "news.google.com", "accounts.google.com", "google.evil.com", "bing.com", "notgoogle.com", "com.google.android.googlequicksearchbox", "com.google.android.gm", "google.com.br", "www.google.com"];
    const plain = { utm_source: null, utm_medium: null, utm_campaign: null };
    for (const host of hosts) expect(fromGoogle({ referrer_host: host, ...plain }), host).toBe(host !== "bing.com" && classify({ referrerHost: host, source: null, medium: null, campaign: null, clickId: null }) === "Organic search");
    expect(fromGoogle({ ...plain, referrer_host: "google.com", utm_source: "google" })).toBe(false); expect(fromGoogle({ referrer_host: "google.com", utm_source: "google", utm_medium: "organic", utm_campaign: "profile" })).toBe(true); expect(fromGoogle({ ...plain, referrer_host: null })).toBe(false);
  });
  it("guesses for a visit from what many people typed, and says nothing when there were few", async () => {
    google.hits.set(DOMAIN, [["a", 30], ["b", 20], ["c", 12], ["d", 11], ["e", 9]].map(([term, clicks]) => hit({ day: dayOf(9), term: term as string, clicks: clicks as number })).concat(hit({ day: dayOf(9), term: "rare", clicks: 9, page: "https://example.com/rare" }), hit({ day: dayOf(60), term: "old", clicks: 99 })));
    expect(await guessFor(site, "/pricing", { now: NOW })).toEqual({ terms: ["a", "b", "c"], from: "2026-11-23", to: "2026-12-20" }); expect(await guessFor(site, "/rare", { now: NOW })).toBeNull(); expect(await guessFor(site, "/blog/*", { now: NOW })).toBeNull();
    const { body } = google.asked[0]; expect(JSON.stringify(body.dimensionFilterGroups)).not.toMatch(/country|device/); expect(body.dimensions).toEqual(["query"]);
    await disconnectSearch("s1"); expect(await guessFor(site, "/pricing", { now: NOW })).toBeNull();
  });
});

describe("work in the background", () => {
  const chore = (id: string) => searchChores.find(one => one.id === id)!, at = (state = {}) => ({ state, now: new Date(), signal: AbortSignal.timeout(20_000) });
  it("tidies up, and tells Google", async () => {
    google.hits.set(DOMAIN, [hit()]); await signIn(); await report(); await beginSignIn("s1", jo); await age("outside_answers", 25 * 60); await age("leases", 20); await insert("leases", { name: "round:x", holder: "a", until: inDays(-1) });
    await chore("search").run(null, at()); expect(await sql("select 1 from frondsight.outside_answers")).toHaveLength(0); expect((await sql("select name from frondsight.leases")).map(row => row.name)).toEqual(["round:x"]);
    await disconnectSearch("s1"); await chore("search-revoke").run(null, at()); expect(google.revoked).toEqual(["jo"]);
    expect(searchChores.map(one => [one.id, one.outside ?? false, one.sites === null])).toEqual([["search", false, true], ["search-revoke", true, true], ["search-check", true, false]]);
  });
  it("looks once a day whether a connection still stands, and tells it once when it does not", async () => {
    await signIn(); const check = chore("search-check"), box = await openMailbox();
    try {
      expect(await sql(check.sites!)).toEqual([{ id: "s1" }]); expect(await check.run(site, at())).toEqual({ state: {} });
      google.end("jo"); delete world.__frondsightKept;
      // Nobody can be told yet, so it is tried again the next day.
      expect(await check.run(site, at())).toEqual({ state: {} }); expect((await searchState("s1")).problem!.why).toBe("ended");
      Object.assign(process.env, { SMTP_URL: box.url, MAIL_FROM: "FrondSight <stats@example.com>" });
      await sql("update frondsight.sites set alert_emails = '{team@example.com}'"); const team = (await siteById("s1", true))!, told = { state: { told: "search:ended" } };
      expect(await check.run(team, at())).toEqual(told); expect(await check.run(team, at(told.state))).toEqual(told); await sendDue(async () => {});
      expect(box.letters).toHaveLength(1); expect(box.letters[0]).toMatchObject({ to: ["team@example.com"], headers: { subject: "Test: Search Console has stopped" } });
      expect(box.letters[0].text).toContain("Google has ended this connection. Connect once more."); expect(box.letters[0].text).toContain("https://stats.example.com/s1/sources?view=search");
      await signIn(); expect(await check.run(team, at(told.state))).toEqual({ state: {} }); expect(box.letters).toHaveLength(1);
    } finally { await box.close(); delete process.env.SMTP_URL; delete process.env.MAIL_FROM; }
  });
  it("leaves the sites of a workspace alone that has ended", async () => {
    undo = hostedOn();
    const one = await makeSite("h1", { workspace_id: await workspaceIn("ended"), hostnames: ["example.com"] });
    await insert("outside", { site_id: "h1", service: "google_search", kind: "person", secret_enc: encrypt("1//0x"), created_by: joId });
    google.tokens.length = 0; await chore("search-check").run(one, at()); expect([...google.tokens, ...google.asked]).toEqual([]);
    const running = await makeSite("h2", { workspace_id: await workspaceIn("trial"), hostnames: ["example.com"] }); await sql("update frondsight.outside set site_id = 'h2'");
    await chore("search-check").run(running, at()); expect(google.tokens).toHaveLength(1);
  });
});
