import { Resolver } from "node:dns/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { GET as asks } from "../app/internal/ask/route.ts";
import { messages } from "../lib/chores/messages.ts";
import { names as chore } from "../lib/chores/names.ts";
import { closeSite } from "../lib/workspace/close.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { forgetAllowed, isAllowed } from "../lib/domain/allowed.ts";
import { certify, MOST, tend } from "../lib/domain/certificate.ts";
import { hostOf, lookAt, proofName, proofOf, type State } from "../lib/domain/look.ts";
import { proposal, readName, target } from "../lib/domain/name.ts";
import { addName, look, nameOf, namesOf, noteName, removeName, tagOrigin } from "../lib/domain/names.ts";
import { viewOf } from "../lib/domain/say.ts";
import { date } from "../lib/format.ts";
import { MadeUpCaddy } from "./caddy.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import { NameServer, type Records } from "./name-server.ts";

const GOAL = "names.acme.net", HERE = "203.0.113.11", OURS = "https://stats.example.com", MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** Everything about names in one place, for what cannot be asked of the internet. */
const world = globalThis as unknown as { __frondsightNames?: object; __frondsightTarget?: object; __frondsightThrough?: Map<string, number> };
let dns: NameServer, caddy: MadeUpCaddy, box: Mailbox, back: () => void, jo: string;

