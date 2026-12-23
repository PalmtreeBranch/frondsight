import { createServer as createPlain, type RequestListener } from "node:http";
import { createServer } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sitesFor } from "../lib/auth/rights.ts";
import { icons, iconsIn, pictureOf, pictureType } from "../lib/chores/icons.ts";
import { runChores } from "../lib/chores/run.ts";
import { runSoon } from "../lib/chores/soon.ts";
import type { Outside } from "../lib/core/outside.ts";
import { closeSite } from "../lib/workspace/close.ts";
import { certificate } from "./certificates.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { calledAt, closeWorld, called, freshWorld, hosts, openWorld, runChore } from "./note-servers.ts";
import { signedIn } from "./signed-in.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("a picture")]), ICO = Buffer.from("00000100010010100000", "hex"), SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
/** A website on this machine: what stands at each path, and 404 everywhere else. */
const site = (host: string, paths: Record<string, string | Buffer | { status: number; headers?: Record<string, string>; body?: string | Buffer }>) => {
  hosts[host] = (url, _, response) => {
    const found = paths[url.pathname]; if (found === undefined) return { status: 404, body: "Not here" };
    const { status, headers, body } = typeof found === "string" || Buffer.isBuffer(found) ? { status: 200, headers: {}, body: found } : { headers: {}, body: "", ...found };
    response.writeHead(status, headers).end(body);
  };
};
const naming = (...links: string[]) => `<!doctype html><html><head><title>Acme</title>${links.join("")}</head><body></body></html>`;
const ask = (host = "acme.example.com") => pictureOf(host, AbortSignal.timeout(20_000));

beforeEach(async () => { await reset(); await openWorld(); freshWorld(); });
afterEach(async () => { await closeWorld(); vi.restoreAllMocks(); });
afterAll(stop);

describe("a picture", () => {
  it("is told by how it begins, and never by its name", () => {
    expect(pictureType(PNG)).toBe("image/png"); expect(pictureType(Buffer.from("ffd8ffe000104a46", "hex"))).toBe("image/jpeg"); expect(pictureType(Buffer.from("GIF89a____"))).toBe("image/gif"); expect(pictureType(Buffer.from("GIF87a____"))).toBe("image/gif");
    expect(pictureType(Buffer.from("RIFF____WEBPVP8 "))).toBe("image/webp"); expect(pictureType(ICO)).toBe("image/x-icon");
    for (const other of [SVG, Buffer.from("<!doctype html>"), Buffer.from("RIFF____WAVEfmt "), Buffer.from("0000010000001010", "hex"), Buffer.from("00000200010010100000", "hex"), Buffer.from("8950", "hex"), Buffer.alloc(0), Buffer.from("GIF90a")]) expect(pictureType(other), other.toString("latin1").slice(0, 12)).toBeUndefined();
  });
  it("is found in the head of a page, in whatever way it is written", () => {
    const at = (...links: string[]) => iconsIn(naming(...links), "https://acme.example.com/en/");
    expect(at(`<link rel="icon" href="/favicon.png">`)).toEqual(["https://acme.example.com/favicon.png"]);
    expect(at(`<LINK REL='Shortcut Icon' HREF='icons/a.ico'/>`)).toEqual(["https://acme.example.com/en/icons/a.ico"]);
    expect(at(`<link href=//cdn.example.com/a.png rel=icon>`)).toEqual(["https://cdn.example.com/a.png"]);
    expect(at(`<link\n  rel = "icon"\n  href = " /a.png?w=64&amp;q=75 "\n>`)).toEqual(["https://acme.example.com/a.png?w=64&q=75"]);
    expect(at(`<link rel="icon" href="http://acme.example.com/old.png">`)).toEqual(["https://acme.example.com/old.png"]);
    expect(at(`<base href="/shop/">`, `<link rel="icon" href="a.png">`)).toEqual(["https://acme.example.com/shop/a.png"]);
    expect(at(`<link rel="icon" href="/a.png">`, `<link rel="icon" href="/a.png">`)).toHaveLength(1);
    for (const none of [`<link rel="stylesheet" href="/icon.css">`, `<link rel="mask-icon" href="/a.png">`, `<link rel="icon">`, `<link rel="icon" href="">`, `<link rel="icon" href="data:image/png;base64,iVBORw0KGgo=">`, `<link rel="icon" href="javascript:alert(1)">`,
      `<link rel="icon" href="/a.svg">`, `<link rel="icon" type="image/svg+xml" href="/a">`, `<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22x%22></svg>">`, `<link rel="icon" href="https://">`, `<a rel="icon" href="/a.png">`]) expect(at(none), none).toEqual([]);
  });
  it("is the one that suits a small tile best", () => {
    const at = (...links: string[]) => iconsIn(naming(...links), "https://acme.example.com/").map(address => new URL(address).pathname.slice(1));
    const link = (href: string, sizes?: string, rel = "icon", more = "") => `<link rel="${rel}" href="/${href}"${sizes ? ` sizes="${sizes}"` : ""}${more}>`;
    expect(at(link("16", "16x16"), link("32", "32x32"), link("512", "512x512"), link("192", "192x192"), link("touch", undefined, "apple-touch-icon"))).toEqual(["192", "512", "touch", "32", "16"]);
    expect(at(link("unknown"), link("touch", "180x180", "apple-touch-icon-precomposed"), link("many", "16x16 32x32 48x48"))).toEqual(["many", "touch", "unknown"]);
    expect(at(link("dark", "64x64", "icon", ` media="(prefers-color-scheme: dark)"`), link("small", "16x16"))).toEqual(["small", "dark"]);
  });
  it("costs no time in a page that was made to cost some", () => {
    // The work is counted, and not the clock: that goes on while others have their turn.
    const before = process.cpuUsage();
    for (const page of ["<link ".repeat(80_000), "<link" + " ".repeat(499_000), `<link rel="`.repeat(45_000), `<link ${"a".repeat(1_900)}>`.repeat(260), `<link rel=icon ${"href".repeat(480)}>`.repeat(250), "<base ".repeat(80_000), `<link rel=icon href=/${"a".repeat(1_000)}>`.repeat(480)]) iconsIn(page, "https://acme.example.com/");
    expect(process.cpuUsage(before).user / 1_000).toBeLessThan(1_500);
  });
});

