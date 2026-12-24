import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { addOwnName, checkOwnName, removeOwnName, testPath } from "../app/actions/names.ts";
import { GET as asks } from "../app/api/app/[site]/names/route.ts";
import Settings from "../app/[site]/settings/page.tsx";
import { DomainSettings } from "../components/settings/domain.tsx";
import { siteById } from "../lib/core/sites.ts";
import { settledNames } from "../lib/domain/names.ts";
import { leftOf } from "../lib/domain/say.ts";
import { assistantPrompt, GUIDES } from "../lib/install.ts";
import { LEAD_TAGS } from "../lib/lead-tags.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { notePassed, pathKey } from "../lib/through/path.ts";
import { forgetStanding } from "../lib/workspace/standing.ts";
import { homeWorkspace } from "../lib/workspace/workspaces.ts";
import { MadeUpCaddy } from "./caddy.ts";
import { NameServer } from "./name-server.ts";

/** What the page heard when it asked again. */
const asked = vi.hoisted(() => ({ last: { failed: false } as { failed: boolean; signedOut?: boolean } }));
vi.mock("../components/app/use-polling.ts", () => ({ usePolling: () => asked.last }));

const GOAL = "names.acme.net", HERE = "203.0.113.11";
const world = globalThis as unknown as { __frondsightNames?: object; __frondsightTarget?: object; __frondsightWatched?: object };
let dns: NameServer, caddy: MadeUpCaddy, back: () => void, workspace: string, ann: Browser, vic: Browser;
beforeAll(async () => { dns = await NameServer.open(); caddy = await MadeUpCaddy.open(() => true); world.__frondsightNames = { dns: dns.address, caddy: { host: "127.0.0.1", port: caddy.port }, ca: caddy.authority.cert }; back = hostedOn({ OWN_DOMAIN_TARGET: GOAL }); });
beforeEach(async () => {
  await reset(); dns.forget(); caddy.forget(); delete world.__frondsightTarget; delete world.__frondsightWatched; dns.set(GOAL, { a: [HERE] }); dns.set("acme.com", { ns: ["ada.ns.cloudflare.com"] });
  workspace = await workspaceIn("active"); await makeSite("shop", { workspace_id: workspace, hostnames: ["www.acme.com"] });
  [ann, vic] = await Promise.all([signedIn(await makeMember("ann@example.com", "admin", workspace)), signedIn(await makeMember("vic@example.com", "viewer", workspace))]);
});
afterAll(async () => { back(); delete world.__frondsightNames; await Promise.all([dns.close(), caddy.close(), stop()]); });

/** Every word in a part of a page, drawn or not. */
const all = (node: unknown): string => (typeof node === "string" ? node : node && typeof node === "object" ? Object.entries(node).filter(([key]) => !key.startsWith("_")).map(([, value]) => all(value)).join(" ") : "");
/** What somebody reads on a tab, without its tags. The colours of code are spans, and stand between no words. */
const read = async (who: Browser, tab: string) => String(await who.show(Settings, { site: "shop" }, { tab })).replace(/<!--.*?-->|<\/?span[^>]*>/g, "").replace(/<[^>]+>/g, " ").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replace(/\s+/g, " ");
const watch = async (who: Browser) => (await who.ask(asks, "/api/app/shop/names", { site: "shop" })).json();