beforeAll(async () => {
  dns = await NameServer.open(); caddy = await MadeUpCaddy.open(async name => (await asks(new Request(`http://web:3000/internal/ask?domain=${name}`))).status === 200); box = await openMailbox();
  world.__frondsightNames = { dns: dns.address, caddy: { host: "127.0.0.1", port: caddy.port }, ca: caddy.authority.cert };
  back = hostedOn({ OWN_DOMAIN_TARGET: GOAL, SMTP_URL: box.url });
});
beforeEach(async () => {
  await reset(); forgetAllowed(); dns.forget(); caddy.forget(); box.letters.length = 0; delete world.__frondsightTarget; delete world.__frondsightThrough;
  dns.set(GOAL, { a: [HERE], caa: [["issue", "letsencrypt.org"]] }); dns.set("acme.com", { ns: ["ada.ns.cloudflare.com"] });
  jo = (await makeMember("jo@example.com", "admin", null)).id;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => { back(); delete world.__frondsightNames; await Promise.all([dns.close(), caddy.close(), box.close(), stop()]); });

/** A site in a workspace of its own, whose people get its messages. */
async function customer(id: string, extra: Record<string, unknown> = {}): Promise<Site> {
  const workspace_id = extra.workspace_id as string ?? await workspaceIn("active"), email = `${id}@example.com`;
  await makeMember(email, "admin", workspace_id);
  return makeSite(id, { hostnames: [`${id}.example.org`], alert_emails: [email], ...extra, workspace_id });
}
const lead = (name: string, to = GOAL, more: Records = {}) => dns.set(name, { cname: to, ...more });
const view = async (site: Site, name = "stats.acme.com") => { const row = (await namesOf(site.id)).find(item => item.name === name); return row && viewOf(row, GOAL, "UTC"); };
/** What has arrived by mail, once everything that waits to be sent has gone. */
async function letters() { await messages.run(null, { state: {}, now: new Date(), signal: AbortSignal.timeout(20_000) }); return box.letters; }
/** As if everything about this name had happened so much earlier. */
const earlier = (ms: number, name = "stats.acme.com") => sql(`update frondsight.site_names set ${["checked_at", "good_until", "certificate_until", "try_at", "gone_at", "created_at", "absent_at", "asked_at", "seen_at"].map(column => `${column} = ${column} - $2 * interval '1 millisecond'`).join(", ")},
  found = case when found ? 'since' then jsonb_set(found, '{since}', to_jsonb(((found->>'since')::timestamptz - $2 * interval '1 millisecond')::text)) else found end where name = $1`, [name, ms]).then(forgetAllowed);
/** Enters a name, makes the record, and waits until everything is done. */
async function ready(site: Site, name = "stats.acme.com") { await addName(site, jo, name); await look(site.id, name); lead(name); await tend(site.id, name, 8_000); expect((await view(site, name))!.stage).toBe("ready"); }

describe("What somebody types", () => {
  const site = ["www.acme.com"];
  it.each([
    ["stats.acme.com", "stats.acme.com"], [" https://Stats.Acme.com./f.js?x=1#y ", "stats.acme.com"], ["stats.acme.com:443", "stats.acme.com"], ["a.b.c.acme.co.uk", "a.b.c.acme.co.uk"], ["stats.bücher.example.com", "stats.xn--bcher-kva.example.com"], ["stats.shop.acme.com", "stats.shop.acme.com"],
  ])("%j is %s", (typed, name) => expect(readName(typed, site)).toBe(name));
  it.each([
    ["", "Write the name"], ["   ", "Write the name"], ["*.acme.com", "A star stands for many names"], ["my_stats.acme.com", 'with "_" in it'], ["203.0.113.7", "address of a server"], ["::1", "address of a server"], ["[2001:db8::1]", "address of a server"], ["https://203.0.113.7/f.js", "address of a server"], ["2130706433.0x7f", "cannot be a name"],
    ["localhost", "Nobody on the internet finds"], ["stats", "Nobody on the internet finds"], ["stats.acme.local", "Nobody on the internet finds"], ["stats.acme.internal", "Nobody on the internet finds"], ["stats.example.com", "address of ours"], ["x.names.acme.net", "address of ours"],
    ["acme.webflow.io", "belongs to Webflow"], ["stats.acme.myshopify.com", "belongs to Shopify"], ["acme.com", "is your website"], ["www.acme.com", "is your website"], ["other.com", "Take a name below it, such as stats.other.com"], ["www.other.com", "where people look for a website"],
    ["stats acme.com", "cannot be a name"], ["stats..acme.com", "cannot be a name"], ["-stats.acme.com", "cannot be a name"], ["stats.acme.com\nfoo", "cannot be a name"], [`${"a".repeat(64)}.acme.com`, "too long"], [`${"a.".repeat(130)}acme.com`, "too long"], ["x".repeat(5_000), "too long"], ["a.b.c.d.e.f.g.h.i.acme.com", "too long"],
    ["<b>.acme.com", "cannot be a name"], [null, "Write the name"], [undefined, "Write the name"],
  ])("%j is refused, with the way out", (typed, part) => { expect(() => readName(typed as string, site)).toThrow(part); expect(() => readName(typed as string, site)).toThrow(/stats\.|below that one/); });
  it("is proposed from the first address of the site that can have such a name", () => {
    expect(proposal(["www.acme.com", "acme.org"])).toBe("stats.acme.com"); expect(proposal(["localhost", "acme.webflow.io", "shop.acme.com"])).toBe("stats.shop.acme.com"); expect(proposal([])).toBe(""); expect(proposal(["localhost"])).toBe("");
  });
});

describe("The name that customers point to", () => {
  const set = (over: Record<string, string | undefined>) => hostedOn({ OWN_DOMAIN_TARGET: undefined, ...over });
  it.each([
    [{}, "stats.example.com"], [{ OWN_DOMAIN_TARGET: "Names.Acme.net." }, "names.acme.net"], [{ OWN_DOMAIN_TARGET: "https://names.acme.net/" }, "names.acme.net"], [{ OWN_DOMAIN_TARGET: "off" }, ""], [{ PUBLIC_URL: "http://stats.example.com" }, ""], [{ PUBLIC_URL: undefined }, ""],
    [{ HOSTED: undefined }, ""], [{ HOSTED: undefined, OWN_DOMAIN_TARGET: "names.acme.net" }, "names.acme.net"], [{ VERCEL: "1" }, ""], [{ VERCEL: "1", OWN_DOMAIN_TARGET: "names.acme.net" }, "names.acme.net"],
  ])("with %j is %j", (over, name) => { const undo = set(over); try { expect(target()).toBe(name); } finally { undo(); } });
  it("is none when the setting is no name, and says so once", () => {
    const undo = set({ OWN_DOMAIN_TARGET: "localhost" }), warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try { expect(target()).toBe(""); expect(target()).toBe(""); expect(warn).toHaveBeenCalledOnce(); } finally { undo(); }
  });
});

describe("Where a name leads", () => {
  const cases: [name: string, records: Record<string, Records>, state: State | "silent", seen?: object][] = [
    ["CNAME to us", { "x.acme.com": { cname: GOAL } }, "good"],
    ["CNAME to us, written differently", { "x.acme.com": { cname: "Names.Acme.Net." } }, "good"],
    ["CNAME to a name that leads to us", { "x.acme.com": { cname: "hop.acme.com" }, "hop.acme.com": { cname: GOAL } }, "good"],
    ["the provider turned the alias into our address", { "x.acme.com": { a: [HERE] } }, "good"],
    ["no record", {}, "missing"],
    ["a name that is there without an address", { "x.acme.com": { txt: ["hello"] } }, "missing"],
    ["somebody else's service", { "x.acme.com": { cname: "cdn.example.net" }, "cdn.example.net": { a: ["198.51.100.20"] } }, "elsewhere", { to: "cdn.example.net" }],
    ["a target with a typing mistake", { "x.acme.com": { cname: "namse.acme.net" } }, "elsewhere", { to: "namse.acme.net" }],
    ["another server", { "x.acme.com": { a: ["198.51.100.20"] } }, "elsewhere", { to: "198.51.100.20" }],
    ["us and another server", { "x.acme.com": { a: [HERE, "198.51.100.20"] } }, "elsewhere", { to: "198.51.100.20" }],
    ["an old IPv6 address beside ours", { "x.acme.com": { a: [HERE], aaaa: ["2a00:1450::5"] } }, "ipv6", { to: "2a00:1450::5" }],
    ["an IPv6 address alone", { "x.acme.com": { aaaa: ["2a00:1450::5"] } }, "elsewhere"],
    ["the domain added to the target", { "x.acme.com": { cname: `${GOAL}.acme.com` } }, "doubled", { to: `${GOAL}.acme.com` }],
    ["the domain added to the name", { "x.acme.com.acme.com": { cname: GOAL } }, "doubled"],
    ["behind Cloudflare's proxy", { "x.acme.com": { a: ["104.20.23.154"], aaaa: ["2606:4700:10::6814:179a"] } }, "proxied"],
    ["somebody else's service at Cloudflare", { "x.acme.com": { cname: "shop.example.net" }, "shop.example.net": { a: ["104.20.23.154"] } }, "elsewhere", { to: "shop.example.net" }],
    ["the record for all names, as many hosts make one", { "*.acme.com": { a: ["198.51.100.20"] } }, "elsewhere", { to: "198.51.100.20", star: true }],
    ["the record for all names, at a host with many addresses", { "x.acme.com": { a: ["198.51.100.20"], aaaa: ["2a00:1450:1::5"] }, "*.acme.com": { a: ["198.51.109.77"] } }, "elsewhere", { to: "198.51.100.20", star: true }],
    ["the alias for all names", { "*.acme.com": { cname: "park.example.net" }, "park.example.net": { a: ["198.51.100.20"] } }, "elsewhere", { to: "park.example.net", star: true }],
    ["the record for all names behind Cloudflare's proxy", { "*.acme.com": { a: ["104.20.23.154"] } }, "proxied", { star: true }],
    ["a service of theirs beside a record for all names", { "x.acme.com": { cname: "shop.example.net" }, "*.acme.com": { cname: "park.example.net" } }, "elsewhere", { to: "shop.example.net" }],
    ["a server of theirs beside a record for all names", { "x.acme.com": { a: ["192.0.2.20"] }, "*.acme.com": { a: ["198.51.100.20"] } }, "elsewhere", { to: "192.0.2.20" }],
    ["CNAME to us beside a record for all names", { "x.acme.com": { cname: GOAL }, "*.acme.com": { a: ["198.51.100.20"] } }, "good"],
    ["an address of ours in a domain that allows another authority only", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "pki.goog"], ["issue", "sectigo.com; policy=ev"]] } }, "caa", { only: ["pki.goog", "sectigo.com"] }],
    ["a domain that allows nobody", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", ";"]] } }, "caa", { only: [] }],
    ["a CNAME, for which our own rules count", { "x.acme.com": { cname: GOAL }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "pki.goog"]] } }, "good"],
    ["rules that allow us with a condition", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "letsencrypt.org; validationmethods=http-01"]] } }, "good"],
    ["rules that allow our authority for the account of somebody else", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "letsencrypt.org; accounturi=https://acme.example.com/acct/1"], ["issue", "pki.goog"], ["issue", "pki.goog; x=1"]] } }, "caa", { only: ["letsencrypt.org", "pki.goog"] }],
    ["rules that allow our authority for another kind of check", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "letsencrypt.org;ValidationMethods=dns-01"]] } }, "caa", { only: ["letsencrypt.org"] }],
    ["a second rule that allows us beside such a one", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "letsencrypt.org; accounturi=https://acme.example.com/acct/1"], ["issue", "letsencrypt.org"]] } }, "good"],
    ["rules that only say where to complain", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["iodef", "mailto:x@acme.com"]] } }, "good"],
  ];
  it.each(cases)("%s", async (_, records, state, seen = {}) => {
    for (const [name, record] of Object.entries(records)) dns.set(name, record);
    const found = await lookAt("x.acme.com", GOAL);
    expect(found.state).toBe(state); expect(found.seen).toMatchObject({ zone: "acme.com", at: "Cloudflare", ...seen }); expect(found.seen.star).toBe((seen as { star?: true }).star);
  });
  it("nowhere, because nobody has the domain", async () => {
    expect(await lookAt("stats.amce.com", GOAL)).toEqual({ state: "missing", seen: { nobodys: "amce.com" }, text: [] }); expect((await lookAt("stats.shop.amce.co.uk", GOAL)).seen).toEqual({ nobodys: "amce.co.uk" });
    // A name server that knows the domain, and says nothing about who runs it, is another thing.
    dns.set("www.amce.com", { a: ["198.51.100.20"] }); expect((await lookAt("stats.amce.com", GOAL)).seen).toEqual({});
  });
  it("belongs into the domain above an alias, and not to whoever that alias leads to", async () => {
    dns.set("app.acme.com", { cname: "shops.example.org" }); dns.set("shops.example.org", { ns: ["ns1.example.org"] }); expect((await lookAt("stats.app.acme.com", GOAL)).seen).toMatchObject({ zone: "acme.com", at: "Cloudflare" });
  });
  it("comes from the customer's own name servers, and not from one that may remember an hour ago", async () => {
    const theirs = await NameServer.open({ "x.acme.com": { cname: GOAL }, [proofName("x.acme.com")]: { txt: ["frondsight=1"] } });
    try {
      world.__frondsightNames = { ...world.__frondsightNames, server: (ip: string) => (ip === "203.0.113.53" ? theirs.address : undefined) };
      dns.set("acme.com", { ns: ["ns1.acme.com"] }); dns.set("ns1.acme.com", { a: ["203.0.113.53"] });
      expect(await lookAt("x.acme.com", GOAL)).toMatchObject({ state: "good", text: ["frondsight=1"] }); expect(dns.asked).not.toContain("cname x.acme.com");
      // Two of them that do not agree. It is the usual thing for a few minutes after a change.
      const slow = await NameServer.open(); world.__frondsightNames = { ...world.__frondsightNames, server: (ip: string) => (ip === "203.0.113.53" ? theirs.address : ip === "203.0.113.54" ? slow.address : undefined) };
      dns.set("ns1.acme.com", { a: ["203.0.113.53", "203.0.113.54"] }); expect((await lookAt("x.acme.com", GOAL)).state).toBe("uneven"); await slow.close();
    } finally { await theirs.close(); world.__frondsightNames = { ...world.__frondsightNames, server: undefined }; }
  });
  it("comes in time as well where a firewall lets nobody ask the customer's own name servers", async () => {
    const deaf = await NameServer.open({ "acme.com": { silent: true }, "x.acme.com": { silent: true }, [proofName("x.acme.com")]: { silent: true } });
    try {
      world.__frondsightNames = { ...world.__frondsightNames, server: (ip: string) => (ip === "203.0.113.53" ? deaf.address : undefined) }; dns.set("acme.com", { ns: ["ns1.acme.com"] }); dns.set("ns1.acme.com", { a: ["203.0.113.53"] }); dns.set("x.acme.com", { cname: GOAL });
      // As long as somebody waits who has just entered the name.
      expect((await lookAt("x.acme.com", GOAL, 5_000)).state).toBe("good"); expect(deaf.asked).toContain("cname x.acme.com");
    } finally { await deaf.close(); world.__frondsightNames = { ...world.__frondsightNames, server: undefined }; }
  }, 30_000);
  it("is asked of nobody inside our own network, whatever a domain calls its name servers", async () => {
    dns.set("x.acme.com", { cname: GOAL }); dns.set("acme.com", { ns: ["ns1.acme.com"] }); dns.set("ns1.acme.com", { a: ["127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1"] });
    const told = vi.spyOn(Resolver.prototype, "setServers"); expect((await lookAt("x.acme.com", GOAL)).state).toBe("good"); expect(new Set(told.mock.calls.flatMap(([servers]) => servers))).toEqual(new Set([dns.address]));
  });
  it("nobody can say when no name server answers, and it never takes longer than it may", async () => {
    dns.set("x.acme.com", { silent: true });
    const began = performance.now(); expect(await lookAt("x.acme.com", GOAL, 300)).toEqual({ state: "silent", seen: {}, text: [] }); expect(performance.now() - began).toBeLessThan(1_400);
    // Nor does it go on asking behind anybody's back.
    const { length } = dns.asked; await new Promise(resolve => setTimeout(resolve, 2_000)); expect(dns.asked).toHaveLength(length);
  });
  it("nobody can say either while our own name does not answer, and what was known of it before still counts", async () => {
    dns.set("x.acme.com", { a: [HERE] }); dns.set(GOAL, { silent: true }); expect(await lookAt("x.acme.com", GOAL)).toEqual({ state: "silent", seen: {}, text: [] });
    dns.set(GOAL, { a: [HERE] }); expect((await lookAt("x.acme.com", GOAL)).state).toBe("good"); (world.__frondsightTarget as { until: number }).until = 0;
    dns.set(GOAL, { silent: true }); expect((await lookAt("x.acme.com", GOAL)).state).toBe("good"); dns.set("x.acme.com", { a: ["198.51.100.20"] }); expect((await lookAt("x.acme.com", GOAL)).state).toBe("elsewhere");
  }, 30_000);
  it("knows who runs the domain, so nobody has to search for it", () => {
    expect(["Ada.NS.Cloudflare.com.", "ns-12.awsdns-34.co.uk", "ns01.domaincontrol.com", "ns1.example.org", "evil-cloudflare.com"].map(hostOf)).toEqual(["Cloudflare", "Amazon Route 53", "GoDaddy", undefined, undefined]);
  });
});

