import { createServer as createPlain, type IncomingMessage, type RequestListener, type Server } from "node:http";
import { createServer } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { askedToWait, callOut, OutsideProblem, readAddress, type Outside } from "../lib/core/outside.ts";
import { isFresh, sign, signedBy, standardHeaders, standardId, standardKey } from "../lib/core/signature.ts";
import { certificate } from "./certificates.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
const authority = certificate(["Authority of a test"], { authority: true }), good = certificate(["hooks.example.com", "feed.example.com"], { by: authority });
const servers: Server[] = [];
async function listen(server: Server): Promise<number> { servers.push(server); await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); return (server.address() as AddressInfo).port; }
const secure = (serve: RequestListener, { cert, key } = good) => listen(createServer({ cert, key }, serve) as unknown as Server);
const usual = (serve: RequestListener) => listen(createPlain(serve));
const read = async (request: IncomingMessage) => { let text = ""; for await (const part of request) text += part; return text; };
/** Lets names lead to addresses, and addresses to servers of this test. */
function world(names: Record<string, string[] | (() => string[])>, ports: Record<string, number>, more: Outside = {}) {
  const seen = { asked: [] as string[], opened: [] as string[], waited: [] as number[] };
  holder.__frondsightOutside = {
    ca: authority.cert, wait: async ms => { seen.waited.push(ms); },
    find: async host => { seen.asked.push(host); const found = names[host]; if (!found) throw new OutsideProblem("unknown"); return typeof found === "function" ? found() : found; },
    open: (ip, port) => { seen.opened.push(`${ip} ${port}`); return connect({ host: "127.0.0.1", port: ports[ip] ?? 1 }); }, ...more,
  };
  return seen;
}
const problem = (work: Promise<unknown>) => work.then(() => { throw new Error("It worked"); }, error => { expect(error).toBeInstanceOf(OutsideProblem); return error as OutsideProblem; });
const many = (on: boolean) => { if (on) process.env.HOSTED = "on"; else delete process.env.HOSTED; };
beforeEach(() => many(true));
afterEach(async () => { many(false); delete holder.__frondsightOutside; delete process.env.CALL_INSTEAD; await Promise.all(servers.splice(0).map(server => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }))); });
afterAll(() => { delete process.env.HOSTED; });

describe("an address out of a page that somebody else wrote", () => {
  it("goes through the guard on an install of one's own as well, wherever it leads", async () => {
    many(false);
    const port = await secure((request, response) => { if (request.url !== "/") response.writeHead(302, { location: request.url === "/in" ? "https://inside.example.com/" : "http://feed.example.com/" }); response.end("here"); });
    const seen = world({ "hooks.example.com": ["8.8.8.8"], "inside.example.com": ["10.0.0.7"] }, { "8.8.8.8": port }), ask = (address: string) => callOut(address, { guard: true, follow: 3 });
    expect((await ask("https://hooks.example.com/")).text()).toBe("here");
    for (const [address, why] of [["https://127.0.0.1/", "private"], ["https://inside.example.com/", "private"], ["https://hooks.example.com/in", "private"], ["https://hooks.example.com/plain", "address"], ["http://hooks.example.com/", "address"], ["https://hooks.example.com:8443/", "address"]]) expect((await problem(ask(address))).why, address).toBe(why);
    expect(new Set(seen.opened)).toEqual(new Set(["8.8.8.8 443"]));
  });
  it("can be read as far as somebody needs it", async () => {
    let over = 0;
    const serve: RequestListener = (request, response) => {
      response.on("close", () => over++);
      if (request.url === "/endless") { const more = () => { while (!response.destroyed && response.write("x".repeat(10_000))); if (!response.destroyed) response.once("drain", more); }; return more(); }
      if (request.url === "/packed") { response.setHeader("content-encoding", "gzip"); return void response.end(gzipSync("y".repeat(5_000_000))); }
      response.end("0123456789");
    };
    const own = await usual(serve), port = await secure(serve);
    for (const on of [false, true]) {
      many(on); if (on) world({ "hooks.example.com": ["8.8.8.8"] }, { "8.8.8.8": port }); else delete holder.__frondsightOutside; over = 0;
      const ask = async (path: string, most: number) => { const answer = await callOut(on ? `https://hooks.example.com${path}` : `http://127.0.0.1:${own}${path}`, { most, cut: true, timeout: 3_000 }); expect(answer.ok).toBe(true); return answer.text(); };
      expect(await ask("/", 4)).toBe("0123"); expect(await ask("/", 10)).toBe("0123456789"); expect(await ask("/", 11)).toBe("0123456789");
      expect(await ask("/endless", 25_000)).toBe("x".repeat(25_000)); expect(await ask("/packed", 25_000)).toBe("y".repeat(25_000));
      // Nothing goes on being sent to nobody.
      await expect.poll(() => over).toBe(5);
    }
  });
});

