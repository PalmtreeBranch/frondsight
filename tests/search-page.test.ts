import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { fakeGoogle, type FakeGoogle, type Hit } from "./fake-google.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import Sources from "../app/[site]/sources/page.tsx";
import VisitPage from "../app/[site]/visits/[id]/page.tsx";
import { removePerson } from "../lib/accounts/people.ts";
import { deleteAccount } from "../lib/accounts/account.ts";
import { checkSearchNow, chooseSearch, connectSearchWithKey, endSearchConsole, letSearchOut, searchChoices } from "../app/actions/search.ts";
import { deleteSite } from "../app/actions/site.ts";
import { GET as back } from "../app/api/google/search/callback/route.ts";
import { GET as connect } from "../app/api/app/[site]/search/connect/route.ts";
import { runChores } from "../lib/chores/run.ts";
import { searchChores } from "../lib/chores/search.ts";
import type { Outside } from "../lib/core/outside.ts";
import { siteById } from "../lib/core/sites.ts";
import { ANSWERS } from "../lib/docs/answers.ts";
import { visitText } from "../lib/query/as-text.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { memberView } from "../lib/share/view.ts";
import { odd } from "./docs-fits.ts";

const world = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightKept?: unknown; __frondsightGoogle?: unknown };
const CLIENT = "1234-abc.apps.example", SECRET = ["GOCSPX", "made-up-for-tests"].join("-"), DOMAIN = "sc-domain:example.com", ROBOT = "frondsight@example-project.iam.gserviceaccount.com";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const KEY = JSON.stringify({ type: "service_account", project_id: "example-project", private_key_id: "0a1b2c", private_key: pair.privateKey, client_email: ROBOT, client_id: "1" }), day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const hit = (over: Partial<Hit> = {}): Hit => ({ day: day(6), term: "acme pricing", page: "https://example.com/pricing", country: "swe", device: "DESKTOP", clicks: 4, shown: 40, position: 3.24, ...over });

let google: FakeGoogle, ann: Browser, vic: Browser, annId: string, off = () => {};
beforeAll(async () => { google = await fakeGoogle(); });
afterAll(async () => { await google.close(); await stop(); });
beforeEach(async () => {
  await reset(); delete world.__frondsightKept; delete world.__frondsightGoogle;
  world.__frondsightOutside = { instead: url => (/(^|\.)googleapis\.com$/.test(url.hostname) ? `http://127.0.0.1:${google.port}` : undefined), wait: async () => {} };
  Object.assign(process.env, { PUBLIC_URL: "https://stats.example.com", GOOGLE_SEARCH_CLIENT_ID: CLIENT, GOOGLE_SEARCH_CLIENT_SECRET: SECRET });
  for (const list of [google.accounts, google.hits, google.codes, google.refresh, google.access, google.keys, google.clients, google.agents] as { clear(): void }[]) list.clear();
  for (const list of [google.asked, google.tokens, google.revoked, google.instead]) list.length = 0;
  Object.assign(google, { counted: day(3), days: null, most: 0 });
  google.clients.set(CLIENT, { secret: SECRET, back: "https://stats.example.com/api/google/search/callback" });
  google.accounts.set("ann", [{ siteUrl: DOMAIN, permissionLevel: "siteOwner" }, { siteUrl: "https://other-customer.test/", permissionLevel: "siteFullUser" }]);
  google.hits.set(DOMAIN, [hit(), hit({ term: "acme cost", clicks: 1, position: 7 }), hit({ term: "how to plan", page: "https://example.com/blog/plan", clicks: 0, shown: 90 }), hit({ term: "<b>x</b>", clicks: 2 })]);
  await makeSite("s1", { hostnames: ["example.com"], currency: "EUR", name: "Acme" });
  const member = await makeMember("ann@example.com"); annId = member.id; ann = await signedIn(member); vic = await signedIn(await makeMember("vic@example.com", "viewer"));
});
afterEach(() => { off(); off = () => {}; for (const name of ["PUBLIC_URL", "GOOGLE_SEARCH_CLIENT_ID", "GOOGLE_SEARCH_CLIENT_SECRET"]) delete process.env[name]; delete world.__frondsightOutside; });

const page = async (who = ann, query: Record<string, string> = {}) => String(await who.show(Sources, { site: "s1" }, { view: "search", ...query })).replaceAll("<!-- -->", "").replaceAll("\u00a0", " ");
const start = async (who = ann, site = "s1") => { const answer = await who.ask(connect, `/api/app/${site}/search/connect`, { site }); return { status: answer.status, to: answer.headers.get("location") ?? "" }; };
const comeBack = async (address: URL | string, who = ann) => { const answer: Response = await who.run(() => back(new Request(address))); expect(answer.status).toBe(303); expect(answer.headers.get("cache-control")).toBe("no-store"); return answer.headers.get("location"); };
const signIn = async (who = ann, site = "s1") => comeBack(google.agree((await start(who, site)).to, "ann"), who);
const connections = () => sql("select site_id, kind from frondsight.outside");