describe("a website that is asked for its picture", () => {
  it("gives the one that its page names, or else the one that every browser asks for", async () => {
    site("acme.example.com", { "/": naming(`<link rel="icon" href="/a.png">`), "/a.png": PNG, "/favicon.ico": ICO }); expect(await ask()).toEqual({ type: "image/png", body: PNG }); expect(called).toEqual(["https://acme.example.com/", "https://acme.example.com/a.png"]);
    site("acme.example.com", { "/": naming(), "/favicon.ico": ICO }); expect(await ask()).toEqual({ type: "image/x-icon", body: ICO });
    site("acme.example.com", { "/": { status: 503, body: naming(`<link rel="icon" href="/a.png">`) }, "/a.png": PNG, "/favicon.ico": ICO }); expect(await ask()).toEqual({ type: "image/x-icon", body: ICO });
  });
  it("is followed to where it leads, and asked with www when it only answers there", async () => {
    site("acme.example.com", { "/": { status: 301, headers: { location: "https://www.acme.example.com/en" } } }); site("www.acme.example.com", { "/en": naming(`<link rel="icon" href="a.png">`), "/a.png": { status: 302, headers: { location: "https://cdn.example.com/a.png" } } }); site("cdn.example.com", { "/a.png": PNG });
    expect(await ask()).toEqual({ type: "image/png", body: PNG });
    delete hosts["acme.example.com"]; site("www.acme.example.com", { "/": naming(), "/favicon.ico": ICO }); called.length = 0; expect(await ask()).toEqual({ type: "image/x-icon", body: ICO }); expect(called).toEqual(["https://acme.example.com/", "https://www.acme.example.com/", "https://www.acme.example.com/favicon.ico"]);
    freshWorld(); expect(await ask()).toBeUndefined(); expect(called).toEqual(["https://acme.example.com/", "https://www.acme.example.com/"]);
  });
  it("is asked for three pictures at most, and none counts that is something else", async () => {
    const links = ["svg.png", "page.png", "gone.png", "fourth.png"].map(name => `<link rel="icon" href="/${name}" sizes="64x64">`);
    site("acme.example.com", { "/": naming(...links), "/svg.png": { status: 200, headers: { "content-type": "image/png" }, body: SVG }, "/page.png": "<html></html>", "/gone.png": { status: 404, body: PNG }, "/fourth.png": PNG });
    expect(await ask()).toBeUndefined(); expect(called.map(address => new URL(address).pathname)).toEqual(["/", "/svg.png", "/page.png", "/gone.png", "/favicon.ico"]);
  });
  it("sends no more than is wanted, and is not waited for", async () => {
    const large = Buffer.concat([PNG, Buffer.alloc(5_000_000)]), just = Buffer.concat([PNG, Buffer.alloc(100_000 - PNG.length)]);
    site("acme.example.com", { "/": naming(`<link rel="icon" href="/large.png">`, `<link rel="icon" href="/just.png">`), "/large.png": large, "/just.png": just }); expect((await ask())?.body.length).toBe(100_000);
    // A page of many megabytes still says at its beginning where the picture is.
    site("acme.example.com", { "/": `${naming(`<link rel="icon" href="/a.png">`)}${"<p>Text</p>".repeat(400_000)}<link rel="icon" href="/late.png" sizes="64x64">`, "/a.png": PNG, "/late.png": ICO }); expect((await ask())?.type).toBe("image/png");
    hosts["acme.example.com"] = () => {}; const began = performance.now(), end = new AbortController(), work = pictureOf("acme.example.com", end.signal); setTimeout(() => end.abort(new Error("The time is up.")), 100); await expect(work).rejects.toThrow("The time is up."); expect(performance.now() - began).toBeLessThan(2_000);
  });
  it("leads nowhere but to the internet, on an install of one's own as well", async () => {
    const authority = certificate(["Authority of a test"], { authority: true }), { cert, key } = certificate(["acme.example.com"], { by: authority }), got: string[] = [], inside: string[] = [];
    const secret = createPlain((request, response) => { inside.push(request.url!); response.end(PNG); }); await new Promise<void>(done => secret.listen(0, "127.0.0.1", done)); const own = `127.0.0.1:${(secret.address() as AddressInfo).port}`;
    let page = ""; const serve: RequestListener = (request, response) => { got.push(request.url!); if (request.url === "/on.png") return void response.writeHead(302, { location: `http://${own}/a.png` }).end(); if (request.url === "/home.png") return void response.writeHead(302, { location: "https://127.0.0.1/a.png" }).end(); response.end(request.url === "/" ? page : request.url === "/a.png" ? PNG : ""); };
    const server = createServer({ cert, key }, serve); await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    for (const off of [() => {}, hostedOn()]) {
      const opened: string[] = []; holder.__frondsightOutside = { ca: authority.cert, find: async host => (host === "acme.example.com" ? ["8.8.8.8"] : ["10.0.0.7"]), open: ip => { opened.push(ip); return connect({ host: "127.0.0.1", port: (server.address() as AddressInfo).port }); } };
      page = naming(`<link rel="icon" href="/a.png">`); expect(await ask()).toEqual({ type: "image/png", body: PNG });
      page = naming(`<link rel="icon" href="http://${own}/a.png">`, `<link rel="icon" href="/on.png">`, `<link rel="icon" href="/home.png">`); got.length = 0; expect(await ask()).toBeUndefined(); expect(got).toEqual(["/", "/on.png", "/home.png", "/favicon.ico"]);
      page = naming(`<link rel="icon" href="https://inside.example.com/a.png">`, `<link rel="icon" href="https://127.0.0.1/a.png">`, `<link rel="icon" href="https://[::1]/a.png">`); expect(await ask()).toBeUndefined();
      for (const host of ["inside.example.com", "127.0.0.1", "localhost", "169.254.169.254"]) expect(await ask(host), host).toBeUndefined();
      expect(new Set(opened)).toEqual(new Set(["8.8.8.8"])); expect(inside).toEqual([]); off();
    }
    for (const one of [server, secret]) { one.closeAllConnections(); await new Promise(done => one.close(done)); }
  });
});