describe("The tab for a domain of one's own", () => {
  it("leads from the first name to a tag that comes from it, on every page that shows one", async () => {
    expect(await read(ann, "domain")).toContain("Take one that nothing of yours uses yet. It will stand in public lists of certificates."); expect(await read(ann, "install")).toContain('src="https://stats.example.com/f.js"');
    expect(await ann.run(() => addOwnName("shop", "https://Stats.acme.com/"))).toEqual({ ok: true, name: "stats.acme.com" });
    const waiting = await read(ann, "domain"); expect(waiting).toContain("There is no record for stats.acme.com yet."); expect(waiting).toContain("Your domain is managed at Cloudflare. Create this record there:"); expect(waiting).toContain('Set the proxy status to "DNS only".'); expect(waiting).toMatch(new RegExp(`Type CNAME Name stats .*Target ${GOAL.replaceAll(".", "\\.")}`));
    // The record is made, and nobody presses anything.
    dns.set("stats.acme.com", { cname: GOAL }); await sql("update frondsight.site_names set checked_at = now() - interval '9 seconds'"); const { at, names } = await watch(ann); expect(at).toBeGreaterThan(Date.now() - 60_000); expect(names).toMatchObject([{ name: "stats.acme.com", stage: "ready", used: false }]);
    expect(await read(ann, "domain")).toContain('<script defer src="https://stats.acme.com/f.js" data-site="shop" crossorigin="anonymous"></script>');
    const guides = await read(ann, "install"); expect(guides).toContain('src="https://stats.acme.com/f.js" data-site="shop" crossorigin="anonymous"'); expect(guides).not.toContain('src="https://stats.example.com/f.js"');
    // What a server of theirs needs stays where it was.
    expect(await read(ann, "install")).toContain("Copy https://stats.example.com/sdk/frondsight.mjs");
    await sql("update frondsight.site_names set seen_at = now()"); expect(await read(ann, "domain")).toContain("Visits arrive through stats.acme.com.");
    expect(await ann.run(() => removeOwnName("shop", "stats.acme.com"))).toEqual({ ok: true }); expect(await read(ann, "domain")).toMatch(/Put it back Removed\. Its place is free again on /); expect(await read(ann, "install")).toContain('src="https://stats.example.com/f.js"');
  });
  it("shows a viewer how it stands and whom to ask, and neither a button nor the key of the other way", async () => {
    await ann.run(() => addOwnName("shop", "stats.acme.com")); dns.set("stats.acme.com", { cname: GOAL }); await sql("update frondsight.site_names set checked_at = now() - interval '9 seconds'"); const asked = dns.asked.length;
    // Whoever cannot change anything does not send anybody anywhere either.
    expect((await watch(vic)).names).toMatchObject([{ name: "stats.acme.com", stage: "waiting" }]); expect(dns.asked).toHaveLength(asked);
    const raw = String(await vic.show(Settings, { site: "shop" }, { tab: "domain" })), shown = await read(vic, "domain"); expect(shown).toContain("There is no record for stats.acme.com yet."); expect(shown).toContain("Ask ann@example.com"); expect(shown).not.toMatch(/ (Add|Check|Remove|Put it back|Add another name) /); expect(shown).not.toContain("Through your own site"); expect(raw).not.toContain(pathKey("shop")); expect(raw).not.toContain("/p/");
    // The answer of the server holds more than what is drawn: whatever is handed to the browser counts.
    const handed = async (role: string) => all(await DomainSettings({ site: (await siteById("shop"))!, member: { role } as never, origin: "https://stats.example.com" })); expect(await handed("admin")).toContain(pathKey("shop")); expect(await handed("viewer")).not.toContain(pathKey("shop"));
    for (const act of [() => addOwnName("shop", "two.acme.com"), () => checkOwnName("shop", "stats.acme.com"), () => removeOwnName("shop", "stats.acme.com")]) expect(await vic.run(act)).toMatchObject({ ok: false, error: expect.stringContaining("Only an editor or an admin can do this.") });
  });
  it("says nothing of another site that has the name to somebody who is not in for that one", async () => {
    await makeSite("blog", { workspace_id: workspace, hostnames: ["blog.acme.com"] }); const eve = await signedIn(await makeMember("eve@example.com", "editor", workspace, ["blog"])); await ann.run(() => addOwnName("shop", "stats.acme.com"));
    expect(await eve.run(() => addOwnName("blog", "stats.acme.com"))).toEqual({ ok: false, error: "stats.acme.com cannot be used here. Take another name, or ask an admin." });
    expect(await ann.run(() => addOwnName("blog", "stats.acme.com"))).toEqual({ ok: false, error: "Another site of your workspace has stats.acme.com already. Remove it there first, or take another name." });
    expect(await eve.run(() => addOwnName("blog", "count.acme.com"))).toEqual({ ok: true, name: "count.acme.com" });
  });
  it("sends no more questions to name servers that are silent, however many watch and however often", async () => {
    dns.set("stats.acme.com", { silent: true }); await ann.run(() => addOwnName("shop", "stats.acme.com")); const looks = () => dns.asked.filter(question => question === "ns acme.com").length, before = looks();
    await Promise.all([watch(ann), watch(ann), watch(ann)]); await watch(ann); expect(looks() - before).toBe(1); expect((await watch(ann)).names[0].says).toContain("did not answer. We ask again by ourselves.");
  }, 20_000);
  it("sends nobody anywhere for a workspace that is locked, however long its page is open", async () => {
    await ann.run(() => addOwnName("shop", "stats.acme.com")); dns.set("stats.acme.com", { cname: GOAL }); await sql("update frondsight.site_names set checked_at = now() - interval '9 seconds'"); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [workspace]); forgetStanding(workspace);
    const asked = dns.asked.length; expect((await watch(ann)).names).toMatchObject([{ name: "stats.acme.com", stage: "waiting", asleep: true }]); expect(dns.asked).toHaveLength(asked);
  });
  it("does not offer once more what led to a mistake", async () => {
    await ann.run(() => addOwnName("shop", "stats.acme.com")); expect(await read(ann, "domain")).toContain("If the form wants the whole name, that is stats.acme.com.");
    dns.set("stats.acme.com.acme.com", { cname: GOAL }); expect(await ann.run(() => checkOwnName("shop", "stats.acme.com"))).toEqual({ ok: true }); const shown = await read(ann, "domain");
    expect(shown).toContain("Write only stats into the field for the name."); expect(shown).toContain("This is how the record has to look there:"); expect(shown).not.toContain("If the form wants the whole name");
  });
  it("says that it goes on asking only while it does", async () => {
    try {
      asked.last = { failed: true }; expect(await read(ann, "domain")).toContain("The server does not answer right now. We go on asking.");
      asked.last = { failed: true, signedOut: true }; const page = String(await ann.show(Settings, { site: "shop" }, { tab: "domain" })); expect(page).toContain("You are signed out"); expect(page).toContain('href="/login?next=%2Fshop%2Fsettings%3Ftab%3Ddomain"'); expect(page).not.toContain("We go on asking");
    } finally { asked.last = { failed: false }; }
  });
  it("says what is wrong with a name, and how many there can be", async () => {
    const add = async (text: string) => (await ann.run(() => addOwnName("shop", text))) as { ok: boolean; error?: string; name?: string };
    for (const [text, part] of [["acme.com", "is your website"], ["", "Write the name"], ["x".repeat(5_000), "too long"], ["stats.acme.com\0", "cannot be a name"]] as const) expect(await add(text)).toMatchObject({ ok: false, error: expect.stringContaining(part) });
    expect(await add("one.acme.com")).toMatchObject({ ok: true }); expect(await add("One.acme.com")).toMatchObject({ ok: false, error: "one.acme.com is on the list already." });
    for (const name of ["two.acme.com", "three.acme.com"]) await insert("site_names", { site_id: "shop", name }); expect(await add("four.acme.com")).toMatchObject({ ok: false, error: expect.stringMatching(/^A site has room for 3 names/) }); const full = await read(ann, "domain"); expect(full).toContain("Three names are the most for a site."); expect(full).not.toContain("Add another name");
  });
  it("lets go of a name while the workspace is locked, and takes no new one", async () => {
    await insert("site_names", { site_id: "shop", name: "stats.acme.com", state: "good", good_until: inDays(9), certificate_until: inDays(80), try_at: inDays(1) }); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [workspace]); forgetStanding(workspace);
    expect(await ann.run(() => addOwnName("shop", "two.acme.com"))).toMatchObject({ ok: false, error: expect.stringContaining("suspended") }); expect((await watch(ann)).names).toHaveLength(1); expect(await ann.run(() => removeOwnName("shop", "stats.acme.com"))).toEqual({ ok: true });
  });
});

