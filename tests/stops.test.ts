import { createTransport } from "nodemailer";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/unsubscribe/route.ts";
import { copyStops, readStop, setStop, stillWant, stopHeaders, stopLink, stopOf, stoppedAt, stoppedBy } from "../lib/alerts/stops.ts";
import { tx } from "../lib/core/db.ts";
import { hostedOn, makeSite, reset, sql, stop } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";

let before: () => void;
beforeAll(() => { before = hostedOn(); });
beforeEach(async () => { await reset(); await makeSite("s1", { name: "Shop" }); });
afterAll(async () => { before(); await stop(); });

const jo = "jo@example.com", kept = () => sql<{ site_id: string; kind: string; address_hash: string }>("select site_id, kind, address_hash from frondsight.mail_stops order by site_id, kind, address_hash");
const post = (url: string, init: RequestInit = {}) => POST(new Request(url, { method: "POST", ...init })), get = (url: string) => GET(new Request(url));
/** What the button on a page sends. */
const press = async (page: Response, url: string) => post(new URL(/<form method="post" action="([^"]+)"/.exec(await page.text())![1].replaceAll("&amp;", "&"), url).href, { body: new URLSearchParams() });

describe("the link at the end of a mail", () => {
  it("changes nothing when somebody opens it, or a program does", async () => {
    const link = stopLink("s1", "alerts", jo), page = await get(link), text = await page.text();
    expect(link).toMatch(/^https:\/\/stats\.example\.com\/api\/unsubscribe\?t=s1\.alerts\.[\w-]{43}\.[\w-]{27}$/);
    expect([page.status, text.includes("this address no longer gets alerts for Shop."), text.includes("<script")]).toEqual([200, true, false]);
    // Whoever has the link need not be the one with the address.
    expect(link + text).not.toMatch(/jo(@|%40)/);
    expect(await kept()).toEqual([]);
    expect(Object.fromEntries(["cache-control", "referrer-policy", "x-robots-tag"].map(name => [name, page.headers.get(name)]))).toEqual({ "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex" });
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  });
  it("speaks of an account only where everybody who gets a mail has one", async () => {
    const hint = async () => /<small>(.*?)<\/small>/.exec(await (await get(stopLink("s1", "alerts", jo))).text())![1];
    expect(await hint()).toBe("Nothing changes before you press the button. Mails about your account still come.");
    const back = hostedOn({ HOSTED: undefined }); try { expect(await hint()).toBe("Nothing changes before you press the button."); } finally { back(); }
  });
  it("stops them by its button, and lets them come again", async () => {
    const link = stopLink("s1", "weekly", jo), stopped = await press(await get(link), link), text = await stopped.clone().text();
    expect(text).toContain("This address no longer gets the summary of each week for Shop.");
    expect(await stillWant("s1", "weekly", [jo, "bo@example.com"])).toEqual(["bo@example.com"]);
    expect(await (await get(link)).text()).toContain("<h1>Stopped</h1>");
    const again = await press(await get(link), link);
    expect(again.status).toBe(200);
    expect(await stillWant("s1", "weekly", [jo])).toEqual([jo]);
    expect((await press(again, link)).status).toBe(200);
    expect(await stillWant("s1", "weekly", [jo])).toEqual([]);
  });
  it("stops them with one click of a mail program, in each form that it may take", async () => {
    // RFC 8058: a POST with this one field, as a form or as parts, without cookies, and never answered with another address.
    const form = new FormData(); form.set("List-Unsubscribe", "One-Click");
    for (const body of [form, new URLSearchParams({ "List-Unsubscribe": "One-Click" }), undefined, "x".repeat(100_000)]) {
      await reset(); await makeSite("s1");
      const answer = await post(stopLink("s1", "alerts", jo), { body });
      expect(answer.status).toBe(200);
      expect(await stillWant("s1", "alerts", [jo])).toEqual([]);
    }
  });
  it("arrives whole in the head of a mail", async () => {
    const box = await openMailbox(), link = stopLink("a-site-with-a-rather-long-id-of-its-own", "monthly", jo);
    try { await createTransport(box.url).sendMail({ from: "stats@example.com", to: jo, subject: "x", text: "x", headers: stopHeaders(link) }); } finally { await box.close(); }
    const { headers } = box.letters[0];
    expect(headers["list-unsubscribe"]).toBe(`<${link}>`);
    expect(headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
    expect(readStop(new URL(headers["list-unsubscribe"].slice(1, -1)).searchParams.get("t"))).toEqual(stopOf("a-site-with-a-rather-long-id-of-its-own", "monthly", jo));
  });
  it("is a button of the mail program only over https, and nothing without PUBLIC_URL", () => {
    let back = hostedOn({ HOSTED: undefined, PUBLIC_URL: "http://localhost:3000" });
    expect(stopHeaders(stopLink("s1", "alerts", jo))).toEqual({});
    expect(stopLink("s1", "alerts", jo)).toContain("http://localhost:3000/api/unsubscribe?t=");
    back(); back = hostedOn({ HOSTED: undefined, PUBLIC_URL: undefined });
    expect([stopLink("s1", "alerts", jo), stopHeaders("")]).toEqual(["", {}]);
    back();
  });
});

describe("what a link can do", () => {
  it("is one kind, one site and one mailbox", async () => {
    await makeSite("s2");
    for (let n = 0; n < 2; n++) await post(stopLink("s1", "alerts", " Jo+shop@Example.com "));
    expect(await kept()).toHaveLength(1);
    expect(await stillWant("s1", "alerts", [jo, "JO@example.com", "joe@example.com"])).toEqual(["joe@example.com"]);
    expect(await stillWant("s1", "weekly", [jo])).toEqual([jo]);
    expect(await stillWant("s2", "alerts", [jo])).toEqual([jo]);
    expect(await stillWant("s1", "alerts", [])).toEqual([]);
  });
  it("cannot be made up or changed", async () => {
    const token = new URL(stopLink("s1", "alerts", jo)).searchParams.get("t")!, [site, kind, hash, signed] = token.split("."), other = stopOf("s1", "alerts", "bo@example.com").hash;
    expect(readStop(token)).toEqual({ site, kind, hash });
    for (const wrong of [["s2", kind, hash, signed], [site, "weekly", hash, signed], [site, kind, other, signed], [site, kind, hash, `${signed.slice(0, -1)}${signed.endsWith("A") ? "B" : "A"}`], [site, "toString", hash, signed], [site, kind, hash, ""], [kind, hash, signed]].map(parts => parts.join(".")).concat("", "x", token.repeat(3), `${token}x`, ` ${token}`)) {
      expect(readStop(wrong), wrong).toBeNull();
      const url = `https://stats.example.com/api/unsubscribe?t=${encodeURIComponent(wrong)}`;
      expect([(await get(url)).status, (await post(url)).status]).toEqual([400, 400]);
    }
    expect([readStop(null), readStop(7), (await post("https://stats.example.com/api/unsubscribe")).status]).toEqual([null, null, 400]);
    expect(await kept()).toEqual([]);
  });
  it("ends with APP_SECRET, and then it says what to do", async () => {
    // The process reads its secret once, so the link comes from a second copy of the code.
    vi.stubEnv("APP_SECRET", "another-secret-another-secret-another-1"); vi.resetModules();
    const other = await import("../lib/alerts/stops.ts"), link = other.stopLink("s1", "alerts", jo);
    vi.unstubAllEnvs(); vi.resetModules();
    expect(link).not.toBe(stopLink("s1", "alerts", jo));
    const answer = await get(link);
    expect(answer.status).toBe(400);
    expect(await answer.text()).toContain("ask somebody who can change the settings of the site to take you off the list");
  });
  it("is harmless once the site is closed or gone", async () => {
    const link = stopLink("s1", "alerts", jo);
    await sql("update frondsight.sites set closed_at = now()"); await reset();
    expect((await post(link)).status).toBe(200);
    expect(await (await get(link)).text()).toContain("this address no longer gets alerts.");
    expect(await kept()).toEqual([]);
  });
  it("is not a switch that somebody can turn all day", async () => {
    const link = stopLink("s1", "alerts", jo), answers: number[] = [];
    for (let n = 0; n < 45; n++) answers.push((await post(`${link}${n % 2 ? "&again=1" : ""}`)).status);
    expect([answers.slice(0, 40).every(status => status === 200), answers.at(-1)]).toEqual([true, 429]);
    // Others, whose mail program asks from the same place, go on.
    expect((await post(stopLink("s1", "alerts", "bo@example.com"))).status).toBe(200);
    expect((await post(stopLink("s1", "weekly", jo))).status).toBe(200);
  });
  it("shows the name of the site as letters", async () => {
    await sql("update frondsight.sites set name = $1", ['<img src=x onerror="alert(1)">']); (globalThis as any).__frondsightSites.clear();
    for (const answer of [await get(stopLink("s1", "alerts", jo)), await post(stopLink("s1", "alerts", jo))]) { const text = await answer.text(); expect(text).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"); expect(text).not.toContain("<img"); }
  });
});

describe("what is kept", () => {
  it("is a mark and no address, and it goes with the site", async () => {
    await Promise.all([1, 2, 3].map(() => post(stopLink("s1", "alerts", jo))));
    const rows = await kept();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("jo@");
    // Without the secret of the install nobody can tell whose it is by trying addresses.
    const { createHash } = await import("node:crypto");
    for (const how of ["base64url", "hex"] as const) expect(rows[0].address_hash).not.toBe(createHash("sha256").update(jo).digest(how));
    await sql("delete from frondsight.sites");
    expect(await kept()).toEqual([]);
  });
  it("is shown where people are chosen", async () => {
    await setStop(stopOf("s1", "weekly", jo), true); await setStop(stopOf("s1", "alerts", jo), true);
    expect(await stoppedBy("s1", [jo, "bo@example.com"])).toEqual({ [jo]: ["alerts", "weekly"], "bo@example.com": [] });
    expect(await stoppedBy("s1", [])).toEqual({});
  });
  it("is shown to whoever stopped it, for all their sites at once", async () => {
    for (const site of ["s2", "s3"]) await makeSite(site);
    for (const [site, kind, address] of [["s1", "weekly", jo], ["s1", "alerts", jo], ["s2", "monthly", " JO@example.com"], ["s3", "alerts", "bo@example.com"]] as const) await setStop(stopOf(site, kind, address), true);
    expect(await stoppedAt("Jo@Example.com", ["s1", "s3", "gone"])).toEqual({ s1: ["alerts", "weekly"], s3: [], gone: [] });
    expect(await stoppedAt(jo, ["s2"])).toEqual({ s2: ["monthly"] });
    expect(await stoppedAt(jo, [])).toEqual({});
  });
  it("also counts for a new address", async () => {
    await makeSite("s2");
    for (const site of ["s1", "s2"]) await setStop(stopOf(site, "alerts", jo), true);
    await setStop(stopOf("s1", "alerts", "new@example.com"), true);
    for (const to of ["New@example.com", "jo+x@example.com"]) await tx(db => copyStops(jo, to, db));
    // The old address may be the one of somebody else too, who stopped the same mails.
    for (const site of ["s1", "s2"]) expect(await stoppedBy(site, [jo, "new@example.com"])).toEqual({ [jo]: ["alerts"], "new@example.com": ["alerts"] });
    expect(await kept()).toHaveLength(4);
  });
});