describe("A new name", () => {
  it("waits for the record, gets its certificate, and then the tag loads from it", async () => {
    const site = await customer("a");
    expect(await addName(site, jo, "Stats.Acme.com")).toBe("stats.acme.com"); expect((await view(site))!).toMatchObject({ stage: "waiting", says: "We look whether stats.acme.com leads to FrondSight." });
    await tend(site.id, "stats.acme.com", 8_000);
    expect((await view(site))!).toMatchObject({ stage: "waiting", says: expect.stringContaining("There is no record for stats.acme.com yet."), at: "Cloudflare", records: [{ type: "CNAME", name: "stats", whole: "stats.acme.com", value: GOAL }] });
    // Nobody has shown anything yet, so Caddy gets nothing for it.
    expect(await isAllowed("stats.acme.com")).toBe(false); expect(caddy.ordered).toEqual([]); expect(await tagOrigin(site.id, OURS)).toBe(OURS);
    lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000);
    expect((await view(site))!).toMatchObject({ stage: "ready", warning: "", until: expect.any(Date) }); expect(caddy.ordered).toEqual(["stats.acme.com"]); expect(await tagOrigin(site.id, OURS)).toBe("https://stats.acme.com");
    // The next look is a day away.
    const { again } = (await nameOf(site.id, "stats.acme.com"))!; expect(again!.getTime() - Date.now()).toBeGreaterThan(22 * HOUR);
  });
  it("that something else answers for already is not called taken, when every name of the domain leads there", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.acme.com"); dns.set("*.acme.com", { a: ["198.51.100.20"] }); await look(site.id, "stats.acme.com");
    expect(await view(site)).toMatchObject({ stage: "waiting", says: "stats.acme.com leads to 198.51.100.20, like every name of your domain that has no record of its own. Create a record for it, or change the one that is there.", records: [{ type: "CNAME", name: "stats", value: GOAL }] });
    // That is as good as no record at all, so nobody has to show anything more.
    lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready");
    dns.set("stats.acme.com"); await look(site.id, "stats.acme.com"); await earlier(10 * MINUTE); await look(site.id, "stats.acme.com");
    expect((await view(site))!.says).toBe("stats.acme.com leads to 198.51.100.20, like every name of your domain that has no record of its own. The script cannot load there, so visits are missing. Put its record back. Until then, use the tag that Settings, Tracking shows.");
  });
  it("of a domain that nobody has can only be a typing mistake, or too early", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.amce.com"); await look(site.id, "stats.amce.com");
    expect((await view(site, "stats.amce.com"))!.says).toBe("There is no domain called amce.com. Look whether it is written right. A new one takes a few hours after it was registered.");
  });
  it("is looked at every minute for an hour, every hour for a week, and then only when somebody asks", async () => {
    const site = await customer("a"), next = async () => { await look(site.id, "stats.acme.com"); const { again } = (await nameOf(site.id, "stats.acme.com"))!; return again && Math.round((again.getTime() - Date.now()) / MINUTE); };
    await addName(site, jo, "stats.acme.com"); expect(await next()).toBe(1);
    await earlier(2 * HOUR); expect(await next()).toBe(60);
    await earlier(7 * DAY); expect(await next()).toBeNull(); expect((await view(site))!).toMatchObject({ asleep: true, says: expect.stringContaining("Press Check") });
    lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready");
  });
  it("says what is in the way, and nothing is asked of the authority until it is gone", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.acme.com");
    const says = async (records?: Records) => { dns.set("stats.acme.com", records); await tend(site.id, "stats.acme.com", 8_000); return (await view(site))!.says; };
    expect(await says({ a: ["198.51.100.20"] })).toBe(`stats.acme.com leads to 198.51.100.20, and it has to lead to ${GOAL}. If something of yours runs there, remove this name here and take another one. If not, change the record.`);
    expect(await says({ a: ["104.20.23.154"] })).toContain('Set the proxy status of the record to "DNS only".');
    expect(await says({ cname: `${GOAL}.acme.com` })).toContain(`Put a full stop behind ${GOAL}.`); expect(await view(site)).toMatchObject({ wrong: true, records: [{ name: "stats", value: `${GOAL}.` }] });
    // The one that is there is right, and another one has to go. So there is none to create.
    expect(await says({ a: [HERE], aaaa: ["2a00:1450::5"] })).toBe("stats.acme.com has an AAAA record as well, which leads to 2a00:1450::5. Browsers go there first. Delete that record."); expect((await view(site))!.records).toEqual([]);
    // Made already, and on its way. Whoever sees it must not make another one.
    await sql("update frondsight.site_names set error = 'uneven'"); expect(await view(site)).toMatchObject({ wrong: true, says: "Some of your name servers know the record, and some do not. Right after a change that passes by itself." });
    dns.set("stats.acme.com.acme.com", { cname: GOAL }); expect(await says()).toContain("Write only stats into the field for the name."); expect((await view(site))!.records).toMatchObject([{ name: "stats", value: GOAL }]); dns.set("stats.acme.com.acme.com");
    dns.set("acme.com", { ns: ["ns1.example.net"], caa: [["issue", "pki.goog"]] }); expect(await says({ a: [HERE] })).toBe('The CAA records of your domain allow certificates from pki.goog only. Ours come from letsencrypt.org. Add one more CAA record beside them: 0 issue "letsencrypt.org".');
    dns.set("acme.com", { ns: ["ns1.example.net"], caa: [["issue", "letsencrypt.org; accounturi=https://acme.example.com/acct/1"]] }); expect(await says({ a: [HERE] })).toBe('The CAA records of your domain allow certificates from letsencrypt.org for another account or another kind of check only. Add one more CAA record beside them: 0 issue "letsencrypt.org".');
    expect(caddy.asked).toEqual([]);
  });
  it("is what the look says that began last, and not the one that ends last", async () => {
    const site = await customer("a"), here = world.__frondsightNames as object, slow = await NameServer.open({ [GOAL]: { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"] }, "stats.acme.com": { silent: true } }); await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com");
    try { world.__frondsightNames = { ...here, dns: slow.address }; const long = look(site.id, "stats.acme.com"); await vi.waitFor(() => expect(slow.asked).toContain("cname stats.acme.com"));
      // Meanwhile the record is made, and somebody presses Check.
      world.__frondsightNames = here; lead("stats.acme.com"); await look(site.id, "stats.acme.com"); slow.set("stats.acme.com"); await long; expect(slow.asked.filter(question => question === "cname stats.acme.com").length).toBeGreaterThan(1);
    } finally { world.__frondsightNames = here; await slow.close(); }
    expect(await nameOf(site.id, "stats.acme.com")).toMatchObject({ state: "good", error: null });
  });
  it("on an install of one's own belongs to whoever enters it", async () => {
    const undo = hostedOn({ HOSTED: undefined, OWN_DOMAIN_TARGET: GOAL });
    try { const site = await makeSite("own"); lead("stats.acme.com"); await addName(site, jo, "stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready"); await expect(addName(await makeSite("two"), jo, "stats.acme.com")).rejects.toThrow("Another site here has stats.acme.com already."); } finally { undo(); }
  });
});

