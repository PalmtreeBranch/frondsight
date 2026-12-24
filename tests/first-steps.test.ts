/** From the address of a website to the first visit: what a new site guesses, what goes along on the way there, and what is said when nothing arrives. */
import { form, signedIn, type Browser } from "./signed-in.ts";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";
import { askForSignup } from "../app/actions/auth.ts";
import { createSite, saveSite } from "../app/actions/site.ts";
import { GET as status } from "../app/api/app/[site]/status/route.ts";
import New from "../app/new/page.tsx";
import SignupPage from "../app/signup/page.tsx";
import WelcomePage from "../app/welcome/page.tsx";
import { InstallStatus } from "../components/app/install-guide.tsx";
import { PolicyRules } from "../components/app/policy-rules.tsx";
import { zoneHere } from "../components/app/time-zone.tsx";
import { hostIn } from "../lib/core/typed.ts";
import { NO_WEBSITE, readable, websiteOf } from "../lib/core/website.ts";
import { siteById } from "../lib/core/sites.ts";
import { search } from "../lib/docs/search.ts";
import { countLeftOut } from "../lib/ingest/left-out.ts";
import { notStored, skip, skippedWritten } from "../lib/ingest/skipped.ts";
import { GUIDES, assistantPrompt, troublePrompt } from "../lib/install.ts";
import { currencyAt } from "../lib/money/guess.ts";
import { COUNTRIES, homeMoney } from "../lib/money/home.ts";
import { ZONES } from "../lib/places/zones.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { additions, POLICIES } from "../lib/policy.ts";
import { LEAD_TAGS } from "../lib/lead-tags.ts";
import { QUEUE, QUEUE_HASH } from "../lib/snippet.ts";
import { PATH_GUIDES, pathTag } from "../lib/through/guides.ts";

let off = () => {};
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn({ SIGNUP: "on", ...over }); };
beforeEach(async () => { await reset(); });
afterEach(() => { off(); off = () => {}; });
afterAll(stop);