describe("the pictures of all sites", () => {
  const round = () => runChores("outside", { chores: [icons], fresh: true }), due = () => sql("update frondsight.chores set next_at = now() where id = 'icon'");
  const kept = (id: string) => sql<{ host: string; type: string | null; body: Buffer | null; today: boolean }>("select host, type, body, asked_at > now() - interval '1 minute' as today from frondsight.site_icons where site_id = $1", [id]);
  const waits = async () => (await sql("select site_id from frondsight.chores where id = 'icon' order by 1")).map(row => row.site_id);
  beforeEach(() => sql("delete from frondsight.chores"));

  it("are fetched for every site with a domain, and after that nothing waits for them", async () => {
    site("one.example.com", { "/": naming(), "/favicon.ico": ICO }); await makeSite("one", { hostnames: ["one.example.com", "other.example.com"] }); await makeSite("two", { hostnames: ["two.example.com"] }); await makeSite("bare");
    await round(); expect(await waits()).toEqual(["one", "two"]); expect(called).toEqual([]); await due(); expect(await round()).toBe(2);
    expect(await kept("one")).toEqual([{ host: "one.example.com", type: "image/x-icon", body: ICO, today: true }]); expect(await kept("two")).toEqual([{ host: "two.example.com", type: null, body: null, today: true }]); expect(await kept("bare")).toEqual([]); expect(calledAt("other.example.com")).toEqual([]);
    await round(); expect(await waits()).toEqual([]);
  });
  it("are asked for again in good time, and at once for another domain", async () => {
    await makeSite("s1", { hostnames: ["one.example.com"], created_at: new Date(Date.now() - 40 * 86_400_000) }); const put = async (type: string | null, days: number, host = "one.example.com") => { await sql("delete from frondsight.site_icons"); await insert("site_icons", { site_id: "s1", host, type, body: type && PNG, asked_at: new Date(Date.now() - days * 86_400_000) }); await round(); return (await waits()).length; };
    expect([await put(null, 29.9), await put(null, 30.1), await put("image/png", 30.1), await put("image/png", 89.9), await put("image/png", 90.1), await put("image/png", 0, "old.example.com")]).toEqual([0, 1, 0, 0, 1, 1]);
    // A new site is often not online yet.
    await sql("update frondsight.sites set created_at = now() - interval '3 days'"); expect([await put(null, 0.9), await put(null, 1.1), await put("image/png", 1.1)]).toEqual([0, 1, 0]);
  });
  it("stay when a site does not answer for once, and go with their domain", async () => {
    const row = await makeSite("s1", { hostnames: ["one.example.com"] }); site("one.example.com", { "/": naming(), "/favicon.ico": PNG }); await runChore(icons, row); expect((await kept("s1"))[0].type).toBe("image/png"); await sql("update frondsight.site_icons set asked_at = now() - interval '91 days'");
    freshWorld(); await runChore(icons, row); expect(await kept("s1")).toEqual([{ host: "one.example.com", type: "image/png", body: PNG, today: true }]);
    // What the process remembers of the site is older than its new domain.
    await sql("update frondsight.sites set hostnames = '{two.example.com}'"); await runChore(icons, row); expect(await kept("s1")).toEqual([{ host: "two.example.com", type: null, body: null, today: true }]);
    await sql("update frondsight.sites set hostnames = '{}'"); called.length = 0; await runChore(icons, row); expect(called).toEqual([]); await sql("delete from frondsight.sites"); await runChore(icons, row); expect(await kept("s1")).toEqual([]);
  });
  it("are asked for by nobody who is gone, and only show with the domain that they came from", async () => {
    const off = hostedOn(); try {
      const open = await workspaceIn("trial"), member = await makeMember("ann@example.com", "viewer", open), icon = async (id: string) => (await sitesFor(member.id)).find(entry => entry.id === id)?.icon;
      for (const [id, workspace_id] of [["here", open], ["shut", open], ["bad", await workspaceIn("suspended")], ["gone", await workspaceIn("closed")]] as const) await makeSite(id, { workspace_id, hostnames: [`${id}.example.com`] });
      await closeSite("shut", "ann@example.com"); await round(); expect(await waits()).toEqual(["here"]); expect(await icon("here")).toBeNull();
      site("here.example.com", { "/": naming(), "/favicon.ico": PNG }); await runSoon("icon", "here"); expect(await round()).toBe(1); const first = await icon("here"); expect(first).toBeGreaterThan(Date.now() / 1_000 - 60);
      await sql("update frondsight.site_icons set asked_at = asked_at + interval '1 millisecond'"); expect(await icon("here")).not.toBe(first); await sql("update frondsight.sites set hostnames = '{new.example.com}' where id = 'here'"); expect(await icon("here")).toBeNull();
    } finally { off(); }
  });
  it("go to a browser as nothing but a picture, for a day", async () => {
    await makeSite("s1", { hostnames: ["one.example.com"] }); const ann = await signedIn(await makeMember("ann@example.com", "viewer")), { GET } = await import("../app/api/app/[site]/icon/route.ts"), get = () => ann.ask(GET, "/api/app/s1/icon?v=1", { site: "s1" });
    expect((await get()).status).toBe(404); await insert("site_icons", { site_id: "s1", host: "one.example.com" }); expect((await get()).status).toBe(404); await sql("update frondsight.site_icons set type = 'image/png', body = $1", [PNG]);
    const answer = await get(); expect(answer.status).toBe(200); expect(Buffer.from(await answer.arrayBuffer())).toEqual(PNG);
    expect(Object.fromEntries(answer.headers)).toEqual({ "content-type": "image/png", "content-length": String(PNG.length), "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cache-control": "private, max-age=86400" });
  });
});