describe("Whose a name is", () => {
  const prove = (site: Site, name = "stats.acme.com") => dns.set(proofName(name), { txt: ["something else", `"${proofOf(site.id, name).toUpperCase()}" `] });
  it("a record that was there before shows nothing, so nobody gets a name that somebody else let go", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await ready(a); await removeName(a.id, "stats.acme.com");
    expect(await isAllowed("stats.acme.com")).toBe(false);
    await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000);
    expect((await view(b))!).toMatchObject({ stage: "waiting", says: "stats.acme.com leads to FrondSight. One more record shows that this name is yours.", records: [{ type: "TXT", name: "_frondsight.stats", whole: "_frondsight.stats.acme.com", value: proofOf("b", "stats.acme.com") }] });
    // Neither when the first one is long forgotten, nor when it is entered once more.
    await earlier(8 * DAY); await chore.run(null, { state: {}, now: new Date(), signal: new AbortController().signal }); expect(await namesOf(a.id)).toEqual([]);
    await removeName(b.id, "stats.acme.com"); await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting"); expect(await isAllowed("stats.acme.com")).toBe(false);
    prove(b); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("ready");
  });
  it("whoever shows it with a record gets it from the one who has it, with its certificate, and that one hears of it", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await ready(a); await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000);
    // The answer is the same as for a name that nobody has. Somebody else's proof is none.
    expect((await view(b))!.says).toBe("stats.acme.com leads to FrondSight. One more record shows that this name is yours."); prove(a); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting"); expect(await letters()).toHaveLength(0);
    prove(b); await tend(b.id, "stats.acme.com", 8_000);
    expect((await view(b))!.stage).toBe("ready"); expect(caddy.ordered).toEqual(["stats.acme.com"]); expect(await tagOrigin(a.id, OURS)).toBe(OURS);
    expect((await view(a))!).toMatchObject({ stage: "removed", says: expect.stringContaining("it belongs to another site now"), records: [] });
    expect((await letters()).map(letter => [letter.to, letter.headers.subject])).toEqual([[["a@example.com"], "stats.acme.com is set up for another site now"]]); expect(box.letters[0].text).toContain("look who can change the records of your domain"); expect(box.letters[0].text).not.toMatch(/\bb\b|b@example/);
    // Entered once more it begins anew, and goes back only the way it came.
    await addName(a, jo, "stats.acme.com"); expect((await nameOf(a.id, "stats.acme.com"))!).toMatchObject({ state: "waiting", error: null, absent_at: null, certificate_until: null }); await tend(a.id, "stats.acme.com", 8_000);
    expect((await view(a))!).toMatchObject({ stage: "waiting", records: [{ type: "TXT", value: proofOf("a", "stats.acme.com") }] }); expect((await view(b))!.stage).toBe("ready");
    prove(a); await tend(a.id, "stats.acme.com", 8_000); expect([(await view(a))!.stage, (await view(b))!.stage]).toEqual(["ready", "removed"]); expect(caddy.ordered).toEqual(["stats.acme.com"]);
  });
  it("where nobody could see it lead before, because of the proxy of Cloudflare, one that leads here now shows nothing", async () => {
    const a = await customer("a"); dns.set("stats.acme.com", { a: ["104.20.23.154"] }); await addName(a, jo, "stats.acme.com"); await look(a.id, "stats.acme.com"); expect((await view(a))!.says).toContain("goes through Cloudflare's proxy");
    lead("stats.acme.com"); await tend(a.id, "stats.acme.com", 8_000); expect((await view(a))!).toMatchObject({ stage: "waiting", records: [{ type: "TXT" }] });
    // Once a look has seen that there was none, the way over the proxy costs nothing.
    const b = await customer("b"); await addName(b, jo, "stats.b.com"); await look(b.id, "stats.b.com"); dns.set("stats.b.com", { a: ["104.20.23.154"] }); await look(b.id, "stats.b.com"); lead("stats.b.com"); await tend(b.id, "stats.b.com", 8_000); expect((await view(b, "stats.b.com"))!.stage).toBe("ready");
  });
  it("of two who wait for the same record, the one who shows it", async () => {
    const [a, b] = [await customer("a"), await customer("b")];
    for (const site of [a, b]) { await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); }
    lead("stats.acme.com"); for (const site of [a, b]) { await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.records).toMatchObject([{ type: "TXT" }]); }
    prove(a); await tend(a.id, "stats.acme.com", 8_000); expect((await view(a))!.stage).toBe("ready"); expect((await view(b))!.stage).toBe("waiting");
    // What b saw before is worth nothing any more, also when a lets it go.
    await removeName(a.id, "stats.acme.com"); await earlier(8 * DAY); await sql("delete from frondsight.site_names where site_id = 'a'"); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting");
  });
  it("whoever typed it long ago and gave up holds nobody up", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await addName(b, jo, "stats.acme.com"); await look(b.id, "stats.acme.com"); await earlier(8 * DAY); await look(b.id, "stats.acme.com");
    await ready(a); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting"); expect((await view(a))!.stage).toBe("ready");
  });
  it("whoever types it only when the record is there holds nobody up either", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await addName(a, jo, "stats.acme.com"); await look(a.id, "stats.acme.com"); lead("stats.acme.com");
    await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.records).toMatchObject([{ type: "TXT" }]);
    await tend(a.id, "stats.acme.com", 8_000); expect((await view(a))!.stage).toBe("ready"); expect((await view(b))!.stage).toBe("waiting");
  });
  it("whoever took it away does not learn that somebody else has it by now", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await ready(a); await removeName(a.id, "stats.acme.com"); const before = (await view(a))!.says; expect(before).toMatch(/^Removed\. Its place is free again on /);
    await addName(b, jo, "stats.acme.com"); prove(b); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("ready"); expect((await view(a))!.says).toBe(before); expect(await letters()).toHaveLength(0);
  });
  it("in one workspace it can move, but never stand twice", async () => {
    const a = await customer("a"), b = await customer("b", { workspace_id: a.workspace_id }); await ready(a);
    await expect(addName(b, jo, "stats.acme.com")).rejects.toThrow("Another site of your workspace has stats.acme.com already. Remove it there first, or take another name."); await expect(addName(a, jo, "stats.acme.com")).rejects.toThrow("stats.acme.com is on the list already.");
    await removeName(a.id, "stats.acme.com"); await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000);
    expect((await view(b))!.stage).toBe("ready"); expect(caddy.ordered).toEqual(["stats.acme.com"]); expect(await letters()).toHaveLength(0);
  });
  it("goes from a site that was deleted to another of the same workspace at once, with its certificate", async () => {
    const a = await customer("a"), b = await customer("b", { workspace_id: a.workspace_id }); await ready(a); await closeSite("a"); forgetSite("a");
    await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("ready"); expect(caddy.ordered).toEqual(["stats.acme.com"]);
  });
  it("removed by mistake, it is back at once, and the authority hears nothing of it", async () => {
    const a = await customer("a"); await ready(a);
    for (let times = 0; times < 10; times++) { await removeName(a.id, "stats.acme.com"); expect((await view(a))!.stage).toBe("removed"); expect(await tagOrigin(a.id, OURS)).toBe(OURS); await addName(a, jo, "stats.acme.com"); expect((await view(a))!.stage).toBe("ready"); }
    expect(caddy.ordered).toEqual(["stats.acme.com"]); expect(await isAllowed("stats.acme.com")).toBe(true);
  });
  it("two who enter the same name at the same moment do not trip over each other", async () => {
    const [a, b] = [await customer("a"), await customer("b")];
    const twice = await Promise.allSettled([addName(a, jo, "stats.acme.com"), addName(a, jo, "stats.acme.com"), addName(b, jo, "stats.acme.com")]); expect(twice.map(({ status }) => status).sort()).toEqual(["fulfilled", "fulfilled", "rejected"]);
    prove(a); lead("stats.acme.com"); await Promise.all(Array.from({ length: 6 }, (_, i) => tend(i % 2 ? a.id : b.id, "stats.acme.com", 8_000))); expect([(await view(a))!.stage, (await view(b))!.stage]).toEqual(["ready", "waiting"]); expect(caddy.ordered).toEqual(["stats.acme.com"]);
  });
});