describe("an address that a customer typed", () => {
  it("is called over an encrypted line, at the very address that was checked", async () => {
    let turn = 0;
    const port = await secure(async (request, response) => { response.setHeader("x-who", "me"); response.end(JSON.stringify({ host: request.headers.host, path: request.url, how: request.method, kind: request.headers["x-kind"], got: await read(request) })); });
    // The name leads to this machine when it is asked for a second time.
    const seen = world({ "hooks.example.com": () => (turn++ ? ["127.0.0.1"] : ["8.8.8.8"]) }, { "8.8.8.8": port });
    const answer = await callOut("https://hooks.example.com/in?to=1", { method: "POST", body: "Grüße", headers: { "x-kind": "test" } });
    expect(answer).toMatchObject({ ok: true, status: 200, address: "https://hooks.example.com/in?to=1" });
    expect(answer.json()).toEqual({ host: "hooks.example.com", path: "/in?to=1", how: "POST", kind: "test", got: "Grüße" });
    expect(answer.headers.get("x-who")).toBe("me");
    expect(seen).toMatchObject({ asked: ["hooks.example.com"], opened: ["8.8.8.8 443"] });
  });
  it("cannot lead to this machine or its neighbours, in whatever way it is written", async () => {
    const seen = world({ "inside.example.com": ["10.0.0.7"], "half.example.com": ["8.8.8.8", "192.168.1.1"], "six.example.com": ["::ffff:127.0.0.1"], "cloud.example.com": ["169.254.169.254"] }, {});
    for (const host of ["inside.example.com", "half.example.com", "six.example.com", "cloud.example.com", "127.0.0.1", "2130706433", "0x7f.1", "[::1]", "[::ffff:10.0.0.1]", "[fd00::1]", "100.64.0.1"]) {
      expect((await problem(callOut(`https://${host}/`))).why, host).toBe("private");
    }
    expect(seen.opened).toEqual([]);
  });
  it("has to be one that can be called", async () => {
    world({}, {});
    for (const address of ["http://hooks.example.com/", "ftp://hooks.example.com", "hooks.example.com", "https://me:word@hooks.example.com/", "https://hooks.example.com:8443/", "", `https://hooks.example.com/${"x".repeat(2_000)}`]) expect((await problem(callOut(address))).why, address).toBe("address");
    expect((await problem(callOut("https://hooks.example.com:8443/"))).message).toContain(":8443");
    expect((await problem(callOut("https://nobody.example.com/"))).message).toBe("There is no host with this name. Check the address for typing mistakes.");
  });
  it("can be held to the hosts of one service, wherever its answers lead", async () => {
    const port = await secure((request, response) => { if (request.url === "/on") response.writeHead(302, { location: "https://nobody.example.com/" }); response.end("here"); });
    const seen = world({ "hooks.example.com": ["8.8.8.8"], "nobody.example.com": ["8.8.8.8"] }, { "8.8.8.8": port }), hosts = ["hooks.example.com", "*.shop.example.com"];
    expect((await callOut("https://hooks.example.com/", { hosts })).text()).toBe("here");
    for (const address of ["https://nobody.example.com/", "https://hooks.example.com.evil.example/", "https://xhooks.example.com/", "https://shop.example.com/", "https://.shop.example.com/", "https://evilshop.example.com/", "http://hooks.example.com/"]) expect((await problem(callOut(address, { hosts }))).why, address).toMatch(/^(other|address)$/);
    expect(readAddress("https://a.shop.example.com/x", hosts).href).toBe("https://a.shop.example.com/x");
    expect((await problem(callOut("https://hooks.example.com/on", { hosts, follow: 1 }))).why).toBe("other");
    expect(seen.asked).toEqual(["hooks.example.com", "hooks.example.com"]);
  });
  it("needs a certificate that is good for its name", async () => {
    let got = 0;
    const serve: RequestListener = (_, response) => { got++; response.end("no"); };
    const other = await secure(serve, certificate(["other.example.com"], { by: authority })), own = await secure(serve, certificate(["hooks.example.com"])), old = await secure(serve, certificate(["hooks.example.com"], { by: authority, days: -1 }));
    for (const port of [other, own, old]) { world({ "hooks.example.com": ["8.8.8.8"] }, { "8.8.8.8": port }); expect((await problem(callOut("https://hooks.example.com/"))).why).toBe("certificate"); }
    expect(got).toBe(0);
  });
  it("tries the next address of a host when one does not answer", async () => {
    const port = await secure((_, response) => response.end("here")), seen = world({ "hooks.example.com": ["2606:4700::1111", "1.1.1.1", "8.8.8.8"] }, { "8.8.8.8": port });
    expect((await callOut("https://hooks.example.com/")).text()).toBe("here");
    expect(seen.opened).toEqual(["1.1.1.1 443", "8.8.8.8 443"]);
    world({ "hooks.example.com": ["1.1.1.1"] }, {});
    expect((await problem(callOut("https://hooks.example.com/"))).why).toBe("silent");
  });
  it("may be on this machine or in its network when somebody runs the install for themselves", async () => {
    many(false);
    const port = await usual((_, response) => response.end("mine"));
    expect((await callOut(`http://127.0.0.1:${port}/`)).text()).toBe("mine");
  });
});