it("The tab does not say that a certificate is on its way when nobody gets one", async () => {
  await insert("site_names", { site_id: "shop", name: "stats.acme.com", state: "good", good_until: inDays(9), checked_at: new Date() }); expect(await read(ann, "domain")).toMatch(/stats\.acme\.com Getting a certificate .* The certificate is on its way, which takes a minute at most\./);
  await sql("update frondsight.site_names set error = 'away'"); expect(await read(ann, "domain")).toMatch(/stats\.acme\.com No certificate yet .* We cannot get its certificate yet, and go on trying\./);
  await sql("update frondsight.site_names set error = null, waits = 'rest', misses = 1, asked_at = now()"); expect(await read(ann, "domain")).toMatch(/stats\.acme\.com No certificate yet .* but the certificate did not come\./);
});
it("The tab promises no new certificate while it says that one has not come", async () => {
  await insert("site_names", { site_id: "shop", name: "stats.acme.com", state: "good", good_until: inDays(9), certificate_until: inDays(60), checked_at: new Date() }); expect(await read(ann, "domain")).toContain("and a new one comes by itself.");
  await sql("update frondsight.site_names set certificate_until = now() + interval '5 days'"); const shown = await read(ann, "domain"); expect(shown).toContain("and a new one has not come yet."); expect(shown).not.toContain("comes by itself.");
});