describe("Certificates", () => {
  it("one that did not come costs one try, and the next is an hour later, then two, whatever anybody does", async () => {
    const site = await customer("a"), name = "stats.acme.com", go = () => certify(site.id, name, 200), says = async () => (await view(site))!.says; caddy.days = null; await addName(site, jo, name); await look(site.id, name); lead(name); await look(site.id, name);
    await go(); expect(await says()).toBe("stats.acme.com leads to FrondSight. The certificate is on its way, which takes a minute at most."); await go(); expect(caddy.ordered).toHaveLength(1);
    // Nobody who connects from now on begins it anew, neither while Caddy goes on trying nor after it has given up.
    await earlier(91_000); expect(await isAllowed(name)).toBe(false); await go(); caddy.giveUp(); await go(); expect(await says()).toContain("takes longer than usual. There is nothing for you to do."); expect(caddy.ordered).toHaveLength(1);
    await earlier(4 * MINUTE); await go(); expect(await says()).toMatch(/did not come\. We try again at \d\d:\d\d, and your old tag goes on counting until then\.$/);
    await go(); await removeName(site.id, name); await addName(site, jo, name); await tend(site.id, name, 2_000); expect(caddy.ordered).toHaveLength(1); expect((await nameOf(site.id, name))!.misses).toBe(1);
    await earlier(61 * MINUTE); await go(); expect(caddy.ordered).toHaveLength(2); caddy.giveUp(); await earlier(5 * MINUTE); await go(); expect((await nameOf(site.id, name))!).toMatchObject({ misses: 2, waits: "rest" });
    await earlier(61 * MINUTE); caddy.days = 90; await go(); expect((await view(site))!.stage).toBe("certificate");
    await earlier(60 * MINUTE); await tend(site.id, name, 5_000); expect((await view(site))!.stage).toBe("ready"); expect((await nameOf(site.id, name))!).toMatchObject({ misses: 0, waits: null }); expect(await letters()).toEqual([]);
  });
  it("one that did not come rests as well when the name goes to another site", async () => {
    const a = await customer("a"), b = await customer("b", { workspace_id: a.workspace_id }), c = await customer("c"), name = "stats.acme.com"; caddy.days = null; await addName(a, jo, name); await look(a.id, name); lead(name); await tend(a.id, name, 200); caddy.giveUp(); await earlier(5 * MINUTE); await certify(a.id, name, 200); expect((await nameOf(a.id, name))!).toMatchObject({ misses: 1, waits: "rest" });
    await removeName(a.id, name); await addName(b, jo, name); await tend(b.id, name, 200); expect((await nameOf(b.id, name))!).toMatchObject({ state: "good", misses: 1, waits: "rest" });
    await addName(c, jo, name); dns.set(proofName(name), { txt: [proofOf(c.id, name)] }); await tend(c.id, name, 200); expect((await nameOf(c.id, name))!).toMatchObject({ state: "good", misses: 1, waits: "rest" }); expect(caddy.ordered).toEqual([name]);
  });
  it("one that takes its time is waited for", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); lead("stats.acme.com"); caddy.slow = 1_500; await tend(site.id, "stats.acme.com", 100); expect((await view(site))!.stage).toBe("ready");
    const other = await customer("b"); caddy.slow = 60_000; await addName(other, jo, "stats.b.com"); await look(other.id, "stats.b.com"); lead("stats.b.com"); await look(other.id, "stats.b.com"); await certify(other.id, "stats.b.com", 200); expect((await view(other, "stats.b.com"))!.stage).toBe("certificate");
  });
  it("one that browsers do not trust is none", async () => {
    const site = await customer("a"), here = world.__frondsightNames; await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); lead("stats.acme.com");
    // Without the made-up authority among those that are known, its certificate is what a Caddy with one of its own would show.
    try { world.__frondsightNames = { ...here, ca: undefined }; await tend(site.id, "stats.acme.com", 2_000); expect(caddy.ordered).toEqual(["stats.acme.com"]); expect((await view(site))!.stage).toBe("certificate"); expect(await tagOrigin(site.id, OURS)).toBe(OURS); } finally { world.__frondsightNames = here; }
    await tend(site.id, "stats.acme.com", 2_000); expect((await view(site))!.stage).toBe("ready"); expect(await tagOrigin(site.id, OURS)).toBe("https://stats.acme.com");
  });
  it("where nobody is there to get it, nothing has begun, so it is asked for as soon as somebody is", async () => {
    const site = await customer("a"), here = world.__frondsightNames; await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); lead("stats.acme.com");
    try { world.__frondsightNames = { ...here, caddy: { host: "127.0.0.1", port: 9 } }; await tend(site.id, "stats.acme.com", 2_000); expect((await nameOf(site.id, "stats.acme.com"))!).toMatchObject({ asked_at: null, waits: null, misses: 0 });
      // It never says that something is on its way when nothing is, and on an install of one's own it says where to look.
      expect((await view(site))!).toMatchObject({ stage: "certificate", stuck: true, says: "stats.acme.com leads to FrondSight. We cannot get its certificate yet, and go on trying. There is nothing for you to do." });
      const undo = hostedOn({ HOSTED: undefined, OWN_DOMAIN_TARGET: GOAL }); try { expect((await view(site))!.says).toBe("stats.acme.com leads to this server, but nothing here gets a certificate for it. Look whether the Caddy that comes with FrondSight runs, and what its log says."); } finally { undo(); }
    } finally { world.__frondsightNames = here; }
    await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready");
  });
  it("one that Caddy lost is not called ready for long, and comes back in its turn", async () => {
    const site = await customer("a"), row = async () => (await nameOf(site.id, "stats.acme.com"))!, here = world.__frondsightNames, go = () => tend(site.id, "stats.acme.com", 2_000); await ready(site); noteName("stats.acme.com", '[{"s":"a"},{"s":"a"}]'); await expect.poll(async () => (await row()).seen_at).not.toBeNull();
    // A Caddy that is away for a while has lost nothing.
    try { world.__frondsightNames = { ...here, caddy: { host: "127.0.0.1", port: 9 } }; await go(); await go(); } finally { world.__frondsightNames = here; } expect((await row())).toMatchObject({ misses: 0, certificate_until: expect.any(Date) });
    caddy.forget(); caddy.days = null; await go(); expect((await row())).toMatchObject({ misses: 1, certificate_until: expect.any(Date) }); expect((await row()).again!.getTime() - Date.now()).toBeLessThan(11 * MINUTE);
    await go(); expect((await row())).toMatchObject({ misses: 0, waits: "room", certificate_until: null }); expect(await tagOrigin(site.id, OURS)).toBe(OURS); caddy.giveUp(); await go();
    // The old tag is gone from the pages, so nothing goes on counting there, and the record is as it should be.
    expect(await view(site)).toMatchObject({ stage: "broken", records: [], says: "stats.acme.com has no certificate right now. The script cannot load there, so visits are missing. A new one is on its way. Until then, use the tag that Settings, Tracking shows." }); expect(await letters()).toEqual([]);
    // Only now is anything missing for longer than a few minutes.
    caddy.giveUp(); await earlier(5 * MINUTE); await go(); expect((await letters()).map(letter => letter.headers.subject)).toEqual(["stats.acme.com has no certificate right now"]); expect(box.letters[0].text).toMatch(/We try again on .+\sUntil then, use the tag that Settings, Tracking shows\./s); expect((await view(site))!.says).toMatch(/^stats\.acme\.com has no certificate right now\. The script cannot load there, so visits are missing\. We try again at \d\d:\d\d\. Until then, use the tag/);
    await earlier(61 * MINUTE); caddy.days = 90; await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready");
  });
  it("many at once wait for their turn, and those who pay come first", async () => {
    const paying = await customer("a"), trying = await customer("b", { workspace_id: await workspaceIn("trial") }), crowd = await makeSite("crowd", { workspace_id: await workspaceIn("active") });
    const fill = (n: number) => sql("insert into frondsight.site_names (site_id, name, state, asked_at, certificate_until, good_until, try_at) select 'crowd', 'n' || i || '.crowd.com', 'good', now(), now() + interval '90 days', now() + interval '14 days', 'infinity' from generate_series(1, $1::int) i on conflict do nothing", [n]);
    const enter = async (site: Site, name: string) => { await addName(site, jo, name); await look(site.id, name); lead(name); await tend(site.id, name, 8_000); return (await view(site, name))!; };
    await fill(MOST / 2); expect((await enter(trying, "stats.b.com"))).toMatchObject({ stage: "certificate", says: "stats.b.com leads to FrondSight. There were many new certificates just now, so this one waits for its turn. It comes by itself, in three hours at the latest." }); expect((await enter(paying, "stats.a.com")).stage).toBe("ready");
    await fill(MOST); expect((await enter(paying, "two.a.com")).stage).toBe("certificate"); expect(caddy.ordered).toEqual(["stats.a.com"]);
    // One that failed counts for what it took, not for one.
    await sql("update frondsight.site_names set asked_at = now() - interval '4 hours' where site_id = $1", [crowd.id]); await sql("update frondsight.site_names set asked_at = now(), misses = 1, waits = 'rest' where site_id = $1 and name in (select 'n' || i || '.crowd.com' from generate_series(1, $2::int) i)", [crowd.id, MOST / 5]); await tend(paying.id, "two.a.com", 8_000); expect((await view(paying, "two.a.com"))!.stage).toBe("certificate");
    await sql("update frondsight.site_names set asked_at = now() - interval '4 hours' where site_id = $1", [crowd.id]); await tend(paying.id, "two.a.com", 8_000); await tend(trying.id, "stats.b.com", 8_000); expect([(await view(paying, "two.a.com"))!.stage, (await view(trying, "stats.b.com"))!.stage]).toEqual(["ready", "ready"]);
  });
  it("when many ask at the same moment, no more get one than there are", async () => {
    const [a, b] = [await customer("a"), await customer("b")], crowd = await makeSite("crowd", { workspace_id: await workspaceIn("active") }), names = [a, b].flatMap(site => [1, 2, 3].map(n => [site, `s${n}.${site.id}.com`] as const));
    for (const [site, name] of names) { await addName(site, jo, name); await look(site.id, name); lead(name); await look(site.id, name); }
    await sql("insert into frondsight.site_names (site_id, name, state, asked_at, certificate_until, good_until, try_at) select $1, 'n' || i || '.crowd.com', 'good', now(), now() + interval '90 days', now() + interval '14 days', 'infinity' from generate_series(1, $2::int) i", [crowd.id, MOST - 1]);
    // A connection for each of them is open before they begin, or the first is done before the second has one.
    await Promise.all(names.map(() => sql("select pg_sleep(.2)"))); await Promise.all(names.map(([site, name]) => certify(site.id, name, 8_000))); expect(caddy.ordered).toHaveLength(1); expect(await sql("select count(*)::int as n from frondsight.site_names where waits = 'room'")).toEqual([{ n: 5 }]);
  });
  it("a workspace that is suspended gets none, takes nothing of what is there for all, and hears no promise", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); lead("stats.acme.com"); await look(site.id, "stats.acme.com"); await sql("update frondsight.workspaces set suspended_at = now()"); forgetAllowed(); await tend(site.id, "stats.acme.com", 3_000);
    expect(caddy.asked).toEqual([]); expect(await nameOf(site.id, "stats.acme.com")).toMatchObject({ asked_at: null, misses: 0 }); expect(await view(site)).toMatchObject({ stage: "certificate", stuck: true, asleep: true, says: "stats.acme.com gets no certificate as long as your workspace is suspended." });
    await sql("update frondsight.workspaces set suspended_at = null"); forgetAllowed(); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready");
  });
  it("one that is lost is not asked for while the rules of the domain forbid it", async () => {
    const site = await customer("a"), name = "stats.acme.com"; dns.set(name, { a: [HERE] }); await addName(site, jo, name); dns.set(proofName(name), { txt: [proofOf(site.id, name)] }); await tend(site.id, name, 8_000); expect((await view(site))!.stage).toBe("ready");
    dns.set("acme.com", { ns: ["ns1.example.net"], caa: [["issue", "pki.goog"]] }); caddy.forget(); caddy.days = null; for (let times = 0; times < 2; times++) await tend(site.id, name, 2_000); expect((await nameOf(site.id, name))!).toMatchObject({ certificate_until: null, error: "caa" });
    caddy.giveUp(); caddy.ordered.length = 0; for (let times = 0; times < 3; times++) await tend(site.id, name, 2_000); expect(caddy.ordered).toEqual([]);
    dns.set("acme.com", { ns: ["ns1.example.net"] }); caddy.days = 90; await tend(site.id, name, 8_000); expect((await view(site))!.stage).toBe("ready"); expect(caddy.ordered).toEqual([name]);
  });
  it("one customer cannot take what is there for all", async () => {
    const site = await customer("a"), other = await customer("b"), enter = async (of: Site, name: string) => { await addName(of, jo, name); await look(of.id, name); lead(name); await tend(of.id, name, 8_000); return (await view(of, name))!.stage; };
    const failed = (n: number, workspace: unknown, id: string) => makeSite(id, { workspace_id: workspace }).then(() => sql("insert into frondsight.site_names (site_id, name, state, asked_at, waits, misses, good_until, try_at) select $2, 'n' || i || '.' || $2 || '.com', 'good', now(), 'rest', 1, now() + interval '14 days', 'infinity' from generate_series(1, $1::int) i", [n, id]));
    await failed(8, site.workspace_id, "more"); expect(await enter(site, "stats.a.com")).toBe("certificate"); expect(await enter(other, "stats.b.com")).toBe("ready"); expect(caddy.ordered).toEqual(["stats.b.com"]);
    // Who tries it out has room for three that work, and not for one after another that fails.
    const trying = await customer("c", { workspace_id: await workspaceIn("trial") }); expect([await enter(trying, "a.c.com"), await enter(trying, "b.c.com"), await enter(trying, "c.c.com")]).toEqual(["ready", "ready", "ready"]);
    const failing = await customer("d", { workspace_id: await workspaceIn("trial") }); await failed(2, failing.workspace_id, "fails"); expect(await enter(failing, "stats.d.com")).toBe("certificate");
    // On an install of one's own there is nobody else.
    const undo = hostedOn({ HOSTED: undefined, OWN_DOMAIN_TARGET: GOAL }); try { await tend(site.id, "stats.a.com", 8_000); expect((await view(site, "stats.a.com"))!.stage).toBe("ready"); } finally { undo(); }
  });
  it("one that ends although it should have been renewed is told, once", async () => {
    // Where the site is at home, it is another day by then.
    const timezone = new Date().getUTCHours() >= 10 ? "Pacific/Kiritimati" : "Pacific/Pago_Pago", site = await customer("a", { timezone }); caddy.days = 5; await ready(site); await tend(site.id, "stats.acme.com", 8_000);
    expect((await view(site))!.warning).toMatch(/^The certificate ends on .+, and a new one has not come yet\. We ask for it every day\.$/); expect((await letters()).map(letter => letter.headers.subject)).toEqual(["The certificate of stats.acme.com ends soon"]);
    const { certificate_until: until } = (await nameOf(site.id, "stats.acme.com"))!, there = date(until!, timezone); expect(there).not.toBe(date(until!, "UTC")); expect((await letters())[0].text).toContain(`It ends on ${there}, and a new one has not come.`);
    dns.set("acme.com", { ns: ["ns1.example.net"], caa: [["issue", "pki.goog"]] }); dns.set("stats.acme.com", { a: [HERE] }); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!).toMatchObject({ stage: "ready", warning: expect.stringMatching(/Add one more CAA record .+ Without it the certificate ends on/) });
  });
});

