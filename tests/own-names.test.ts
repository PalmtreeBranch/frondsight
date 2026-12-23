import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, inDays, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { GET as asks } from "../app/internal/ask/route.ts";
import { names as chore } from "../lib/chores/names.ts";
import { closeSite } from "../lib/workspace/close.ts";
import { forgetSite, siteById, type Site } from "../lib/core/sites.ts";
import { forgetAllowed, isAllowed } from "../lib/domain/allowed.ts";
import { certify, MOST, tend } from "../lib/domain/certificate.ts";
import { hostOf, lookAt, proofName, proofOf, type State } from "../lib/domain/look.ts";
import { proposal, readName, target } from "../lib/domain/name.ts";
import { addName, look, nameOf, namesOf, noteName, removeName, tagOrigin } from "../lib/domain/names.ts";
import { viewOf } from "../lib/domain/say.ts";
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
    [{ HOSTED: undefined }, ""], [{ HOSTED: undefined, OWN_DOMAIN_TARGET: "names.acme.net" }, "names.acme.net"],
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
    ["an address of ours in a domain that allows another authority only", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "pki.goog"], ["issue", "sectigo.com; policy=ev"]] } }, "caa", { only: ["pki.goog", "sectigo.com"] }],
    ["a domain that allows nobody", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", ";"]] } }, "caa", { only: [] }],
    ["a CNAME, for which our own rules count", { "x.acme.com": { cname: GOAL }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "pki.goog"]] } }, "good"],
    ["rules that allow us with a condition", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["issue", "letsencrypt.org; validationmethods=http-01"]] } }, "good"],
    ["rules that only say where to complain", { "x.acme.com": { a: [HERE] }, "acme.com": { ns: ["ada.ns.cloudflare.com"], caa: [["iodef", "mailto:x@acme.com"]] } }, "good"],
  ];
  it.each(cases)("%s", async (_, records, state, seen = {}) => {
    for (const [name, record] of Object.entries(records)) dns.set(name, record);
    const found = await lookAt("x.acme.com", GOAL);
    expect(found.state).toBe(state); expect(found.seen).toMatchObject({ zone: "acme.com", at: "Cloudflare", ...seen });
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
  it("nobody can say when no name server answers, and it never takes longer than it may", async () => {
    dns.set("x.acme.com", { silent: true });
    const began = performance.now(); expect(await lookAt("x.acme.com", GOAL, 300)).toEqual({ state: "silent", seen: {}, text: [] }); expect(performance.now() - began).toBeLessThan(1_400);
  });
  it("knows who runs the domain, so nobody has to search for it", () => {
    expect(["Ada.NS.Cloudflare.com.", "ns-12.awsdns-34.co.uk", "ns01.domaincontrol.com", "ns1.example.org", "evil-cloudflare.com"].map(hostOf)).toEqual(["Cloudflare", "Amazon Route 53", "GoDaddy", undefined, undefined]);
  });
});