const text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([.,?])/g, "$1");
const refused = (error: string) => ({ ok: false, error }), sites = () => sql("select name, hostnames, timezone, currency, account_noun, workspace_id from frondsight.sites order by created_at, id");
const add = (who: Browser, fields: Record<string, string>) => who.run(() => createSite(null, form({ timezone: "Europe/Stockholm", currency: "SEK", ...fields })));
/** The words and the value of each field of a page. */
const page = async (who: Browser, which: any, query: Record<string, string> = {}) => { const html = await who.show(which, {}, query); return { html, words: text(html), field: (name: string) => new RegExp(`<input[^>]*name="${name}"[^>]*>`).exec(html)?.[0].match(/ value="([^"]*)"/)?.[1] }; };

/** One piece of a page, as a browser gets it before anything has run there. */
const piece = (element: ReactElement) => { const html = renderToStaticMarkup(element); return { html, words: text(html) }; };

describe("a new site", () => {
  it("needs the address of its website and nothing else", async () => {
    const ann = await signedIn(await makeMember("ann@example.com"));
    expect(await add(ann, { website: " HTTPS://www.Shop.example:8443/prices?a=1#top " })).toMatch(/^\/shop-example-[a-z0-9]{4}$/);
    expect(await sites()).toEqual([expect.objectContaining({ name: "shop.example", hostnames: ["shop.example"], timezone: "Europe/Stockholm", currency: "SEK", account_noun: "account" })]);
    // It is kept as browsers send it, and called as people write it.
    expect(await add(ann, { website: "Müllerei.example" })).toMatch(/^\/mu-llerei-example-/); expect((await sites())[1]).toMatchObject({ name: "müllerei.example", hostnames: ["xn--mllerei-n2a.example"] });
    // With one letter more than a name may have.
    const long = `${"a".repeat(53)}.example`; expect(await add(ann, { website: long })).toMatch(/^\//); expect((await sites())[2]).toMatchObject({ name: long.slice(0, 60), hostnames: [long] });
  });
  it("is not made from what is no website", async () => {
    const ann = await signedIn(await makeMember("ann@example.com"));
    for (const website of ["", " ", "shop", "localhost", "http://localhost:3000", "127.0.0.1", "[::1]", "2130706433", "<script>alert(1)</script>", "javascript:alert(1)", "mailto:ann@shop.example", "ann@shop.example", "shop example", "a..example", "-a.example", "shop.example'--", `${"a.".repeat(130)}example`]) expect(await add(ann, { website }), website).toEqual(refused(NO_WEBSITE));
    expect(await add(ann, { name: "" })).toEqual(refused("Give the site a name.")); expect(await sites()).toEqual([]);
  });
  it("can still be named and set up by hand, also without a website", async () => {
    const ann = await signedIn(await makeMember("ann@example.com")); expect(await add(ann, { name: "Our app", hostnames: "", currency: "usd", timezone: "UTC", account_noun: "Team" })).toMatch(/^\/our-app-/);
    expect(await sites()).toEqual([expect.objectContaining({ name: "Our app", hostnames: [], currency: "USD", timezone: "UTC", account_noun: "team" })]);
    expect(await add(ann, { name: "Shop", hostnames: "shop.example, https://www.shop.example.org/de" })).toMatch(/^\/shop-/); expect((await sites())[1]).toMatchObject({ name: "Shop", hostnames: ["shop.example", "shop.example.org"] });
  });
  it("leads to the one that has the domain already, and can be made all the same", async () => {
    service(); const [one, two] = [await workspaceIn("active"), await workspaceIn("active")], ann = await signedIn(await makeMember("ann@example.com", "admin", one)); await makeMember("ann@example.com", "admin", two);
    await makeSite("known", { workspace_id: one, name: "Shop", hostnames: ["shop.example", "xn--mllerei-n2a.example"] });
    for (const [website, host] of [["shop.example", "shop.example"], ["www.shop.example/x", "shop.example"], ["müllerei.example", "müllerei.example"]]) expect(await add(ann, { website, workspace: two }), website).toEqual({ ok: true, twin: { id: "known", name: "Shop", host } });
    expect(await add(ann, { name: "Other", hostnames: "other.example shop.example", workspace: two })).toEqual({ ok: true, twin: { id: "known", name: "Shop", host: "shop.example" } }); expect(await sites()).toHaveLength(1);
    expect(await add(ann, { website: "shop.example", workspace: two, again: "yes" })).toMatch(/^\/[a-z2-9]{12}$/); expect((await sites()).map(site => site.workspace_id)).toEqual([one, two]);
    // What stands below a domain is another website, until somebody says otherwise.
    expect(await add(ann, { website: "app.shop.example", workspace: one })).toMatch(/^\/[a-z2-9]{12}$/);
  });
  it("says nothing about sites that somebody may not see, or that are gone", async () => {
    service(); const mine = await workspaceIn("active"), theirs = await workspaceIn("active"), ann = await signedIn(await makeMember("ann@example.com", "admin", mine));
    await makeSite("theirs", { workspace_id: theirs, hostnames: ["shop.example"] }); await makeSite("gone", { workspace_id: mine, hostnames: ["shop.example"], closed_at: new Date() });
    // Somebody who is in for one site there does not learn that there is another.
    await makeSite("only", { workspace_id: theirs, hostnames: ["only.example"] }); await makeMember("ann@example.com", "viewer", theirs, ["only"]);
    expect(await add(ann, { website: "shop.example", workspace: mine })).toMatch(/^\/[a-z2-9]{12}$/); expect(await add(ann, { website: "only.example", workspace: mine })).toMatchObject({ ok: true, twin: { id: "only" } });
  });
});

describe("what a site begins with", () => {
  const money = homeMoney(), at = (zone: string) => currencyAt(zone, money);
  it("is the currency of the place that the browser names", () => {
    for (const [zone, currency] of Object.entries({
      "Europe/Stockholm": "SEK", "Europe/Berlin": "EUR", "Europe/Kyiv": "EUR", "Europe/Kiev": "EUR", "Europe/London": "GBP", "Europe/Zurich": "CHF", "Europe/Istanbul": "TRY", "Asia/Nicosia": "EUR", "Atlantic/Canary": "EUR", "Indian/Reunion": "EUR", "America/New_York": "USD", "America/Toronto": "CAD", "America/Sao_Paulo": "BRL",
      "Asia/Calcutta": "INR", "Asia/Kolkata": "INR", "Asia/Dubai": "USD", "Africa/Lagos": "USD", "Africa/Johannesburg": "ZAR", "Australia/Perth": "AUD", UTC: "EUR", GMT: "EUR", "Etc/GMT+3": "EUR", "": "EUR",
    })) expect(at(zone), zone).toBe(currency);
  });
  it("is one that the European Central Bank has a rate for, in every country", () => {
    const rated = new Set("EUR USD JPY CZK DKK GBP HUF PLN RON SEK CHF ISK NOK TRY AUD BRL CAD CNY HKD IDR ILS INR KRW MXN MYR NZD PHP SGD THB ZAR".split(" ")), named = Object.values(COUNTRIES).flatMap(codes => codes.split(" "));
    expect(Object.keys(COUNTRIES).filter(currency => !rated.has(currency))).toEqual([]); expect(new Set(named).size).toBe(named.length); expect(named.filter(code => !ZONES[code])).toEqual([]);
    for (const zone of Object.values(ZONES).flatMap(names => names.split(" "))) expect(rated.has(at(zone)), zone).toBe(true);
    for (const [currency, codes] of Object.entries(COUNTRIES)) for (const code of codes.split(" ")) for (const zone of ZONES[code].split(" ")) expect(at(zone), zone).toBe(currency);
    // It goes along with the page.
    expect(JSON.stringify(money).length).toBeLessThan(4_000);
  });
});

describe("the time zone of a new site", () => {
  it("is one that the database knows too, by whatever name a browser calls it", async () => {
    const ann = await signedIn(await makeMember("ann@example.com")); let n = 0;
    // As Chrome names them in India, Ukraine, Vietnam, Argentina and Nepal. Many servers only have the new names, and there retention and the accounts of such a site would fail.
    for (const [zone, city, hours] of [["Asia/Calcutta", /^Asia\/(Calcutta|Kolkata)$/, 5.5], ["Europe/Kiev", /^Europe\/(Kiev|Kyiv)$/, 2], ["Asia/Saigon", /^Asia\/(Saigon|Ho_Chi_Minh)$/, 7], ["America/Buenos_Aires", /Buenos_Aires$/, -3], ["Asia/Katmandu", /mandu$/, 5.75], ["Europe/Stockholm", /^Europe\/Stockholm$/, 1], ["UTC", /^UTC$/, 0]] as const) {
      expect(await add(ann, { website: `shop-${++n}.example`, timezone: zone }), zone).toMatch(/^\/shop-/);
      const [made] = await sql("select timezone, extract(epoch from '2026-12-01T00:00Z'::timestamptz at time zone timezone - '2026-12-01'::timestamp) / 3600 as hours from frondsight.sites where hostnames = $1", [[`shop-${n}.example`]]); expect(made.timezone).toMatch(city); expect(Number(made.hours), zone).toBe(hours);
    }
    // Saving the settings does the same, also for a site from before.
    await makeSite("old", { timezone: "Asia/Calcutta" }); expect(await ann.run(() => saveSite("old", form({ name: "Old", timezone: "Asia/Calcutta", currency: "INR" })))).toEqual({ ok: true }); const [old] = await sql("select timezone, now() at time zone timezone as there from frondsight.sites where id = 'old'"); expect(old.timezone).toMatch(/^Asia\/(Calcutta|Kolkata)$/);
    const at = inDays(-1); await insert("accounts", { site_id: "old", id: "a1", created_at: at, first_seen_at: at, last_seen_at: at }); await insert("events", { site_id: "old", name: "made", source: "server", ts: at, account_id: "a1" });
    for (const [name, args] of [["get_retention", {}], ["list_accounts", {}], ["get_account", { account_id: "a1" }]] as const) await expect(siteById("old", true).then(site => reportByName(name)!.run(site!, args as never)), name).resolves.toBeTruthy();
    // A computer that does not say where it is.
    const said = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions"); for (const nothing of ["Etc/Unknown", "", undefined]) { said.mockReturnValue({ timeZone: nothing } as Intl.ResolvedDateTimeFormatOptions); expect(zoneHere()).toBe("UTC"); } said.mockRestore(); expect(zoneHere()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(await add(ann, { website: "other.example", timezone: "Atlantis/Capital" })).toEqual(refused('"Atlantis/Capital" is not a time zone. Write it like Europe/Stockholm.'));
  });
});

describe("the website that somebody wrote down first", () => {
  it("stands in the field of a new site, and in its line of guesses", async () => {
    service(); const ann = await signedIn(await makeMember("ann@example.com", "admin", await workspaceIn("active")));
    for (const [site, shown] of [["shop.example", "shop.example"], ["xn--mllerei-n2a.example", "müllerei.example"], ["https://www.shop.example/x", "shop.example"]]) { const { field, words } = await page(ann, New, { site }); expect(field("website"), site).toBe(shown); expect(words).not.toContain(NO_WEBSITE); }
    const { html, field, words } = await page(ann, New); expect(field("website")).toBe(""); expect(words).toContain("Your website"); expect(html).not.toMatch(/name="(name|hostnames|account_noun)"/);
    // Nothing can be sent before the browser has said where it is.
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  });
  it("is asked for once more when it is none, and never repeated", async () => {
    service(); const ann = await signedIn(await makeMember("ann@example.com", "admin", await workspaceIn("active"))), stranger = await signedIn();
    for (const site of ["<script>alert(1)</script>", "Call 0800 123 456 now", "127.0.0.1", "localhost"]) for (const [who, which] of [[ann, New], [stranger, SignupPage]] as const) {
      const { html, words } = await page(who, which, { site }); expect(words, site).toContain(NO_WEBSITE); expect(html).not.toContain("0800"); expect(html).not.toContain("alert(1)"); expect(words).toContain("Your website");
    }
    const fields = { email: "new@example.com", topic: "" }; expect(await stranger.run(() => askForSignup(null, form({ ...fields, site: "localhost" })))).toEqual(refused(NO_WEBSITE));
    expect(await stranger.run(() => askForSignup(null, form({ ...fields, site: " " })))).toEqual({ ok: true, email: "new@example.com" });
  });
  it("is named on every page on the way, and goes along with the mail", async () => {
    const box = await openMailbox(); service({ SMTP_URL: box.url });
    try {
      const stranger = await signedIn(), { words, field } = await page(stranger, SignupPage, { site: "https://www.müllerei.example/" }); expect(words).toContain("Then you add müllerei.example."); expect(field("site")).toBe("xn--mllerei-n2a.example"); expect((await page(stranger, SignupPage)).words).not.toContain("Then you add");
      await stranger.run(() => askForSignup(null, form({ email: "new@example.com", site: "xn--mllerei-n2a.example", topic: "" }))); await expect.poll(() => box.letters.length, { timeout: 10_000 }).toBe(1);
      // The mail is opened in another browser.
      const token = /[?&]token=([\w-]{43})/.exec(box.letters[0].text)![1], phone = await signedIn(); expect((await page(phone, WelcomePage, { token })).words).toContain("It is for new@example.com. Then you add müllerei.example.");
      // Whoever joins a workspace adds nothing there.
      const acme = await workspaceIn("active", { name: "Acme" }), boss = await makeMember("boss@example.com", "admin", acme); await insert("invitations", { workspace_id: acme, email: "new@example.com", role: "viewer", token_hash: "a", invited_by: boss.id, expires_at: inDays(7) });
      const asked = (await page(phone, WelcomePage, { token })).words; expect(asked).toContain("Join Acme"); expect(asked).not.toContain("Then you add");
    } finally { await box.close(); }
  });
});

describe("a content security policy", () => {
  const ADDRESS = "https://analytics.example.com", book = readFileSync("docs/policy.md", "utf8");
  /** The policy that stands in what is copied. */
  const policyIn = (code: string) => /script-src [^"\n]*/.exec(code)![0];
  it("knows the first line of the script by its hash, whatever a site is made with", () => {
    expect(`sha256-${createHash("sha256").update(QUEUE).digest("base64")}`).toBe(QUEUE_HASH);
    for (const { key, code } of GUIDES) { const lines = code(ADDRESS, "s1", {}); expect(lines.includes(`>${QUEUE}</script>`) || lines.includes(JSON.stringify(QUEUE)) || key === "gtm", key).toBe(true); }
    for (const file of ["docs/tracking.md", "docs/install.md", "docs/own-domain.md", "README.md"]) for (const [, line] of readFileSync(file, "utf8").matchAll(/<script>(window\.frondsight ?= ?window\.frondsight.*?)<\/script>/g)) expect(line, file).toBe(QUEUE);
  });
  it("is let in the same way in the app and in the documentation, for every place where one can stand", () => {
    expect(POLICIES.map(({ key }) => key)).toEqual(["next", "vercel", "netlify", "meta", "nginx", "apache", "wordpress"]); expect(book).toContain(`\`\`\`text\n${additions(ADDRESS)}\n\`\`\``);
    for (const { label, file, language, code } of POLICIES) {
      expect(book, label).toContain(`**${file}**\n\n\`\`\`${language}\n${code(ADDRESS)}\n\`\`\``); expect(book).toContain(`\n### ${label}\n`);
      const policy = policyIn(code(ADDRESS)); expect(policy, label).toContain(`${ADDRESS}; connect-src 'self' ${ADDRESS}`);
      // Beside a hash browsers no longer heed 'unsafe-inline', and the other scripts of the site would stop.
      expect([policy.includes("'unsafe-inline'"), policy.includes(QUEUE_HASH)].filter(Boolean), label).toHaveLength(1);
    }
    JSON.parse(POLICIES.find(({ key }) => key === "vercel")!.code(ADDRESS));
  });
  it("is found by what a browser says, and named in both prompts", () => {
    for (const question of ["csp", "Refused to load the script because it violates the following Content Security Policy directive", "script-src", "content security policy"]) expect(search(question)[0]?.to, question).toMatch(/^\/docs\/policy/);
    const about = { origin: ADDRESS, siteId: "s1", noun: "team", signup: "signup_completed", extras: {} }; for (const prompt of [assistantPrompt(about), troublePrompt({ tag: ADDRESS, siteId: "s1" })]) { expect(prompt).toContain(QUEUE_HASH); expect(prompt).toContain("'unsafe-inline'"); }
    const { words } = piece(createElement(PolicyRules, { origin: ADDRESS })); expect(words).toContain(additions(ADDRESS).split("\n")[0].replace(/ +/g, " ")); expect(words).toContain("next.config.ts");
  });
});

describe("a site while FrondSight does not answer", () => {
  it("goes on, because no script waits for ours, except where it has to run before an app reads its address", () => {
    const ADDRESS = "https://analytics.example.com", how = (code: string) => code.match(/\b(?:async|defer)\b/g) ?? [], HOSTS = { hosts: ["example.com", "example.org"] };
    // A tag manager brings the script by itself, and nothing ever waits for that.
    for (const { key, code } of GUIDES) { const plain = how(code(ADDRESS, "s1", {})); if (key === "gtm" && !plain.length) continue; expect([...new Set(plain)], key).toEqual(["async"]); expect([...new Set(how(code(ADDRESS, "s1", { leads: true, own: true })))], key).toEqual(["async"]); expect([...new Set(how(code(ADDRESS, "s1", HOSTS)))], key).toEqual(["defer"]); }
    for (const guide of PATH_GUIDES) expect(how(pathTag(guide, "s1")), guide.key).toEqual(["async"]); for (const { key, code } of LEAD_TAGS) expect(how(code("Demo", ADDRESS, "s1", true)), key).not.toContain("defer");
    expect(how(assistantPrompt({ origin: ADDRESS, siteId: "s1", noun: "account", signup: "signup", extras: {} }).split("\n").find(line => line.includes("/f.js"))!)).toEqual(["async"]);
    const tags = readdirSync(new URL("../docs/", import.meta.url)).filter(name => name.endsWith(".md")).flatMap(name => [...readFileSync(new URL(`../docs/${name}`, import.meta.url), "utf8").matchAll(/<script\b[^>]*\/f(?:-moved)?\.js"[^>]*>/g)].map(([tag]) => tag)); expect(tags.length).toBeGreaterThan(6);
    for (const tag of tags) expect(how(tag), tag).toEqual([/data-hosts|f-moved/.test(tag) ? "defer" : "async"]);
  });
});

describe("while nothing arrives", () => {
  const ADDRESS = "https://stats.example.com";
  it("says what keeps visits away, in the order of the documentation", async () => {
    const book = readFileSync("docs/tracking.md", "utf8"), part = book.slice(book.indexOf("## When nothing arrives"), book.indexOf("### Let an assistant look for it")), causes = [...part.matchAll(/^\d\. \*\*(.+?)\*\*/gm)].map(([, cause]) => cause);
    const shown = (props: Record<string, unknown>) => piece(createElement(InstallStatus, { siteId: "s1", origin: ADDRESS, ...props } as never));
    const { html, words } = shown({ domains: ["shop.example", "müllerei.example"] }), told = [...html.matchAll(/<li><strong>(.*?)<\/strong>/g)].map(([, cause]) => cause);
    expect(told).toHaveLength(7); expect(causes).toEqual(["Your browser is left out.", "A blocker stops the script.", "Your banner waits for a yes.", "A content security policy forbids it.", "The domain is not on the list.", "Your site still shows an old page.", "The device cannot reach the script."]); expect(told.map(cause => cause.replace(/^This/, "Your"))).toEqual(causes.map(cause => cause.replace(/^The device/, "Your device")));
    expect(words).toContain("Visits count only on shop.example and müllerei.example, with all subdomains."); expect(html).toContain('href="https://shop.example"'); expect(html).toMatch(/<a [^>]*href="https:\/\/shop\.example"[^>]*rel="noreferrer"|<a [^>]*rel="noreferrer"[^>]*href="https:\/\/shop\.example"/);
    // Whoever builds with a website builder tries it in its preview first, and the script says nothing in there.
    expect(words).toContain("The preview of a website builder shows your site in a frame, where they do not count, so try the published one.");
    // An app is named the other way round, and nobody can open it.
    expect(shown({ domains: ["com.example.shop"] }).html).not.toContain("Open your site"); expect(shown({}).words).toContain("This site accepts any domain."); expect(shown({ domains: ["a.example", "b.example", "c.example", "d.example", "e.example", "f.example", "g.example"] }).words).toContain("a.example, b.example, c.example, d.example, e.example and 2 others, with all subdomains.");
    expect(shown({ domains: ["shop.example"], editable: false }).words).not.toContain("Add others under"); expect(shown({ stopped: "Nothing is taken in." }).words).toBe(" Nothing is taken in. ");
  });
  it("has a text for an assistant that goes through the same", () => {
    const prompt = troublePrompt({ tag: "https://stats.shop.example", siteId: "s1", own: true, domains: ["shop.example", "shop.example.org"] });
    expect(prompt).toContain(`<script>${QUEUE}</script>\n<script async src="https://stats.shop.example/f.js" data-site="s1" crossorigin="anonymous"></script>`); expect(prompt).toContain("Visits count only on shop.example, shop.example.org and below."); expect(prompt).not.toMatch(/self-hosted|undefined|null/);
    expect(troublePrompt({ tag: ADDRESS, siteId: "s1", domains: [] })).toContain("Is the site on localhost?"); expect(readFileSync("docs/tracking.md", "utf8")).toContain(troublePrompt({ tag: "https://analytics.example.com", siteId: "your-site-id", domains: ["example.com"] }));
  });
  it("knows how often the exclusions left something out, and not what", async () => {
    const ann = await signedIn(await makeMember("ann@example.com")); await makeSite("s1", { hostnames: ["shop.example"] });
    countLeftOut("s1", "address", new Date()); countLeftOut("s1", "address", new Date()); countLeftOut("s1", "page", new Date()); skip("s1", "refused:other.example"); skip("s1", "property:email"); await skippedWritten();
    expect(await notStored("s1")).toEqual({ refused: [{ name: "other.example", hits: 1 }], dropped: [{ name: "email", hits: 1 }], left: 3 });
    const answer = await ann.ask(status, "/api/app/s1/status", { site: "s1" }); expect(await answer.json()).toMatchObject({ visit: false, left: 3, refused: [{ name: "other.example", hits: 1 }] });
  });
});

describe("the address of a website", () => {
  it("is taken however somebody writes it down", () => {
    for (const [typed, host] of [["example.com", "example.com"], ["  https://www.Example.com/a?b#c ", "example.com"], ["//example.com", undefined], ["www.com", "www.com"], ["www.co.uk", "co.uk"], ["bücher.example.", "xn--bcher-kva.example"], ["example.com:3000", "example.com"], ["сайт.рф", "xn--80aswg.xn--p1ai"], ["http://", undefined], [null, undefined], [{}, undefined]] as const) expect(websiteOf(typed), String(typed)).toBe(host);
    expect([readable("xn--80aswg.xn--p1ai"), readable("example.com")]).toEqual(["сайт.рф", "example.com"]);
  });
  it("is named in the browser as the server will name it, and not before it looks like one", () => {
    for (const typed of ["example.com", "  https://www.Example.com/a?b#c ", "www.co.uk", "example.com:3000", "müllerei.example/preise", "сайт.рф", "app.shop.example"]) expect(hostIn(typed), typed).toBe(readable(websiteOf(typed)!));
    for (const typed of ["", "s", "shop", "shop.", "localhost", "http://", "https://localhost:3000/a.b", "a b.example"]) expect(hostIn(typed), typed).toBe("");
  });
});