describe("what comes back", () => {
  // Both ways to call have to keep the same promises.
  for (const typed of [true, false]) describe(typed ? "from an address that was typed" : "from an address of our own", () => {
    const serve = async (listener: RequestListener) => { if (typed) world({ "feed.example.com": ["8.8.8.8"] }, { "8.8.8.8": await secure(listener) }); else { const port = await usual(listener); world({}, {}, { instead: url => (url.origin === "https://feed.example.com" ? `http://127.0.0.1:${port}` : undefined) }); } };
    const ask = (path = "/", call = {}) => callOut(`https://feed.example.com${path}`, { ours: !typed, ...call });
    it("is unpacked, and has a limit for its size after that", async () => {
      const text = "a".repeat(300_000);
      await serve((request, response) => { const packed = request.url === "/br" ? brotliCompressSync(text) : gzipSync(text); response.writeHead(200, { "content-encoding": request.url === "/br" ? "br" : "gzip" }).end(packed); });
      expect((await ask()).text()).toBe(text);
      expect((await ask("/br")).body.length).toBe(300_000);
      expect((await problem(ask("/", { most: 299_999 }))).why).toBe("large");
      expect((await ask("/", { most: 300_000 })).ok).toBe(true);
    });
    it("is stopped when it never ends, or takes too long", async () => {
      await serve((request, response) => { if (request.url === "/silent") return; const timer = setInterval(() => response.write("x".repeat(request.url === "/fast" ? 60_000 : 1)), 5); response.on("close", () => clearInterval(timer)); });
      expect((await problem(ask("/fast"))).why).toBe("large");
      for (const path of ["/slow", "/silent"]) { const from = Date.now(); expect((await problem(ask(path, { timeout: 400 }))).why).toBe("silent"); expect(Date.now() - from).toBeLessThan(5_000); }
      const stop = new AbortController(), work = ask("/silent", { signal: stop.signal });
      setTimeout(() => stop.abort(new Error("The page was closed.")), 50);
      await expect(work).rejects.toThrow("The page was closed.");
    });
    it("is told from an answer that breaks off or says something else", async () => {
      await serve((request, response) => { if (request.url === "/html") return void response.end("<html>"); response.writeHead(200, { "content-length": "100" }); response.write("half"); setTimeout(() => response.socket?.destroy(), 20); });
      expect((await problem(ask())).why).toBe("strange");
      const answer = await ask("/html");
      expect(() => answer.json()).toThrow(OutsideProblem);
    });
    it("leads on to another address only when that is wanted, and never takes a key along", async () => {
      const keys: (string | undefined)[] = [];
      await serve((request, response) => {
        keys.push(request.headers.authorization);
        if (request.url === "/round") return void response.writeHead(302, { location: "/round" }).end();
        if (request.url === "/old") return void response.writeHead(301, { location: "/new" }).end("moved");
        if (request.url === "/away") return void response.writeHead(302, { location: "https://elsewhere.example.com/new?token=secret" }).end();
        response.end("new");
      });
      const headers = { authorization: "Bearer abc" };
      expect((await problem(ask("/away", { headers }))).message).toBe("This address leads on to https://elsewhere.example.com/new. Give that one instead.");
      expect(await ask("/old", { headers, follow: 1 })).toMatchObject({ address: "https://feed.example.com/new", status: 200 });
      expect((await problem(ask("/round", { follow: 3 }))).why).toBe("elsewhere");
      expect((await problem(ask("/old", { follow: 3, method: "POST", body: "x" }))).why).toBe("elsewhere");
      keys.length = 0;
      const known = holder.__frondsightOutside!;
      // Somebody else, who happens to answer at the same place.
      if (typed) holder.__frondsightOutside = { ...known, find: async () => ["8.8.8.8"], ca: authority.cert };
      else { const { instead } = known; holder.__frondsightOutside = { ...known, instead: url => instead!(url) ?? instead!(new URL("https://feed.example.com")) }; }
      if (typed) expect((await problem(ask("/away", { headers, follow: 2 }))).why).toBe("certificate");
      else { expect((await ask("/away", { headers, follow: 2 })).text()).toBe("new"); expect(keys).toEqual(["Bearer abc", undefined]); }
    });
    it("is checked again at every address that it leads to", async () => {
      if (!typed) return;
      await serve((_, response) => { response.writeHead(302, { location: "https://10.0.0.1/admin" }).end(); });
      expect((await problem(ask("/", { follow: 3 }))).why).toBe("private");
      await serve((_, response) => { response.writeHead(302, { location: "http://feed.example.com/" }).end(); });
      expect((await problem(ask("/", { follow: 3 }))).why).toBe("address");
    });
  });
});