describe("A new name", () => {
  it("waits for the record, gets its certificate, and then the tag loads from it", async () => {
    const site = await customer("a");
    expect(await addName(site, jo, "Stats.Acme.com")).toBe("stats.acme.com"); expect((await view(site))!).toMatchObject({ stage: "waiting", says: "We look whether stats.acme.com leads to us." });
    await tend(site.id, "stats.acme.com", 8_000);
    expect((await view(site))!).toMatchObject({ stage: "waiting", says: expect.stringContaining("There is no record for stats.acme.com yet."), at: "Cloudflare", records: [{ type: "CNAME", name: "stats", whole: "stats.acme.com", value: GOAL }] });
    // Nobody has shown anything yet, so Caddy gets nothing for it.
    expect(await isAllowed("stats.acme.com")).toBe(false); expect(caddy.ordered).toEqual([]); expect(await tagOrigin(site.id, OURS)).toBe(OURS);
    lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000);
    expect((await view(site))!).toMatchObject({ stage: "ready", warning: "", until: expect.any(Date) }); expect(caddy.ordered).toEqual(["stats.acme.com"]); expect(await tagOrigin(site.id, OURS)).toBe("https://stats.acme.com");
    // The next look is a day away.
    const { again } = (await nameOf(site.id, "stats.acme.com"))!; expect(again!.getTime() - Date.now()).toBeGreaterThan(22 * HOUR);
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
    expect(await says({ a: ["198.51.100.20"] })).toBe(`stats.acme.com leads to 198.51.100.20, and it has to lead to ${GOAL}. Change the record. If something of yours runs there, remove this name here and take another one.`);
    expect(await says({ a: ["104.20.23.154"] })).toContain('Set the proxy status of the record to "DNS only".');
    expect(await says({ cname: `${GOAL}.acme.com` })).toContain(`Put a full stop behind ${GOAL}.`);
    dns.set("stats.acme.com.acme.com", { cname: GOAL }); expect(await says()).toContain("Write only stats into the field for the name."); dns.set("stats.acme.com.acme.com");
    dns.set("acme.com", { ns: ["ns1.example.net"], caa: [["issue", "pki.goog"]] }); expect(await says({ a: [HERE] })).toBe('The CAA records of your domain allow certificates from pki.goog only. Ours come from letsencrypt.org. Add one more CAA record with 0 issue "letsencrypt.org".');
    expect(caddy.asked).toEqual([]);
  });
  it("on an install of one's own belongs to whoever enters it", async () => {
    const undo = hostedOn({ HOSTED: undefined, OWN_DOMAIN_TARGET: GOAL });
    try { const site = await makeSite("own"); lead("stats.acme.com"); await addName(site, jo, "stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready"); await expect(addName(await makeSite("two"), jo, "stats.acme.com")).rejects.toThrow("Another site here has stats.acme.com already."); } finally { undo(); }
  });
});