describe("What Caddy hears", () => {
  const says = async (query: string) => (await asks(new Request(`http://web:3000/internal/ask${query}`))).status;
  it("yes for names that are ready, in any spelling, and no for everything else", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await ready(a); await addName(b, jo, "stats.other.com"); await look(b.id, "stats.other.com");
    expect(await Promise.all(["?domain=stats.acme.com", "?domain=STATS.Acme.com", "?domain=stats.other.com", "?domain=acme.com", "?domain=x.stats.acme.com", "?domain=", "", "?name=stats.acme.com", `?domain=${"a".repeat(3_000)}`, "?domain=stats.acme.com%00", "?domain[]=stats.acme.com"].map(says))).toEqual([200, 200, 404, 404, 404, 404, 404, 404, 404, 404, 404]);
  });
  it("no for a name whose site or workspace is closed, or whose workspace is suspended", async () => {
    const [a, b, c] = [await customer("a"), await customer("b"), await customer("c")]; await ready(a, "a.acme.com"); await ready(b, "b.acme.com"); await ready(c, "c.acme.com");
    await sql("update frondsight.sites set closed_at = now() where id = 'a'"); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [b.workspace_id]); await sql("update frondsight.workspaces set closed_at = now(), delete_after = now() + interval '7 days' where id = $1", [c.workspace_id]); forgetAllowed();
    expect(await Promise.all(["a", "b", "c"].map(name => isAllowed(`${name}.acme.com`)))).toEqual([false, false, false]);
  });
  it("no as soon as one thing stands against a name, whatever else is written about it", async () => {
    const good = { site_id: (await customer("a")).id, state: "good", good_until: inDays(14), certificate_until: inDays(60), asked_at: new Date() }, open = { ...good, certificate_until: null };
    const all = { good, open, nobodys: { ...good, state: "waiting" }, lost: { ...good, state: "lost", good_until: inDays(-1) }, removed: { ...good, gone_at: new Date() }, rests: { ...open, waits: "rest" }, late: { ...open, asked_at: new Date(Date.now() - 2 * MINUTE) }, ended: { ...open, certificate_until: inDays(-1), asked_at: null } };
    for (const [name, row] of Object.entries(all)) await insert("site_names", { ...row, name: `${name}.acme.com` });
    forgetAllowed(); const yes: string[] = []; for (const name of Object.keys(all)) if (await isAllowed(`${name}.acme.com`)) yes.push(name); expect(yes).toEqual(["good", "open"]);
  });
  it("from memory: a crowd of made-up names costs one question to the database", async () => {
    const site = await customer("a"); await ready(site); await isAllowed("stats.acme.com");
    // Another process changes something. A name that is known stays known for ten seconds, and one that is not is looked for again after two.
    await sql("update frondsight.site_names set gone_at = now()"); await insert("site_names", { site_id: "a", name: "new.acme.com", state: "good", good_until: inDays(14), asked_at: new Date() });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }); expect([await isAllowed("stats.acme.com"), await isAllowed("new.acme.com")]).toEqual([true, false]);
    vi.setSystemTime(Date.now() + 2_500); expect([await isAllowed("stats.acme.com"), await isAllowed("new.acme.com")]).toEqual([true, true]); expect(await isAllowed("stats.acme.com")).toBe(false);
  });
  it("what was known before while the database is away", async () => {
    const site = await customer("a"), log = vi.spyOn(console, "error").mockImplementation(() => {}); await ready(site); expect(await isAllowed("stats.acme.com")).toBe(true);
    await sql("alter table frondsight.site_names rename to elsewhere"); forgetAllowed();
    try { expect([await isAllowed("stats.acme.com"), await isAllowed("new.acme.com")]).toEqual([true, false]); expect(log).toHaveBeenCalled(); } finally { await sql("alter table frondsight.elsewhere rename to site_names"); }
  });
  it("no for everything on an install that takes no names", async () => { await ready(await customer("a")); const undo = hostedOn({ OWN_DOMAIN_TARGET: "off", SMTP_URL: box.url }); try { expect(await says("?domain=stats.acme.com")).toBe(404); } finally { undo(); } });
});