describe("What programs are told", () => {
  const ask = async (name: string) => (await reportByName(name)!.run((await siteById("shop"))!, {})) as any;
  it("is what the page says, with the record and without the key of the other way", async () => {
    expect(await ask("get_domain")).toEqual({ script: "https://stats.example.com/f.js", takesNames: true, names: [], throughSite: null, open: "https://stats.example.com/shop/settings?tab=domain" }); expect(await ask("get_data_status")).toEqual([]);
    await ann.run(() => addOwnName("shop", "stats.acme.com")); notePassed("shop", true);
    const waiting = await ask("get_domain"); expect(waiting).toMatchObject({ script: "https://stats.example.com/f.js", names: [{ name: "stats.acme.com", state: "waiting", warning: null, records: [{ type: "CNAME", name: "stats.acme.com", value: GOAL }], certificateUntil: null, lastVisit: null }], throughSite: { visitorKnown: false } });
    expect(waiting.names[0].says).toBe((await watch(vic)).names[0].says); expect(JSON.stringify(waiting)).not.toContain(pathKey("shop")); expect(await ask("get_data_status")).toEqual([]);
    dns.set("stats.acme.com", { cname: GOAL }); await sql("update frondsight.site_names set checked_at = now() - interval '9 seconds'"); await watch(ann); await sql("update frondsight.site_names set seen_at = now()");
    expect(await ask("get_domain")).toMatchObject({ script: "https://stats.acme.com/f.js", names: [{ state: "ready", says: "Visits arrive through stats.acme.com.", certificateUntil: expect.any(String), lastVisit: expect.any(String) }] }); expect(await ask("get_data_status")).toEqual([{ name: "stats.acme.com", enabled: true, last_ok_at: expect.any(Date), last_error: null, warnings: [] }]);
    // What explains a number that looks too low.
    await sql("update frondsight.site_names set state = 'lost', error = 'missing'"); expect(await ask("get_data_status")).toEqual([expect.objectContaining({ last_error: expect.stringMatching(/^There is no record for stats\.acme\.com any more\. The script cannot load there, so visits are missing\./) })]); expect((await ask("get_domain")).script).toBe("https://stats.example.com/f.js");
  });
  it("is that there are none, where an install takes no names", async () => { const undo = hostedOn({ OWN_DOMAIN_TARGET: "off" }); try { expect(await ask("get_domain")).toMatchObject({ script: "https://stats.example.com/f.js", takesNames: false, names: [] }); } finally { undo(); } });
});

