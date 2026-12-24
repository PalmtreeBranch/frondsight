import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transformSync } from "esbuild";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { from, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { NETWORKS, writeMmdb } from "./write-mmdb.ts";
import { isPublic, serverChecks } from "../lib/checks.ts";
import { ownPath, signInPath } from "../lib/auth/rules.ts";
import { publicUrl } from "../lib/core/env.ts";
import { PEER_HEADER, rememberPeers } from "../lib/core/peer.ts";
import { forgetSite, siteById } from "../lib/core/sites.ts";
import { an } from "../lib/format.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { assistantPrompt, EXTRAS, GUIDES } from "../lib/install.ts";
import { lookAgain } from "../lib/places/file.ts";
import { setupState } from "../lib/setup.ts";
import { proxy } from "../proxy.ts";

const ME = "81.2.69.142";
beforeEach(async () => { await reset(); rememberPeers(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
afterAll(stop);

describe("the address people use", () => {
  const as = (value: string) => { vi.stubEnv("PUBLIC_URL", value); return publicUrl(); };
  it("is put right when it is written a little wrong", () => {
    for (const text of ["https://analytics.example.com", "https://analytics.example.com/", " https://Analytics.Example.com/login ", "analytics.example.com"]) expect(as(text), text).toBe("https://analytics.example.com");
    expect(as("http://10.0.0.4:3000/")).toBe("http://10.0.0.4:3000");
    for (const text of ["", "  ", "ftp://example.com", "https://", "not an address"]) expect(as(text), text).toBe("");
  });
  it("is the one a form came from, also when a proxy changed the host, and no other site can say so", () => {
    vi.stubEnv("PUBLIC_URL", "https://analytics.example.com");
    const host = (origin?: string) => proxy(new NextRequest("http://127.0.0.1:3000/login", { method: "POST", headers: { host: "127.0.0.1:3000", ...(origin ? { origin } : {}) } })).headers.get("x-middleware-request-x-forwarded-host");
    expect(host("https://analytics.example.com")).toBe("analytics.example.com");
    for (const other of ["https://evil.example", "http://analytics.example.com", "https://analytics.example.com.evil.example", "null", undefined]) expect(host(other), other).toBeNull();
    vi.stubEnv("PUBLIC_URL", "");
    expect(host("https://analytics.example.com")).toBeNull();
  });
  it("leads to the page for nothing found when its percent signs mean nothing", () => {
    const leads = (path: string) => proxy(new NextRequest(`https://analytics.example.com${path}`)).headers;
    // A widget stands in somebody else's page: nothing at all is better there than one of our pages, and our rules would keep it out of the frame.
    for (const path of ["/widget/%zz", "/widget/%"]) { const answer = proxy(new NextRequest(`https://analytics.example.com${path}`)); expect(answer.status, path).toBe(404); expect(answer.headers.get("x-middleware-rewrite"), path).toBeNull(); }
    expect(leads("/widget/abc%2Ddef").get("x-middleware-next")).toBe("1"); expect(leads("/widget/abc%2Ddef").get("content-security-policy")).toBeNull();
    for (const path of ["/%", "/100%off?x=1", "/share/%E0%A4%A"]) { expect(leads(path).get("x-middleware-rewrite"), path).toBe("https://analytics.example.com/_not-found"); expect(leads(path).get("content-security-policy"), path).toContain("script-src 'self' 'nonce-"); }
    for (const path of ["/", "/demo?x=%", "/%E2%82%AC", "/100%25off"]) expect(leads(path).get("x-middleware-rewrite"), path).toBeNull();
  });
  it("is public only when a service on the internet can come there", () => {
    for (const yes of ["https://analytics.example.com", "https://81.2.69.142"]) expect(isPublic(yes), yes).toBe(true);
    for (const no of ["http://analytics.example.com", "https://analytics.example.com:8443", "https://localhost", "https://10.0.0.4", "https://[fd00::1]", "https://frondsight", "https://frondsight.local"]) expect(isPublic(no), no).toBe(false);
  });
  it("is never left through a crafted sign-in link", () => {
    expect(ownPath("/demo/funnels?range=90d")).toBe("/demo/funnels?range=90d");
    for (const bad of ["https://evil.example", "//evil.example/x", "/\\evil.example", "/\t/evil.example", "/demo/..//evil.example", "/.//evil.example", "/%2e/\\evil.example", "javascript:alert(1)", "demo", "", undefined, null, `/${"a".repeat(5_000)}`]) expect(ownPath(bad), String(bad).slice(0, 40)).toBeUndefined();
    expect(signInPath("/demo?range=7d&x=1")).toBe("/login?next=%2Fdemo%3Frange%3D7d%26x%3D1");
    expect(signInPath("//evil.example")).toBe("/login");
    expect(signInPath("/")).toBe("/login");
  });
});

describe("this server", () => {
  /** What the settings page says about one thing, for somebody whose browser came this way. */
  const says = async (name: string, headers: Record<string, string>, env: Record<string, string> = {}) => {
    for (const [key, value] of Object.entries({ PUBLIC_URL: "https://analytics.example.com", TRUSTED_PROXY_HOPS: "", CLIENT_IP_HEADER: "", ...env })) vi.stubEnv(key, value);
    const found = (await serverChecks(new Headers({ host: "analytics.example.com", "x-forwarded-proto": "https", ...headers }))).find(check => check.name === name)!;
    return `${found.state}: ${found.text}`;
  };
  const through = (list: string, peer = "172.18.0.3") => ({ [PEER_HEADER]: peer, "x-forwarded-for": list });

  it("tells whether visitors can be told apart, and which setting puts it right", async () => {
    const addresses = (headers: Record<string, string>, env?: Record<string, string>) => says("Visitor addresses", headers, env);
    expect(await addresses(through(ME))).toMatch(`good: You arrive from ${ME}.`);
    expect(await addresses({ [PEER_HEADER]: ME })).toMatch(`good: You arrive from ${ME}.`);
    expect(await addresses({ ...through("172.70.12.3"), "cf-connecting-ip": ME })).toMatch(`good: You arrive from ${ME}.`);
    // Another service on the internet, by itself and with a proxy behind it.
    expect(await addresses(through(ME, "151.101.1.7"))).toMatch(/^look: You seem to arrive from 151\.101\.1\.7, .* TRUSTED_PROXY_HOPS=1\b/);
    expect(await addresses(through(ME, "151.101.1.7"), { TRUSTED_PROXY_HOPS: "1" })).toMatch("good");
    expect(await addresses(through(`${ME}, 151.101.1.7`))).toMatch(/^look: .* TRUSTED_PROXY_HOPS=2\b/);
    expect(await addresses(through(`${ME}, 10.0.0.2`))).toMatch(/^look: You seem to arrive from 10\.0\.0\.2, .* TRUSTED_PROXY_HOPS=2\b/);
    expect(await addresses(through(`${ME}, 10.0.0.2`), { TRUSTED_PROXY_HOPS: "2" })).toMatch("good");
    // With more proxies trusted than there are, a visitor could write an address of their choice.
    expect(await addresses(through(ME), { TRUSTED_PROXY_HOPS: "2" })).toMatch(/^look: TRUSTED_PROXY_HOPS is 2, and only 1 proxy stands in front\. .*Set it to 1\.$/);
    // A proxy that passes nothing on.
    expect(await addresses({ [PEER_HEADER]: "172.18.0.1" })).toMatch(/^look: You arrive from .*X-Forwarded-For/);
    expect(await addresses({ host: "localhost:3000", [PEER_HEADER]: "127.0.0.1" }).catch(() => "nothing")).toBe("nothing");
  });

  it("notices when several visitors share an address inside the network, and stores no address", async () => {
    const site = await makeSite("s1", { hostnames: ["example.com"] }), hit = { s: "s1", n: "$pageview", u: "https://example.com/" };
    for (const browser of ["130", "131", "132"]) expect(await recordBrowserHit(site, hit, from("172.18.0.1", UA.replace("131", browser)))).toBe("ok");
    expect(await says("Visitor addresses", through(ME))).toMatch(/^look: Several visitors came from 172\.18\.0\.1 today and count as one/);
    const tables = await sql("select table_name as name from information_schema.tables where table_schema = 'frondsight'");
    for (const { name } of tables) expect((await sql(`select count(*) as n from frondsight.${name} t where t::text like '%172.18.0.1%'`))[0].n, name).toBe(0);
  });

  it("says where places come from, and asks when nearly everybody seems to live in one city", async () => {
    const good = through(ME), places = async (env: Record<string, string> = {}) => { for (const name of ["PLACES", "PLACE_HEADERS"]) vi.stubEnv(name, env[name] ?? ""); lookAgain(); return says("Places", good); };
    expect(await places()).toBe("off: Only the country of a visitor is known. For regions and cities set PLACES=dbip, or PLACE_HEADERS when a network in front knows them.");
    expect(await places({ PLACES: "/nowhere.mmdb" })).toMatch(/^look: Only the country\. .*PLACES is "\/nowhere\.mmdb", and there is no such file\./);
    expect(await places({ PLACE_HEADERS: "cloudflare" })).toBe("good: From the headers of Cloudflare.");
    expect(await places({ PLACE_HEADERS: "akamai" })).toMatch(/^look: Only the country\. PLACE_HEADERS is "akamai"/);
    const path = join(mkdtempSync(join(tmpdir(), "places-")), "small.mmdb"); writeFileSync(path, writeMmdb(NETWORKS));
    expect(await places({ PLACES: path })).toBe("good: DB-IP City Lite, December 2026.");
    // Two sites, and one of them behind something that hides its visitors. Forty-nine are too few to ask, and so are nine in ten.
    await makeSite("s1", { name: "Shop" }); await makeSite("s2", { name: "Blog" });
    const come = (site: string, city: string | null, many: number) => sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, country, region, city, entry_path, exit_path) select gen_random_uuid(), $1, 'd' || n, now() - n * interval '1 minute', now(), 'SE', 'Skåne', $2, '/', '/' from generate_series(1, $3::int) n", [site, city, many]);
    await come("s1", "Malmö", 49); await come("s1", null, 30); await come("s2", "Malmö", 90); await come("s2", "Lund", 10);
    expect(await places({ PLACES: path })).toMatch("good");
    await come("s1", "Malmö", 1);
    expect(await places({ PLACES: path })).toBe("look: DB-IP City Lite, December 2026. 100% of the latest visits to Shop came from Malmö, Skåne, Sweden. Is something in front of this server hiding who they are? If so, it has to pass on the address of each visitor in X-Forwarded-For.");
    await sql("update frondsight.sessions set started_at = started_at - interval '8 days'");
    expect(await places({ PLACES: path })).toMatch("good");
    lookAgain();
  });

  it("looks up the address, https, the timer, email and the database", async () => {
    const good = through(ME);
    expect(await says("Address", good)).toBe("good: https://analytics.example.com");
    expect(await says("Address", good, { PUBLIC_URL: "" })).toMatch("look: PUBLIC_URL is not set.");
    expect(await says("Address", good, { PUBLIC_URL: "https://old.example.com" })).toMatch("look: PUBLIC_URL says old.example.com, and you are here through analytics.example.com.");
    expect(await says("Https", good)).toMatch("good");
    expect(await says("Https", { ...good, "x-forwarded-proto": "http" }, { PUBLIC_URL: "http://analytics.example.com" })).toMatch("look: This address is not encrypted");
    expect(await says("Background work", good)).toMatch("good");
    expect(await says("Background work", good, { SCHEDULER: "off", CRON_SECRET: "" })).toMatch(/^look: .*nothing syncs/);
    await sql("insert into frondsight.chores (id, failed, error, next_at) values ('rates', 3, 'Nobody answered in time.', now())");
    const work = (await serverChecks(new Headers({ host: "analytics.example.com" }))).filter(check => check.name === "Background work");
    expect(work.map(check => `${check.state}: ${check.text}`).slice(1)).toEqual([`look: "rates" goes wrong again and again, and is tried again by itself. It says: Nobody answered in time.`]);
    expect(await says("Email", good, { SMTP_URL: "", MAIL_FROM: "" })).toMatch("off: Set SMTP_URL");
    expect(await says("Email", good, { SMTP_URL: "smtp://localhost", MAIL_FROM: "a@example.com" })).toMatch("good");
    expect(await says("Database", good)).toMatch(/^good: Postgres \d+.*FrondSight takes up \d/);
  });
});

describe("setting up", () => {
  it("ticks off what has been done", async () => {
    const site = await makeSite("s1", { hostnames: ["example.com"] }), none = { events: false, visit: false, account: false, server: false, money: false, paid: false, recurring: false, past: false, funnel: false, alert: false, lead: null, refused: [], left: 0 };
    expect(await setupState(site)).toEqual(none);
    await recordBrowserHit(site, { s: "s1", n: "$pageview", u: "https://other.example/" }, from());
    await vi.waitFor(async () => expect(await setupState(site)).toEqual({ ...none, refused: [{ name: "other.example", hits: 1 }] }), { timeout: 3_000 });
    await recordBrowserHit(site, { s: "s1", n: "$pageview", u: "https://example.com/" }, from());
    expect(await setupState(site)).toMatchObject({ events: true, visit: true, account: false, money: false });
    await recordIdentify(site, { accountId: "org_1" });
    expect(await setupState(site)).toMatchObject({ account: true, money: false });
    await recordServerEvents(site, [{ event: "invoice_paid", accountId: "org_1", revenue: 10 }]);
    expect(await setupState(site)).toMatchObject({ account: true, money: true, paid: true, recurring: false, funnel: false, alert: false, lead: null });
    await recordBrowserHit(site, { s: "s1", n: "lead", u: "https://example.com/", p: { kind: "Phone" } }, from());
    expect(await setupState(site)).toMatchObject({ lead: { kind: "Phone", at: expect.stringMatching(/^\d{4}-/) } });
  });

  it("lets the API see at once what was changed on a page, although each has its own copy of the code", async () => {
    const site = await makeSite("s1", { hostnames: ["example.com"] });
    vi.resetModules();
    const api = await import("../lib/core/sites.ts");
    expect(api.siteById).not.toBe(siteById);
    expect((await api.siteById(site.id))!.hostnames).toEqual(["example.com"]);
    await sql("update frondsight.sites set hostnames = '{example.com,other.example}'");
    expect((await api.siteById(site.id))!.hostnames).toEqual(["example.com"]);
    forgetSite(site.id);
    expect((await api.siteById(site.id))!.hostnames).toEqual(["example.com", "other.example"]);
  });

  it("gives code for every kind of site that can be pasted as it is", () => {
    const origin = "https://analytics.example.com", all = Object.fromEntries(EXTRAS.map(({ key }) => [key, true]));
    for (const { key, language, code } of GUIDES) for (const extras of [{}, all]) {
      const text = code(origin, "acme-x1", extras);
      expect(text, key).toContain(`${origin}/f.js`);
      expect(text, key).toContain("acme-x1");
      expect(/leads outbound downloads forms/.test(text) && /data-payments/.test(text) && /data-hash/.test(text), key).toBe(extras === all);
      if (language === "tsx" || language === "ts") expect(() => transformSync(text, { loader: language }), key).not.toThrow();
      else for (const [, script] of text.matchAll(/<script(?: is:inline)?>([\s\S]*?)<\/script>/g)) expect(() => new Function(script), key).not.toThrow();
    }
    const prompt = assistantPrompt({ origin, siteId: "acme-x1", noun: "organisation", signup: "signup_completed", extras: all });
    for (const part of [`src="${origin}/f.js"`, 'data-payments="true"', "an organisation", `${origin}/sdk/frondsight.mjs`, '"signup_completed"', 'data-frondsight-lead="Demo request"', 'name="frondsight_visit"', "analytics.lead(", "only if no payment provider such as Stripe is connected"]) expect(prompt).toContain(part);
  });

  it("chooses between a and an", () => {
    expect(["account", "organisation", "company", "user", "unit", "umbrella", "workspace"].map(an)).toEqual(["an account", "an organisation", "a company", "a user", "a unit", "an umbrella", "a workspace"]);
  });
});