describe("A name that was ready", () => {
  it("is told of when it leads elsewhere twice, goes on for two weeks, and comes back by itself", async () => {
    const site = await customer("a"); await ready(site); dns.set("stats.acme.com"); await look(site.id, "stats.acme.com");
    // Once can be chance.
    expect((await view(site))!).toMatchObject({ stage: "ready", warning: "There is no record for stats.acme.com any more. Put the record back." }); expect(await letters()).toHaveLength(0);
    await earlier(11 * MINUTE); await look(site.id, "stats.acme.com"); await look(site.id, "stats.acme.com");
    expect((await view(site))!).toMatchObject({ stage: "broken", says: "There is no record for stats.acme.com any more. The script cannot load there, so visits are missing. Put the record back. Until then, use the tag that Settings, Tracking shows." });
    expect((await letters()).map(letter => letter.headers.subject)).toEqual(["stats.acme.com does not lead to FrondSight any more"]); expect(box.letters[0].text).toContain("https://stats.example.com/a/settings?tab=domain"); expect(await tagOrigin(site.id, OURS)).toBe(OURS);
    await earlier(12 * DAY); await look(site.id, "stats.acme.com"); expect(await isAllowed("stats.acme.com")).toBe(true); expect((await nameOf(site.id, "stats.acme.com"))!.again!.getTime() - Date.now()).toBeLessThan(2 * HOUR);
    await earlier(3 * DAY); await look(site.id, "stats.acme.com"); expect(await isAllowed("stats.acme.com")).toBe(false); expect((await nameOf(site.id, "stats.acme.com"))!.again!.getTime() - Date.now()).toBeGreaterThan(20 * HOUR);
    lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready"); expect(await tagOrigin(site.id, OURS)).toBe("https://stats.acme.com"); expect(await letters()).toHaveLength(1);
  });
  it("is told to the admins where nobody gets the messages of the site any more, because visits are missing", async () => {
    const site = await customer("a", { alert_emails: [] }); await makeMember("viewer@example.com", "viewer", site.workspace_id); await ready(site); dns.set("stats.acme.com"); await look(site.id, "stats.acme.com"); await earlier(11 * MINUTE); await look(site.id, "stats.acme.com");
    expect((await letters()).map(({ to, headers, text }) => [to, headers.subject, text.includes("has no other place for its messages, so this went to the admins.")])).toEqual([[["a@example.com"], "stats.acme.com does not lead to FrondSight any more", true]]);
  });
  it("is not given up because name servers are silent, until that has lasted for two days", async () => {
    const site = await customer("a"); await ready(site); dns.set("stats.acme.com", { silent: true });
    await look(site.id, "stats.acme.com", 200); await earlier(47 * HOUR); await look(site.id, "stats.acme.com", 200); expect((await view(site))!).toMatchObject({ stage: "ready", warning: "The name servers of acme.com did not answer. We ask again by ourselves." }); expect(await letters()).toHaveLength(0);
    await earlier(2 * HOUR); await look(site.id, "stats.acme.com", 200); expect((await view(site))!.stage).toBe("broken"); expect(await letters()).toHaveLength(1);
  });
  it("is used once a visit of its own site has come through it, and not by one of another site", async () => {
    const site = await customer("a"); await customer("b"); await ready(site); noteName("stats.acme.com", '{"s":"b"}'); noteName("stats.acme.com", '{"s":"nobody"}'); await sql("select pg_sleep(.2)"); expect((await view(site))!.says).toContain("is ready. Replace the tag on your site");
    noteName("stats.acme.com", '{"s":"a"}'); await vi.waitFor(async () => expect((await view(site))!.says).toBe("Visits arrive through stats.acme.com."));
  });
  it("is not used by what somebody sent with it before it was theirs", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); noteName("stats.acme.com", '{"s":"a"}'); await sql("select pg_sleep(.2)");
    lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.says).toBe("stats.acme.com is ready. Replace the tag on your site, and visits arrive through it.");
  });
  it("writes down that visits come through it every ten minutes, and not with each of them", async () => {
    const site = await customer("a"), now = Date.now(), seen = async () => (await nameOf(site.id, "stats.acme.com"))!.seen_at, visit = (minutes: number) => noteName("stats.acme.com", '{"s":"a"}', now + minutes * MINUTE); await ready(site);
    visit(0); await vi.waitFor(async () => expect(await seen()).not.toBeNull()); await sql("update frondsight.site_names set seen_at = null");
    for (const minutes of [0, 1, 9]) visit(minutes); await sql("select pg_sleep(.2)"); expect(await seen()).toBeNull(); visit(10); await vi.waitFor(async () => expect(await seen()).not.toBeNull());
  });
  it("may go through a proxy of its own as long as visits come through it", async () => {
    const site = await customer("a"); await ready(site); for (const host of ["stats.nobody.com", null, "stats.example.com", "Stats.Acme.com:443"]) noteName(host, '{"s":"a"}'); noteName("stats.acme.com", "nothing");
    await vi.waitFor(async () => expect((await view(site))!.says).toBe("Visits arrive through stats.acme.com.")); dns.set("stats.acme.com", { a: ["104.20.23.154"] });
    await look(site.id, "stats.acme.com"); await earlier(HOUR); await look(site.id, "stats.acme.com"); expect((await view(site))!).toMatchObject({ stage: "ready", warning: "" });
    await earlier(2 * DAY); await look(site.id, "stats.acme.com"); await earlier(HOUR); await look(site.id, "stats.acme.com"); expect((await view(site))!).toMatchObject({ stage: "broken", says: expect.stringContaining("Cloudflare's proxy") });
  });
});