describe("The way through the site itself", () => {
  const holder = globalThis as unknown as { __frondsightOutside?: { instead(url: URL): string } };
  it("is tested at a domain of the site, by those who may see its key, and not all the time", async () => {
    const asked: string[] = [], server = createServer((request, response) => { asked.push(`${request.method} ${request.headers.host} ${request.url}`); request.resume(); response.writeHead(request.method === "GET" ? 200 : 410, { "content-type": "text/javascript" }).end("console.info('[frondsight] here')"); });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); const { port } = server.address() as { port: number }; holder.__frondsightOutside = { instead: () => `http://127.0.0.1:${port}` };
    try {
      expect(await ann.run(() => testPath("shop", "nginx", "www.acme.com"))).toMatchObject({ ok: true, tried: { tone: "danger", title: "Your site sends an old key" } }); expect(asked).toHaveLength(2);
      for (const [key, address, error] of [["nginx", "https://evil.org", "evil.org is not a domain of this site. Add it under Site first."], ["nginx", "", "Write the address of your site, such as www.example.com."], ["../x", "www.acme.com", "Choose what answers at your domain first."]] as const) expect(await ann.run(() => testPath("shop", key, address))).toEqual({ ok: false, error });
      expect(await vic.run(() => testPath("shop", "nginx", "www.acme.com"))).toMatchObject({ ok: false, error: expect.stringContaining("Only an editor or an admin can do this.") }); expect(asked).toHaveLength(2);
      let last: unknown; for (let i = 0; i < 40; i++) last = await ann.run(() => testPath("shop", "nginx", "")); expect(last).toEqual({ ok: false, error: "That was often enough for now. Try again in a minute." });
    } finally { delete holder.__frondsightOutside; server.close(); delete (globalThis as any).__frondsightLimits; }
  });
  it("can be chosen by whoever may see the key, and offers a report where somebody reads it", async () => {
    const shown = String(await ann.show(Settings, { site: "shop" }, { tab: "domain" })); expect(shown).toContain("What answers at your domain?"); expect(shown).toContain("Choose one"); expect(String(await vic.show(Settings, { site: "shop" }, { tab: "domain" }))).not.toContain("What answers at your domain?");
  });
});

it("tells whoever deletes a site what stays behind at their domain", async () => {
  await insert("site_names", { site_id: "shop", name: "stats.acme.com", state: "good" }); await insert("site_names", { site_id: "shop", name: "typed.acme.com" }); await insert("site_names", { site_id: "shop", name: "old.acme.com", state: "good", gone_at: new Date() });
  expect((await settledNames(["shop", "nobody"])).map(row => row.name)).toEqual(["stats.acme.com"]); expect(leftOf([])).toBeUndefined();
  expect(leftOf(["stats.acme.com"])).toBe("You do not need the DNS record of stats.acme.com after that. Delete it too, and take the tag out of your pages."); expect(leftOf(["a.acme.com", "b.acme.com"])).toContain("the DNS records of a.acme.com and b.acme.com after that. Delete them too"); expect(leftOf(["a", "b", "c", "d"])).toContain("of your 4 names");
});