describe("asking again", () => {
  const busy = async (answers: [number, Record<string, string>?][]) => { let at = 0; const port = await usual((_, response) => { const [status, headers] = answers[Math.min(at++, answers.length - 1)]; response.writeHead(status, headers).end(String(at)); }); return world({}, {}, { instead: () => `http://127.0.0.1:${port}` }); };
  it("happens while the other side is busy, for as long as it says", async () => {
    const seen = await busy([[429, { "retry-after": "7" }], [503], [200]]);
    expect((await callOut("https://api.example.com/", { tries: 4 })).text()).toBe("3");
    expect(seen.waited[0]).toBe(7_000);
    expect(seen.waited[1]).toBeGreaterThanOrEqual(1_500);
    expect(seen.waited).toHaveLength(2);
  });
  it("ends after so many tries, and gives the last answer", async () => {
    const seen = await busy([[500]]);
    expect(await callOut("https://api.example.com/", { tries: 3 })).toMatchObject({ ok: false, status: 500 });
    expect(seen.waited).toHaveLength(2);
    expect(await callOut("https://api.example.com/")).toMatchObject({ status: 500 });
    expect(seen.waited).toHaveLength(2);
  });
  it("does not happen for what stays wrong, or when somebody wants to be left alone for long", async () => {
    let seen = await busy([[404], [200]]);
    expect((await callOut("https://api.example.com/", { tries: 3 })).status).toBe(404);
    seen = await busy([[429, { "retry-after": "3600" }], [200]]);
    expect((await callOut("https://api.example.com/", { tries: 3 })).status).toBe(429);
    expect(seen.waited).toEqual([]);
  });
  it("happens when nobody answered, but not for an address that is wrong", async () => {
    const gone = createPlain(), port = await new Promise<number>(done => gone.listen(0, "127.0.0.1", () => { done((gone.address() as AddressInfo).port); gone.close(); }));
    const nobody = world({}, {}, { instead: () => `http://127.0.0.1:${port}` });
    expect((await problem(callOut("https://api.example.com/", { tries: 3 }))).why).toBe("silent");
    expect(nobody.waited).toHaveLength(2);
    const seen = world({}, {});
    expect((await problem(callOut("https://nobody.example.com/", { tries: 3 }))).why).toBe("unknown");
    expect(seen.waited).toEqual([]);
  });
  it("reads a time as well as a number of seconds", () => {
    const now = Date.parse("2026-12-23T10:00:00Z"), said = (text: string) => askedToWait(new Headers({ "retry-after": text }), now);
    expect([said("3"), said("0.5"), said("Wed, 23 Dec 2026 10:01:00 GMT"), said("Wed, 23 Dec 2026 09:00:00 GMT"), said("soon"), askedToWait(new Headers())]).toEqual([3_000, 500, 60_000, 0, undefined, undefined]);
  });
});