describe("the page of a visit", () => {
  const seen = async (origin: object = {}, entry = "/pricing", who = ann) => {
    await sql("delete from frondsight.events; delete from frondsight.sessions"); const id = "0a1b2c3d-0000-4000-8000-000000000001", at = new Date(Date.now() - 3_600_000);
    await insert("sessions", { id, site_id: "s1", visitor_id: "v", started_at: at, last_at: at, entry_path: entry, pageviews: 1, channel: "Organic search", referrer_host: "google.com", country: "SE", device: "Mobile", ...origin });
    await insert("events", { site_id: "s1", session_id: id, name: "$pageview", source: "browser", path: entry, ts: at });
    const html = String(await who.show(VisitPage, { site: "s1", id })).replaceAll("<!-- -->", ""), copy = await visitText((await siteById("s1"))!, memberView("admin", true), id), told = JSON.stringify(await reportByName("get_visit")!.run((await siteById("s1"))!, { visit_id: id })); expect(html).toContain("Step by step");
    for (const other of [copy, told]) { expect(other).not.toContain("acme"); expect(other).not.toContain("typed"); } return html;
  };
  it("says what many people typed who came to the same page, for a visit from Google and no other", async () => {
    google.hits.set(DOMAIN, [hit({ clicks: 30 }), hit({ term: "acme <b>cost</b>", clicks: 12 }), hit({ term: "acme rare", clicks: 9 })]); expect(await seen()).not.toContain("typed"); await signIn(); google.asked.length = 0;
    const html = await seen(); expect(html).toContain("Google does not say what this person typed."); expect(html).toContain("acme pricing"); expect(html).toContain("acme &lt;b&gt;cost&lt;/b&gt;"); expect(html).not.toContain("acme rare"); expect(await seen({}, "/pricing", vic)).toContain("acme pricing");
    expect(google.asked.length).toBeGreaterThan(0); expect(JSON.stringify(google.asked.map(({ body }) => body))).not.toMatch(/country|device/i);
    for (const origin of [{ referrer_host: "bing.com" }, { referrer_host: null }, { utm_source: "google", utm_medium: "cpc" }]) expect(await seen(origin), JSON.stringify(origin)).not.toContain("typed"); expect(await seen({}, "/other")).not.toContain("typed");
  });
  it("shows the visit without them when Google does not answer", async () => {
    google.hits.set(DOMAIN, [hit({ clicks: 30 })]); await signIn(); google.instead.push(...Array.from({ length: 5 }, () => ({ path: /query$/, give: { status: 503, body: {} } }))); expect(await seen()).not.toContain("typed");
  });
});