it("The tab leads to parts of the documentation that exist", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), parts = [...read("docs/own-domain.md").matchAll(/^#+ (.+)$/gm)].map(([, words]) => words.toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s/g, "-"));
  const asked = ["domain", "through"].flatMap(name => [...read(`components/settings/${name}.tsx`).matchAll(/\/docs\/own-domain#([\w-]+)/g)].map(([, part]) => part)); expect(asked).toHaveLength(2); for (const part of asked) expect(parts).toContain(part);
});

describe("A tag that loads from a name of one's own", () => {
  it("keeps the cookies of the site at home, in the spelling of each platform", () => {
    const tag = "https://stats.acme.com", all = GUIDES.map(guide => [guide.key, guide.code(tag, "shop", { own: true, leads: true })] as const);
    for (const [key, code] of all) { if (!code.includes("data-site") && !code.includes("dataset")) continue; expect(code, key).toMatch(["next", "router", "gatsby"].includes(key) ? /crossOrigin="anonymous"/ : /crossorigin/i); expect(code.match(/crossorigin/gi), key).toHaveLength(1); }
    for (const guide of GUIDES) expect(guide.code("https://stats.example.com", "shop", {}), guide.key).not.toMatch(/crossorigin/i);
    expect(LEAD_TAGS.map(item => item.code("Demo", tag, "shop", true)).filter(code => code.includes("/f.js"))).toEqual(['<script defer src="https://stats.acme.com/f.js" data-site="shop" data-track="leads" crossorigin="anonymous"></script>']);
  });
  it("stands in the prompt for an assistant, and the address for servers stays", () => {
    const prompt = assistantPrompt({ origin: "https://stats.example.com", tag: "https://stats.acme.com", siteId: "shop", noun: "team", signup: "signup", extras: { own: true } });
    expect(prompt).toContain('src="https://stats.acme.com/f.js" data-site="shop" crossorigin="anonymous"'); expect(prompt).toContain("allow https://stats.acme.com in script-src and connect-src"); expect(prompt).toContain("https://stats.example.com/sdk/frondsight.mjs"); expect(prompt).not.toContain("https://stats.example.com/f.js");
  });
});

it("A service that takes no names shows the other way only, and nothing that is for whoever runs it", async () => {
  const undo = hostedOn({ OWN_DOMAIN_TARGET: "off" }); try { const shown = await read(ann, "domain"); expect(shown).toContain("Through your own site"); expect(shown).not.toMatch(/OWN_DOMAIN_TARGET|DNS record cannot|With one DNS record|Caddy|At your name/); } finally { undo(); }
});

describe("On an install of one's own", () => {
  const own = async (over: Record<string, string | undefined>, hostnames: string[]) => {
    const undo = hostedOn({ HOSTED: undefined, OWN_DOMAIN_TARGET: undefined, ...over }); try { await makeSite("home", { hostnames }); ann = await signedIn(await makeMember("own@example.com", "admin", await homeWorkspace())); return String(await ann.show(Settings, { site: "home" }, { tab: "domain" })).replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " "); } finally { undo(); }
  };
  it("that lies below the domain of the site there is nothing left to do", async () => { const shown = await own({}, ["www.example.com"]); expect(shown).toContain("The script comes from stats.example.com already, which is below the domain of this site."); expect(shown).toContain("You need this only when something stops the script all the same."); expect(shown).not.toMatch(/ Add | CNAME |cannot make a DNS record/); });
  it.each(["vercel.app", "up.railway.app", "onrender.com"])("at %s it is no nearer to a site at the same platform than anywhere else", async platform => {
    const shown = await own({ PUBLIC_URL: `https://frondsight.${platform}` }, [`acme.${platform}`]); expect(shown).toContain(`The script comes from frondsight.${platform}. For this site that is another domain.`); expect(shown).not.toContain("nothing left to do");
  });
  it("for another domain it says what it takes, and offers nothing that does not run", async () => { const shown = await own({}, ["acme.org"]); expect(shown).toContain("OWN_DOMAIN_TARGET=stats.example.com"); expect(shown).toContain("make a CNAME record for stats.acme.org that leads to stats.example.com"); expect(shown).toContain("add stats.acme.org to the domains of the app there"); expect(shown).not.toContain(" Add "); });
  it("with the setting it takes names like the service, without a limit of three", async () => { const shown = await own({ OWN_DOMAIN_TARGET: GOAL }, ["acme.org"]); expect(shown).toContain("Take one that nothing of yours uses yet."); expect(shown).not.toContain("OWN_DOMAIN_TARGET"); });
  it("with the setting it asks nobody for a name whose script is near already, and lets them have one", async () => { const shown = await own({ OWN_DOMAIN_TARGET: GOAL }, ["www.example.com"]); expect(shown).toContain("The script comes from stats.example.com already, which is below the domain of this site. You need a name of its own only when something stops the script all the same."); expect(shown).not.toContain("It takes two minutes"); expect(shown).toContain(" Add "); });
  it("that nobody outside can reach it says so", async () => { expect(await own({ PUBLIC_URL: "http://localhost:3000" }, ["acme.org"])).toContain("which only this computer or network can reach"); });
});