describe("Whose a name is", () => {
  const prove = (site: Site, name = "stats.acme.com") => dns.set(proofName(name), { txt: ["something else", proofOf(site.id, name)] });
  it("a record that was there before shows nothing, so nobody gets a name that somebody else let go", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await ready(a); await removeName(a.id, "stats.acme.com");
    expect(await isAllowed("stats.acme.com")).toBe(false);
    await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000);
    expect((await view(b))!).toMatchObject({ stage: "waiting", says: "stats.acme.com leads to us. One more record shows that this name is yours. Make it beside the first one.", records: [{ type: "CNAME" }, { type: "TXT", name: "_frondsight.stats", whole: "_frondsight.stats.acme.com", value: proofOf("b", "stats.acme.com") }] });
    // Neither when the first one is long forgotten, nor when it is entered once more.
    await earlier(8 * DAY); await chore.run(null, { state: {}, now: new Date(), signal: new AbortController().signal }); expect(await namesOf(a.id)).toEqual([]);
    await removeName(b.id, "stats.acme.com"); await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting"); expect(await isAllowed("stats.acme.com")).toBe(false);
    prove(b); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("ready");
  });
  it("whoever shows it with a record gets it from the one who has it, with its certificate, and that one hears of it", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await ready(a); await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000);
    // The answer is the same as for a name that nobody has. Somebody else's proof is none.
    expect((await view(b))!.says).toBe("stats.acme.com leads to us. One more record shows that this name is yours. Make it beside the first one."); prove(a); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting"); expect(box.letters).toHaveLength(0);
    prove(b); await tend(b.id, "stats.acme.com", 8_000);
    expect((await view(b))!.stage).toBe("ready"); expect(caddy.ordered).toEqual(["stats.acme.com"]); expect(await tagOrigin(a.id, OURS)).toBe(OURS);
    expect((await view(a))!).toMatchObject({ stage: "removed", says: expect.stringContaining("it belongs to another site now"), records: [] });
    expect(box.letters.map(letter => [letter.to, letter.headers.subject])).toEqual([[["a@example.com"], "stats.acme.com is set up for another site now"]]); expect(box.letters[0].text).toContain("look who can change the records of your domain"); expect(box.letters[0].text).not.toMatch(/\bb\b|b@example/);
  });
  it("of two who wait for the same record, the one who shows it", async () => {
    const [a, b] = [await customer("a"), await customer("b")];
    for (const site of [a, b]) { await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); }
    lead("stats.acme.com"); for (const site of [a, b]) { await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.records).toHaveLength(2); }
    prove(a); await tend(a.id, "stats.acme.com", 8_000); expect((await view(a))!.stage).toBe("ready"); expect((await view(b))!.stage).toBe("waiting");
    // What b saw before is worth nothing any more, also when a lets it go.
    await removeName(a.id, "stats.acme.com"); await earlier(8 * DAY); await sql("delete from frondsight.site_names where site_id = 'a'"); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting");
  });
  it("whoever typed it long ago and gave up holds nobody up", async () => {
    const [a, b] = [await customer("a"), await customer("b")]; await addName(b, jo, "stats.acme.com"); await look(b.id, "stats.acme.com"); await earlier(8 * DAY); await look(b.id, "stats.acme.com");
    await ready(a); await tend(b.id, "stats.acme.com", 8_000); expect((await view(b))!.stage).toBe("waiting"); expect((await view(a))!.stage).toBe("ready");
  });
  it("in one workspace it can move, but never stand twice", async () => {
    const a = await customer("a"), b = await customer("b", { workspace_id: a.workspace_id }); await ready(a);
    await expect(addName(b, jo, "stats.acme.com")).rejects.toThrow("Another site of your workspace has stats.acme.com already. Remove it there first, or take another name."); await expect(addName(a, jo, "stats.acme.com")).rejects.toThrow("stats.acme.com is on the list already.");
    await removeName(a.id, "stats.acme.com"); await addName(b, jo, "stats.acme.com"); await tend(b.id, "stats.acme.com", 8_000);
    expect((await view(b))!.stage).toBe("ready"); expect(caddy.ordered).toEqual(["stats.acme.com"]); expect(box.letters).toHaveLength(0);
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
  it("one that did not come is not asked for again until an hour later, then two, whatever anybody does", async () => {
    const site = await customer("a"); caddy.days = null; await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 5_000);
    expect((await view(site))!).toMatchObject({ stage: "certificate", says: expect.stringMatching(/did not come\. We try again at \d\d:\d\d, and your old tag goes on counting until then\.$/) }); expect(await isAllowed("stats.acme.com")).toBe(false);
    const { length } = caddy.ordered; await tend(site.id, "stats.acme.com", 5_000); await removeName(site.id, "stats.acme.com"); await addName(site, jo, "stats.acme.com"); await tend(site.id, "stats.acme.com", 5_000); expect(caddy.ordered).toHaveLength(length); expect((await nameOf(site.id, "stats.acme.com"))!.misses).toBe(1);
    await earlier(61 * MINUTE); await tend(site.id, "stats.acme.com", 5_000); expect(caddy.ordered.length).toBeGreaterThan(length); expect((await nameOf(site.id, "stats.acme.com"))!).toMatchObject({ misses: 2, waits: "rest" });
    await earlier(61 * MINUTE); caddy.days = 90; await tend(site.id, "stats.acme.com", 5_000); expect((await view(site))!.stage).toBe("certificate");
    await earlier(60 * MINUTE); await tend(site.id, "stats.acme.com", 5_000); expect((await view(site))!.stage).toBe("ready"); expect((await nameOf(site.id, "stats.acme.com"))!).toMatchObject({ misses: 0, waits: null });
  });
  it("an authority that takes its time is waited for, but not for ever", async () => {
    const site = await customer("a"); await addName(site, jo, "stats.acme.com"); await look(site.id, "stats.acme.com"); lead("stats.acme.com"); caddy.slow = 60_000; await tend(site.id, "stats.acme.com", 2_000);
    expect((await view(site))!.says).toBe("stats.acme.com leads to us. The certificate is on its way, which takes a minute at most."); await certify(site.id, "stats.acme.com", 200); expect(caddy.ordered).toHaveLength(1);
    await earlier(10 * MINUTE); await certify(site.id, "stats.acme.com", 200); expect((await nameOf(site.id, "stats.acme.com"))!).toMatchObject({ misses: 1, waits: "rest" });
  });
  it("many at once wait for their turn, and those who pay come first", async () => {
    const paying = await customer("a"), trying = await customer("b", { workspace_id: await workspaceIn("trial") }), crowd = await makeSite("crowd", { workspace_id: await workspaceIn("active") });
    const fill = (n: number) => sql("insert into frondsight.site_names (site_id, name, state, asked_at, certificate_until, good_until, try_at) select 'crowd', 'n' || i || '.crowd.com', 'good', now(), now() + interval '90 days', now() + interval '14 days', 'infinity' from generate_series(1, $1::int) i on conflict do nothing", [n]);
    const enter = async (site: Site, name: string) => { await addName(site, jo, name); await look(site.id, name); lead(name); await tend(site.id, name, 8_000); return (await view(site, name))!; };
    await fill(MOST / 2); expect((await enter(trying, "stats.b.com"))).toMatchObject({ stage: "certificate", says: "stats.b.com leads to us. Many names are waiting for a certificate right now. Yours comes by itself, in three hours at the latest." }); expect((await enter(paying, "stats.a.com")).stage).toBe("ready");
    await fill(MOST); expect((await enter(paying, "two.a.com")).stage).toBe("certificate"); expect(caddy.ordered).toEqual(["stats.a.com"]);
    // One that failed again and again counts for as often as it was tried.
    await sql("update frondsight.site_names set asked_at = now() - interval '4 hours' where site_id = $1", [crowd.id]); await sql("update frondsight.site_names set asked_at = now(), misses = $1, waits = 'rest' where name = 'n1.crowd.com'", [MOST]); await tend(paying.id, "two.a.com", 8_000); expect((await view(paying, "two.a.com"))!.stage).toBe("certificate");
    await sql("update frondsight.site_names set asked_at = now() - interval '4 hours' where name = 'n1.crowd.com'"); await tend(paying.id, "two.a.com", 8_000); await tend(trying.id, "stats.b.com", 8_000); expect([(await view(paying, "two.a.com"))!.stage, (await view(trying, "stats.b.com"))!.stage]).toEqual(["ready", "ready"]);
  });
  it("one that ends although it should have been renewed is told, once", async () => {
    const site = await customer("a"); caddy.days = 5; await ready(site); await tend(site.id, "stats.acme.com", 8_000);
    expect((await view(site))!.warning).toMatch(/^The certificate ends on .+, and a new one has not come yet\. We ask for it every day\.$/); expect(box.letters.map(letter => letter.headers.subject)).toEqual(["The certificate of stats.acme.com ends soon"]);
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
    expect((await view(site))!).toMatchObject({ stage: "ready", warning: "There is no record for stats.acme.com any more. Put the record back." }); expect(box.letters).toHaveLength(0);
    await earlier(11 * MINUTE); await look(site.id, "stats.acme.com"); await look(site.id, "stats.acme.com");
    expect((await view(site))!).toMatchObject({ stage: "broken", says: "There is no record for stats.acme.com any more. The script cannot load there, so visits are missing. Put the record back. Until then, use the tag with our address." });
    expect(box.letters.map(letter => letter.headers.subject)).toEqual(["stats.acme.com does not lead to us any more"]); expect(box.letters[0].text).toContain("https://stats.example.com/a/settings?tab=domain"); expect(await tagOrigin(site.id, OURS)).toBe(OURS);
    await earlier(12 * DAY); await look(site.id, "stats.acme.com"); expect(await isAllowed("stats.acme.com")).toBe(true); expect((await nameOf(site.id, "stats.acme.com"))!.again!.getTime() - Date.now()).toBeLessThan(2 * HOUR);
    await earlier(3 * DAY); await look(site.id, "stats.acme.com"); expect(await isAllowed("stats.acme.com")).toBe(false); expect((await nameOf(site.id, "stats.acme.com"))!.again!.getTime() - Date.now()).toBeGreaterThan(20 * HOUR);
    lead("stats.acme.com"); await tend(site.id, "stats.acme.com", 8_000); expect((await view(site))!.stage).toBe("ready"); expect(await tagOrigin(site.id, OURS)).toBe("https://stats.acme.com"); expect(box.letters).toHaveLength(1);
  });
  it("is not given up because name servers are silent, until that has lasted for two days", async () => {
    const site = await customer("a"); await ready(site); dns.set("stats.acme.com", { silent: true });
    await look(site.id, "stats.acme.com", 200); await earlier(47 * HOUR); await look(site.id, "stats.acme.com", 200); expect((await view(site))!).toMatchObject({ stage: "ready", warning: "The name servers of acme.com did not answer. We ask again by ourselves." }); expect(box.letters).toHaveLength(0);
    await earlier(2 * HOUR); await look(site.id, "stats.acme.com", 200); expect((await view(site))!.stage).toBe("broken"); expect(box.letters).toHaveLength(1);
  });
  it("may go through a proxy of its own as long as visits come through it", async () => {
    const site = await customer("a"); await ready(site); noteName("a", "Stats.Acme.com:443"); noteName("a", "stats.nobody.com"); noteName("a", null);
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
  it("new names are found when their record is there, and one that goes wrong holds up nobody", async () => {
    const site = await customer("a"), other = await customer("b"); await addName(site, jo, "stats.acme.com"); await addName(other, jo, "stats.other.com"); await run(); expect((await view(site))!.says).toContain("no record");
    lead("stats.acme.com"); lead("stats.other.com"); expect(await run()).toEqual({}); expect((await view(site))!.stage).toBe("waiting");
    await earlier(2 * MINUTE); await earlier(2 * MINUTE, "stats.other.com"); await run(); expect([(await view(site))!.stage, (await view(other, "stats.other.com"))!.stage]).toEqual(["ready", "ready"]);
  });
  it("tells whoever runs it when many come at once, when none come, and when some end", async () => {
    await makeSite("crowd", { workspace_id: await workspaceIn("active") }); const add = (n: number, extra: string) => sql(`insert into frondsight.site_names (site_id, name, state, good_until, try_at, asked_at, waits, certificate_until) select 'crowd', $2 || i || '.crowd.com', 'good', now() + interval '14 days', 'infinity', ${extra} from generate_series(1, $1::int) i`, [n, extra.length]);
    const notes = async () => (await sql<{ key: string; text: string }>("select key, text from frondsight.operator_notes order by key")).map(({ key, text }) => `${key.replace(/ \d{4}-.*$/, "")}: ${text}`);
    await run(); expect(await notes()).toEqual([]);
    await add(3, "now(), 'rest', null"); await add(48, "now(), null, now() + interval '90 days'"); await add(1, "now() - interval '1 day', null, now() + interval '3 days'"); await run(); await run();
    expect(await notes()).toEqual([expect.stringMatching(/^names ending: 1 certificate for names of customers ends within 14 days\./), expect.stringMatching(/^names many: .+ 51 certificates/), expect.stringMatching(/^names missed: 3 certificates/)]);
  });
  it("does nothing at all where no names are taken", async () => { const undo = hostedOn({ OWN_DOMAIN_TARGET: "off" }); try { await customer("a"); expect(await run()).toEqual({}); expect(dns.asked).toEqual([]); } finally { undo(); } });
});