describe("the page for search terms", () => {
  it("offers to connect, leads to Google and back, and then shows what people typed", async () => {
    const before = await page(); expect(before).toContain('href="/api/app/s1/search/connect"'); expect(before).toContain("Everybody who sees this site will see the search terms of example.com."); expect(await page(vic)).toContain("An editor or an admin can do that here."); expect(await page(vic)).not.toContain("search/connect");
    const { status, to } = await start(); expect(status).toBe(303); expect(to).toMatch(/^https:\/\/accounts\.google\.com\//); expect(new URL(to).searchParams.get("scope")).toBe("https://www.googleapis.com/auth/webmasters.readonly");
    const address = google.agree(to, "ann"); expect(await comeBack(address)).toBe("/s1/sources?view=search"); expect(await comeBack(address)).toBe("/");
    const shown = await page(); for (const word of ["acme pricing", "acme cost", "example.com with everything below it", "Connected by ann@example.com", "3.2", "Shown, but nobody clicked: 1", "how to plan"]) expect(shown, word).toContain(word);
    expect(shown).toContain("&lt;b&gt;x&lt;/b&gt;"); expect(shown).not.toContain("<b>x</b>"); expect(shown).toMatch(/These numbers reach until/);
    const seen = await page(vic); expect(seen).toContain("acme pricing"); for (const word of ["Disconnect", "ann@example.com"]) expect(seen, word).not.toContain(word);
    for (const [by, word] of [["page", "/pricing"], ["country", "Sweden"], ["device", "Desktop"]]) expect(await page(ann, { by }), by).toContain(word);
    // Google knows days and nothing shorter, so an hour shows its whole day and says so.
    const hour = await page(ann, { from: `${day(6)}T10:00Z`, to: `${day(6)}T11:00Z` }); expect(hour).toContain(`Google counts by the day, so this is ${day(6)}.`); expect(hour).toContain("acme pricing"); expect(shown).not.toContain("Google counts by the day");
    const one = await page(ann, { term: "acme cost", by: "page" }); expect(one).toContain("Back to all terms"); expect(one).toContain("/pricing");
  });

  it("says what a term earned, as the estimate that it is", async () => {
    await signIn(); const at = new Date(Date.now() - 6 * 86_400_000), id = "00000000-0000-4000-8000-000000000001";
    await insert("accounts", { site_id: "s1", id: "acme", created_at: at, first_seen_at: at, last_seen_at: at });
    await insert("sessions", { id, site_id: "s1", visitor_id: "v1", account_id: "acme", started_at: at, last_at: at, pageviews: 1, entry_path: "/pricing", exit_path: "/pricing", channel: "Organic search", referrer_host: "google.com", hostname: "example.com", country: "SE", device: "desktop" });
    await insert("events", { site_id: "s1", ts: new Date(at.getTime() + 60_000), name: "$pageview", source: "browser", visitor_id: "v1", session_id: id, account_id: "acme", path: "/pricing" });
    await insert("events", { site_id: "s1", ts: new Date(at.getTime() + 120_000), name: "invoice_paid", source: "server", account_id: "acme", revenue: 700, currency: "EUR" });
    // Four, one and two of seven clicks on the page that brought 700 euros.
    const shown = await page(); for (const word of ["Estimated revenue", "EUR 400", "EUR 100", "EUR 200", "Google tells nobody who typed what"]) expect(shown, word).toContain(word);
    const pages = await page(ann, { by: "page" }); expect(pages).toContain("EUR 700"); expect(pages).not.toContain("Estimated revenue");
  });

  it("gives the terms to programs only once whoever connected it says so", async () => {
    await signIn(); const site = (await siteById("s1", true))!, asks = (args: object = {}) => reportByName("get_search_terms")!.run(site, args as never) as Promise<any>, seen = new Set<string>();
    expect(await page()).toContain("Programs and assistants may read the terms"); await expect(asks()).rejects.toThrow("not open to programs"); expect(await vic.run(() => letSearchOut("s1", true))).toMatchObject({ ok: false }); await expect(asks()).rejects.toThrow("not open to programs");
    // Another admin did not sign in at Google, so it is not for them to give it away.
    const bea = await signedIn(await makeMember("bea@example.com", "admin", (await sql("select workspace_id from frondsight.sites where id = 's1'"))[0].workspace_id)); expect(await bea.run(() => letSearchOut("s1", true))).toMatchObject({ ok: false }); await expect(asks()).rejects.toThrow("not open to programs");
    expect(await ann.run(() => letSearchOut("s1", true))).toMatchObject({ ok: true }); const all = JSON.parse(JSON.stringify(await asks())); expect(all).toMatchObject({ by: "query", total: { clicks: 7 }, rows: [{ value: "acme pricing", clicks: 4 }, { value: "<b>x</b>", clicks: 2 }, { value: "acme cost", clicks: 1 }], unclicked: [{ value: "how to plan", shown: 90 }] });
    for (const args of [{}, { by: "page", term: "acme pricing" }, { by: "device" }, { filters: { channel: "Email" } }]) expect(odd(JSON.parse(JSON.stringify(await asks(args))), ANSWERS.get_search_terms.answer, "get_search_terms", seen)).toEqual([]);
    expect((await asks({ filters: { channel: "Email" } })).left).toEqual(["channel"]); await ann.run(() => letSearchOut("s1", false)); await expect(asks()).rejects.toThrow("not open to programs");
  });

  it("takes the sentence for a no from its own list, and never from the address", async () => {
    const { to } = await start(), refused = new URL("https://stats.example.com/api/google/search/callback"); refused.searchParams.set("state", new URL(to).searchParams.get("state")!); refused.searchParams.set("error", "access_denied");
    expect(await comeBack(refused)).toBe("/s1/sources?view=search&search=refused"); expect(await page(ann, { search: "refused" })).toContain("You did not agree at Google, so nothing is connected.");
    for (const search of ["<script>alert(1)</script>", "toString", "nothing"]) expect(await page(ann, { search })).not.toContain(search === "nothing" ? "nothing<" : search);
  });

  it("is connected by an admin, in the browser that began it", async () => {
    expect((await start(vic)).status).toBe(403); expect((await start(ann, "none")).status).toBe(404); expect((await start(await signedIn())).status).toBe(401);
    const { to } = await start(), address = google.agree(to, "ann"); expect(await comeBack(address, vic)).toBe("/"); expect(await comeBack(address, await signedIn())).toBe("/login"); expect(await connections()).toEqual([]);
    for (const act of [() => connectSearchWithKey("s1", KEY), () => searchChoices("s1"), () => chooseSearch("s1", DOMAIN), () => checkSearchNow("s1"), () => endSearchConsole("s1")]) expect(await vic.run(act as () => Promise<unknown>)).toMatchObject({ ok: false });
    // Somebody who lost the right while they were at Google changes nothing.
    const second = await start(); await sql("update frondsight.workspace_members set role = 'viewer' where member_id = $1", [annId]); expect(await comeBack(google.agree(second.to, "ann"))).toBe("/"); expect(await connections()).toEqual([]);
  });

  it("takes a key as well, says which address to add, and lets the property be chosen", async () => {
    for (const name of ["GOOGLE_SEARCH_CLIENT_ID", "GOOGLE_SEARCH_CLIENT_SECRET"]) delete process.env[name];
    const offered = await page(); expect(offered).not.toContain("search/connect"); expect(offered).toContain("https://stats.example.com/api/google/search/callback"); expect((await start()).to).toBe("/s1/sources?view=search&search=install");
    google.keys.set(ROBOT, { key: createPublicKey(pair.publicKey), id: "0a1b2c" }); expect(await ann.run(() => connectSearchWithKey("s1", "{}"))).toMatchObject({ ok: false }); expect(await ann.run(() => connectSearchWithKey("s1", KEY))).toEqual({ ok: true });
    const waiting = await page(); expect(waiting).toContain(ROBOT); expect(waiting).not.toContain("BEGIN"); expect(JSON.stringify(await sql("select * from frondsight.outside"))).not.toContain("BEGIN");
    google.accounts.set(ROBOT, [{ siteUrl: DOMAIN, permissionLevel: "siteRestrictedUser" }, { siteUrl: "https://example.com/", permissionLevel: "siteRestrictedUser" }]); await sql("update frondsight.outside set settings = settings - 'wait'");
    const { choices } = await ann.run(() => searchChoices("s1")); expect(choices.map((choice: { siteUrl: string }) => choice.siteUrl).sort()).toEqual(["https://example.com/", DOMAIN].sort());
    expect(await ann.run(() => chooseSearch("s1", "https://evil.test/"))).toMatchObject({ ok: false }); expect(await ann.run(() => chooseSearch("s1", DOMAIN))).toEqual({ ok: true }); expect(await page()).toContain("acme pricing");
    expect(await ann.run(() => endSearchConsole("s1"))).toMatchObject({ ok: true, told: expect.stringContaining("Delete the key in Google Cloud as well") }); expect(await connections()).toEqual([]);
  });
});

describe("the permission at Google", () => {
  const revoked = async () => { await sql("update frondsight.chores set next_at = now() where id = 'search-revoke'"); await runChores("outside", { chores: searchChores, fresh: true }); return google.revoked.length; };
  it("ends with the button, and with its site", async () => {
    await signIn(); expect(await ann.run(() => endSearchConsole("s1"))).toMatchObject({ ok: true, told: expect.stringContaining("Google is told in a moment") }); expect(await revoked()).toBe(1);
    await signIn(); expect(await connections()).toHaveLength(1); expect(await ann.run(() => deleteSite("s1", "Acme"))).toBe("/"); expect(await revoked()).toBe(2);
  });
  it("ends when whoever gave it leaves, and stays while another of their sites uses it", async () => {
    await makeSite("s2", { hostnames: ["example.com"] }); await signIn(); await signIn(ann, "s2"); const jo = await makeMember("jo@example.com"), [{ workspace_id }] = await sql<{ workspace_id: string }>("select workspace_id from frondsight.sites where id = 's1'");
    expect(await ann.run(() => endSearchConsole("s2"))).toMatchObject({ ok: true, told: expect.stringContaining("another site uses it") }); expect(await revoked()).toBe(0); expect(await connections()).toHaveLength(1);
    await sql("update frondsight.workspaces set owner_id = $1", [jo.id]); await removePerson(jo.id, workspace_id, annId); expect(await connections()).toEqual([]); expect(await revoked()).toBe(1);
  });
  it("ends with a place in a workspace, and with an account, of a service", async () => {
    off = hostedOn(); const [{ workspace_id }] = await sql<{ workspace_id: string }>("select workspace_id from frondsight.sites where id = 's1'"), jo = await makeMember("jo@example.com"); await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin')", [workspace_id, jo.id]);
    await sql("insert into frondsight.outside (site_id, service, kind, secret_enc, settings, created_by) values ('s1', 'google_search', 'person', 'x', '{}', $1)", [annId]);
    await sql("update frondsight.workspaces set owner_id = $1 where id = $2", [jo.id, workspace_id]); await removePerson(jo.id, workspace_id, annId); expect(await connections()).toEqual([]); expect(await sql("select 1 from frondsight.chores where id like 'revoke:%'")).toHaveLength(1); expect(typeof deleteAccount).toBe("function");
  });
});