describe("How many there can be", () => {
  it("three on a site, twenty in a workspace, three in a trial, and one that was removed counts for a week", async () => {
    const site = await customer("a"); for (const n of [1, 2, 3]) await addName(site, jo, `n${n}.acme.com`);
    const full = "A site has room for 3 names of your own. Remove one that you no longer need. It makes room a week later."; await expect(addName(site, jo, "n4.acme.com")).rejects.toThrow(full);
    await removeName(site.id, "n1.acme.com"); await expect(addName(site, jo, "n4.acme.com")).rejects.toThrow(full); await addName(site, jo, "n1.acme.com"); await removeName(site.id, "n1.acme.com");
    await earlier(8 * DAY, "n1.acme.com"); await chore.run(null, { state: {}, now: new Date(), signal: new AbortController().signal }); await addName(site, jo, "n4.acme.com");
    const trial = await workspaceIn("trial"), [b, c] = [await customer("b", { workspace_id: trial }), await customer("c", { workspace_id: trial })]; await addName(b, jo, "x.b.com"); await addName(b, jo, "y.b.com"); await addName(c, jo, "z.b.com");
    await expect(addName(c, jo, "v.b.com")).rejects.toThrow("During the trial a workspace has room for 3 names of your own. Choose a plan to add more.");
    // A site that is deleted takes its names along, but not what they cost.
    await closeSite("b"); forgetSite("b"); await expect(addName((await siteById("c"))!, jo, "v.b.com")).rejects.toThrow("During the trial");
  });
});

describe("In the background", () => {
  const run = (signal = new AbortController().signal) => chore.run(null, { state: {}, now: new Date(), signal });
  it("one that goes wrong holds up nobody", async () => {
    const [a, b] = [await customer("a"), await customer("b")], here = world.__frondsightNames as { caddy: object }, said = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const site of [a, b]) { const name = `stats.${site.id}.com`; await addName(site, jo, name); await look(site.id, name); lead(name); await look(site.id, name); await earlier(2 * MINUTE, name); }
    let calls = 0; world.__frondsightNames = { ...here, get caddy() { if (!calls++) throw new Error("something new"); return here.caddy; } }; try { expect(await run()).toEqual({}); } finally { world.__frondsightNames = here; }
    expect([(await view(a, "stats.a.com"))!.stage, (await view(b, "stats.b.com"))!.stage].sort()).toEqual(["certificate", "ready"]); expect(said.mock.calls).toEqual([[expect.stringMatching(/^\[frondsight\] could not look at stats\.[ab]\.com:$/), "something new"]]);
  });
  it("new names are found when their record is there", async () => {
    const site = await customer("a"), other = await customer("b"); await addName(site, jo, "stats.acme.com"); await addName(other, jo, "stats.other.com"); await run(); expect((await view(site))!.says).toContain("no record");
    lead("stats.acme.com"); lead("stats.other.com"); expect(await run()).toEqual({}); expect((await view(site))!.stage).toBe("waiting");
    await earlier(2 * MINUTE); await earlier(2 * MINUTE, "stats.other.com"); await run(); expect([(await view(site))!.stage, (await view(other, "stats.other.com"))!.stage]).toEqual(["ready", "ready"]);
  });
  it("are looked at every minute, although no minute is exactly as long as the one before", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.acme.com"); await run(); lead("stats.acme.com"); await earlier(MINUTE - 10_000); await run(); expect((await view(site))!.stage).toBe("ready");
  });
  it("tells whoever runs it when many come at once, when none come, and when some end", async () => {
    await makeSite("crowd", { workspace_id: await workspaceIn("active") }); const add = (n: number, extra: string) => sql(`insert into frondsight.site_names (site_id, name, state, good_until, try_at, asked_at, waits, certificate_until) select 'crowd', $2 || i || '.crowd.com', 'good', now() + interval '14 days', 'infinity', ${extra} from generate_series(1, $1::int) i`, [n, extra.length]);
    const notes = async () => (await sql<{ key: string; text: string }>("select key, text from frondsight.operator_notes order by key")).map(({ key, text }) => `${key.replace(/ \d{4}-.*$/, "")}: ${text}`);
    await run(); expect(await notes()).toEqual([]); dns.set(GOAL); await run(); expect(await notes()).toEqual([]); dns.set(GOAL, { a: [HERE] });
    // Two that did not come are the business of two customers, and not of this server.
    await add(2, "now(), 'rest', null"); await run(); expect(await notes()).toEqual([]); await sql("delete from frondsight.site_names");
    await add(3, "now(), 'rest', null"); await sql("update frondsight.site_names set misses = 1 where waits = 'rest'"); await add(85, "now(), null, now() + interval '90 days'"); await add(1, "now() - interval '1 day', null, now() + interval '3 days'"); await run(); await run();
    const [ending, many, missed] = await notes();
    expect(ending).toMatch(/^names ending: 1 certificate for names of customers ends within ten days: \S+1\.crowd\.com\. Caddy should/); expect(missed).toMatch(/^names missed: 3 certificates for names of customers did not come within three hours: \S+1\.crowd\.com, \S+2\.crowd\.com, \S+3\.crowd\.com\. When/);
    // It names the customer, because "look who it is" is no help at night.
    expect(many).toMatch(/^names many: .+ took 100 orders within three hours, where one that fails counts for four\..+ waits after 200\. Most came from .+ \([0-9a-f-]{36}\): 100\.$/);
  });
  it("leaves those who are closed or suspended alone, and nobody has to do anything about their certificates", async () => {
    const [a, b, c, d] = [await customer("a"), await customer("b"), await customer("c"), await customer("d")]; for (const { id } of [a, b, c, d]) for (const [name, extra] of [["old", { state: "good", good_until: inDays(9), certificate_until: inDays(5), try_at: inDays(1) }], ["new", {}]] as const) await insert("site_names", { site_id: id, name: `${name}.${id}.com`, ...extra });
    await sql("update frondsight.sites set closed_at = now() where id = 'a'"); await sql("update frondsight.workspaces set suspended_at = now() where id = $1", [b.workspace_id]); await sql("update frondsight.workspaces set closed_at = now(), delete_after = now() + interval '7 days' where id = $1", [c.workspace_id]);
    await run(); expect(new Set(dns.asked.filter(question => / new\.[abcd]\.com$/.test(question)).map(question => question.split(" ")[1]))).toEqual(new Set(["new.d.com"])); expect((await sql<{ text: string }>("select text from frondsight.operator_notes")).map(({ text }) => text)).toEqual([expect.stringMatching(/^1 certificate for names of customers ends within ten days: old\.d\.com\. /)]);
  });
  it("tells whoever runs it when the name that everybody points to has no address itself", async () => {
    await addName(await customer("a"), jo, "stats.acme.com"); const notes = () => sql<{ text: string }>("select text from frondsight.operator_notes"); await run(); expect(await notes()).toEqual([]);
    dns.set(GOAL, { silent: true }); await earlier(DAY); expect(await run()).toEqual({}); expect(await notes()).toEqual([]);
    dns.set(GOAL, { txt: ["hello"] }); await run(); expect(await notes()).toEqual([{ text: `The records for names of customers lead to ${GOAL}, and that name has no address itself. So none of them works, and none gets a certificate. Give it an A record with the address of this server: see "Names of customers" in docs/service.md.` }]);
  });
  it("fills no log on an install of one's own", async () => {
    const undo = hostedOn({ HOSTED: undefined }), warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try { await addName(await makeSite("own", { hostnames: ["www.acme.com"] }), jo, "stats.acme.com"); dns.set(GOAL); await run(); await run(); expect(warn.mock.calls).toEqual([[expect.stringMatching(/^\[frondsight\] for the operator: The records for names of your sites lead to .+: see docs\/own-domain\.md\.$/)]]); } finally { undo(); }
  });
  it("does nothing at all where no names are taken", async () => { const undo = hostedOn({ OWN_DOMAIN_TARGET: "off" }); try { await customer("a"); expect(await run()).toEqual({}); expect(dns.asked).toEqual([]); } finally { undo(); } });
});