it("can be sent to made-up services by a setting, and only for the very same host", async () => {
  const port = await usual((request, response) => response.end(request.url));
  process.env.CALL_INSTEAD = `https://api.example.com=http://127.0.0.1:${port}, https://b.example.com=http://127.0.0.1:1`;
  expect(await callOut("https://api.example.com/v1/x?y=1")).toMatchObject({ status: 200, address: "https://api.example.com/v1/x?y=1" });
  expect((await callOut("https://api.example.com/v1/x?y=1", { ours: true })).text()).toBe("/v1/x?y=1");
  expect(readAddress(" https://example.com/a ").href).toBe("https://example.com/a");
});

describe("a signature", () => {
  const body = '{"hello":"world"}', now = 1_797_984_000_000, id = "3f0c1b52-6a0e-4d3c-9b0a-8f7d2c1e5a64";
  it("is good only with the right key and the very same text", () => {
    const made = sign("secret", body);
    expect(made).toBe("2677ad3e7c090b2fa2c0fb13020d66d5420879b8316eb356a2d60fb9073bc778");
    expect(signedBy(["other", "secret"], body, ["nonsense", made])).toBe(true);
    expect(signedBy(["secret"], `${body} `, [made])).toBe(false);
    expect(signedBy(["other"], body, [made])).toBe(false);
    expect(signedBy(["secret"], body, [])).toBe(false);
    expect(signedBy(["secret"], body, [sign("secret", body, "base64")], "base64")).toBe(true);
  });
  it("cannot be made with a key that is missing", () => {
    for (const key of ["", null, undefined, Buffer.alloc(0), standardKey("whsec_")]) expect(signedBy([key], body, [sign("", body), "", null])).toBe(false);
  });
  it("of Standard Webhooks counts for five minutes and gives the id of the message", () => {
    const secret = `whsec_${Buffer.from("a key of twenty-four bytes").toString("base64")}`, key = standardKey(secret), sent = standardHeaders(id, body, key, new Date(now)), check = (headers: Record<string, string>, keys = [key], at = now) => standardId(new Headers(headers), body, keys, at);
    expect(sent["webhook-timestamp"]).toBe("1797984000");
    expect(check(sent)).toBe(id);
    expect(check(sent, [Buffer.from(secret), key])).toBe(id);
    expect(check({ ...sent, "webhook-signature": `v1,AAAA v1a,BBBB ${sent["webhook-signature"]}` })).toBe(id);
    expect([check(sent, [key], now + 300_000), check(sent, [key], now + 301_000), check(sent, [key], now - 301_000)]).toEqual([id, null, null]);
    expect(check({ ...sent, "webhook-id": "another" })).toBeNull();
    expect(check({ ...sent, "webhook-timestamp": "1797984001" })).toBeNull();
    expect(check(sent, [Buffer.from(secret)])).toBeNull();
    expect(standardId(new Headers(), body, [key], now)).toBeNull();
  });
  it("comes with a time that makes sense", () => {
    expect([isFresh("1797984000", now), isFresh("1797984000.5", now), isFresh("", now), isFresh(null, now), isFresh("-1", now), isFresh("NaN", now)]).toEqual([true, false, false, false, false, false]);
  });
});
