import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { nameServer, reverseOf, type Answer, type Question } from "./bots/name-server.ts";
import { createKey } from "../lib/auth/keys.ts";
import { holdBody, readRecords, when, type Sent } from "../lib/bots/bodies.ts";
import { botMonth, countVisits, goingOn, hurry, isFull, PAGES, written, type Visit } from "../lib/bots/count.ts";
import { botById } from "../lib/bots/known.ts";
import { companyId, idsOf, nameOf } from "../lib/bots/groups.ts";
import { botSettings, leavesOut, saveBotSettings } from "../lib/bots/settings.ts";
import { heardOf, takeVisits, type Taken } from "../lib/bots/take.ts";
import type { Outside } from "../lib/core/outside.ts";
import { siteById } from "../lib/core/sites.ts";

const later: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (run: () => unknown) => { later.push(run); } }));
const { POST } = await import("../app/api/v1/crawls/route.ts");

const file = (name: string) => readFileSync(new URL(`bots/${name}`, import.meta.url), "utf8"), json = (name: string) => JSON.parse(file(name));
const expected = json("expected.json") as { files: Record<string, { bot: string; proof: string; path: string; status: number; time: string }[]>; hostile: { good: Record<string, unknown>; lines: unknown[] }; broken: { body: string; kept: (typeof expected.files)[string] }; times: [string | number, string][] };
const NOON = Date.parse("2026-12-23T12:00:00Z"), GOOD = expected.hostile.good, PERSON = json("people.json")[0] as string, REAL = "132.196.86.7";
const holder = globalThis as unknown as Record<string, unknown> & { __frondsightOutside?: Outside; __frondsightNameServers?: string[] };
const undo: (() => unknown)[] = [];
let site: Awaited<ReturnType<typeof makeSite>>, key: string;
/** The visit of a real GPTBot, with whatever is said otherwise. */
const line = (more: Record<string, unknown> = {}) => ({ ...GOOD, time: new Date().toISOString(), ...more }), lines = (all: unknown[]) => all.map(one => JSON.stringify(one)).join("\n");
const send = (body: BodyInit | null, { with: secret = key, headers = {}, query = "" }: { with?: string; headers?: Record<string, string>; query?: string } = {}) => POST(new Request(`http://localhost/api/v1/crawls${query}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, ...headers }, body }));
/** What Next does once the answer is out, without the five seconds until the next write. */
const settle = async () => { const waiting = later.splice(0).map(run => run()); await written(true); await Promise.all(waiting); };
const took = async (answer: Response | Promise<Response>) => { const got = await answer; expect(got.status).toBe(200); return (await got.json()) as Taken & { hint?: string }; };
const rows = (where = "true") => sql<{ site_id: string; hour: Date; bot: string; proof: string; path: string; status: number; hits: number }>(`select site_id, hour, bot, proof, path, status, hits from frondsight.crawls where span = 'hour' and ${where} order by site_id, hour, bot, proof, path, status`);
const short = async (where?: string) => (await rows(where)).map(({ bot, proof, path, status, hits }) => `${bot} ${proof} ${path || "-"} ${status} ${hits}`);
/** The expected visits, added up by the hour. */
const summed = (visits: (typeof expected.files)[string]) => {
  const sums = new Map<string, number>();
  for (const { bot, proof, path, status, time } of visits) { const row = `${time.slice(0, 13)} ${bot} ${proof} ${path} ${status}`; sums.set(row, (sums.get(row) ?? 0) + 1); }
  return [...sums].map(([row, hits]) => `${row} ${hits}`).sort();
};
const stored = async () => (await rows()).map(row => `${row.hour.toISOString().slice(0, 13)} ${row.bot} ${row.proof} ${row.path} ${row.status} ${row.hits}`).sort();
async function names(answer: (question: Question) => Answer | Promise<Answer>) { const server = await nameServer(answer); undo.push(server.stop); holder.__frondsightNameServers = [server.address]; return server; }
/** The name server that the examples need, and the keys of whoever signs in them. */
async function world() {
  const known = (json("dns.json") as { ip: string; reverse: string[]; forward: Record<string, string[]>; why?: string }[]).filter(row => !/^Made up/.test(row.why ?? ""));
  await names(({ name, type }) => (type === "PTR" ? known.find(row => reverseOf(row.ip) === name)?.reverse ?? 3 : type === "A" ? known.flatMap(row => row.forward[name] ?? []) : 3));
  const { directory } = json("web-bot-auth.json"), server: Server = createServer((_, response) => { response.end(JSON.stringify(directory)); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done)); undo.push(() => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }));
  holder.__frondsightOutside = { instead: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  process.env.BOT_LISTS = "on";
}
const atNoon = () => { vi.useFakeTimers({ toFake: ["Date"], now: NOON }); };

beforeEach(async () => {
  await reset(); await sql("delete from frondsight.chores where site_id is null");
  for (const name of ["__frondsightBotNames", "__frondsightBotLists", "__frondsightCrawls", "__frondsightCrawlLimit", "__frondsightLines", "__frondsightBotsHeard"]) delete holder[name];
  // No test may ask a name server that is not its own.
  holder.__frondsightNameServers = ["127.0.0.1:9"]; later.length = 0;
  site = await makeSite("s1", { hostnames: ["example.com"] }); key = await createKey("s1", "Bots", "write");
});
afterEach(async () => { await settle(); vi.restoreAllMocks(); vi.useRealTimers(); delete process.env.BOT_LISTS; delete holder.__frondsightOutside; delete holder.__frondsightNameServers; for (const end of undo.splice(0)) await end(); });
afterAll(stop);

describe("what senders send", () => {
  const packed = ["cloudflare-logpush.ndjson", "cloudflare-test.json"];
  for (const [name, must] of Object.entries(expected.files)) it(`is understood: ${name}`, async () => {
    await world(); atNoon();
    const body = packed.includes(name) ? gzipSync(file(name)) : file(name), found = await took(send(body, { query: "?site=https://example.com", headers: packed.includes(name) ? { "content-encoding": "gzip" } : {} }));
    await settle();
    expect(await stored()).toEqual(summed(must));
    expect(found.visits).toBeGreaterThanOrEqual(must.length);
  });
  it("may be packed or not, whatever the header says about it", async () => {
    const body = lines([line(), line({ path: "/b" })]), large = lines(Array.from({ length: 1_000 }, (_, i) => line({ url: `https://example.com/${i % 5}` })));
    expect(Buffer.byteLength(large)).toBeGreaterThan(100_000);
    for (const [bytes, encoding] of [[body, ""], [gzipSync(body), "gzip"], [gzipSync(body), ""], [body, "gzip"], [gzipSync(large), "gzip"], [gzipSync(large), ""], [large, "gzip"], [large, ""], [large, "identity"]] as const) {
      expect((await took(send(bytes, encoding ? { headers: { "content-encoding": encoding } } : {}))).visits).toBe(bytes.length === body.length || gunzip(bytes) === body ? 2 : 1_000);
    }
    expect((await send(body, { headers: { "content-encoding": "br" } })).status).toBe(415);
    await settle();
    expect((await rows()).reduce((sum, row) => sum + row.hits, 0)).toBe(4 * 2 + 5 * 1_000);
  });
  const gunzip = (bytes: string | Uint8Array) => (typeof bytes === "string" ? bytes : gunzipSync(bytes).toString());
  it("may be one object, a list or lines, with empty ones and strange ends between them", async () => {
    for (const [body, visits] of [[JSON.stringify(line()), 1], [JSON.stringify(line(), null, 2), 1], [JSON.stringify([line(), line()]), 2], [JSON.stringify([line(), line()], null, 2), 2], [`\n\n${lines([line(), line()])}\n\n`, 2], [lines([line(), line()]).replaceAll("\n", "\r\n"), 2], ["", 0], ["\n", 0], ["[]", 0], ["{}", 0], ["null", 0], ["5", 0], ['{"content":"test"}', 0]] as const) expect((await took(send(body))).visits, body.slice(0, 40)).toBe(visits);
    expect((await took(send(null))).visits).toBe(0);
  });
  it("loses only the line that is broken", async () => {
    atNoon();
    expect(await took(send(expected.broken.body))).toEqual({ visits: 2, left: { not_a_bot: 2, time: 1 } });
    await settle();
    expect(await stored()).toEqual(summed(expected.broken.kept));
    // Half a list is none, because nobody knows where it broke off.
    expect((await send(JSON.stringify([line(), line()]).slice(0, -5))).status).toBe(400);
  });
  it("cannot make us busy with odd lines", async () => {
    atNoon();
    for (const odd of expected.hostile.lines) { const from = performance.now(), { visits } = await took(send(`${JSON.stringify(odd)}\n${JSON.stringify(GOOD)}`)); expect(visits).toBeGreaterThan(0); expect(performance.now() - from).toBeLessThan(1_000); }
    await settle();
    expect(await short("path = '/good'")).toEqual([`gptbot list /good 200 ${expected.hostile.lines.length}`]);
  });
  it("tells the time in any of the usual ways", () => {
    for (const [time, must] of expected.times) expect(new Date(when(time)).toISOString()).toBe(must);
    for (const time of [undefined, null, "", "soon", {}, [], "x".repeat(1_000), Number.NaN, true]) expect(Number.isNaN(when(time))).toBe(true);
  });
});

describe("a visit", () => {
  it("counts for its bot, by the hour, and not when it is a person's", async () => {
    const now = Date.now(), hour = new Date(Math.floor(now / 3_600_000) * 3_600_000);
    expect(await took(send(lines([line(), line(), line({ status: 404 }), line({ ua: PERSON }), line({ url: "https://example.com/other?token=secret#x" }), line({ time: now - 3_600_000 })])))).toEqual({ visits: 5, left: { not_a_bot: 1 } });
    await settle();
    expect((await rows()).map(row => [row.hour.getTime() - hour.getTime(), row.path, row.status, row.hits])).toEqual([[-3_600_000, "/good", 200, 1], [0, "/good", 200, 2], [0, "/good", 404, 1], [0, "/other", 200, 1]]);
  });
  it("is dropped with a reason when it says nothing about what a bot read", async () => {
    const all: [Record<string, unknown>, string][] = [[{ method: "POST" }, "method"], [{ method: "OPTIONS" }, "method"], [{ url: "https://other.example/a" }, "other_host"], [{ url: "https://example.com.evil.example/" }, "other_host"], [{ url: "https://example.com/a.CSS" }, "file"], [{ url: "https://example.com/_next/data/x.json" }, "file"], [{ url: "https://example.com/wp-login.php" }, "file"],
      [{ time: Date.now() - 8 * 86_400_000 }, "time"], [{ time: Date.now() + 8 * 86_400_000 }, "time"], [{ time: "soon" }, "time"], [{ url: "nothing" }, "unreadable"], [{ url: "ftp://example.com/" }, "unreadable"], [{ url: 5 }, "unreadable"], [{ ua: PERSON }, "not_a_bot"], [{ ua: "" }, "not_a_bot"]];
    for (const [more, why] of all) expect(await took(send(JSON.stringify(line(more)))), JSON.stringify(more)).toMatchObject({ visits: 0, left: { [why]: 1 } });
    // What tells a bot about the site is worth knowing, and so are pages below a name of the site.
    for (const more of [{ url: "https://example.com/robots.txt" }, { url: "https://example.com/llms.txt" }, { url: "https://example.com/sitemap.xml" }, { url: "https://example.com/a.md" }, { url: "https://example.com/a.pdf" }, { url: "http://www.example.com/x", method: "HEAD" }, { method: undefined }]) expect((await took(send(JSON.stringify(line(more))))).visits, JSON.stringify(more)).toBe(1);
  });
  it("that only names itself a bot stands as not confirmed, and a real browser that does so as well", async () => {
    await names(() => 3);
    await took(send(lines([line({ ip: "203.0.113.9" }), line({ ua: `${PERSON} GPTBot`, ip: "198.51.100.7" }), line({ ip: undefined }), line({ ip: "nonsense" }), line({ ua: "Slackbot 1.0 (+https://api.slack.com/robots)", ip: "198.51.100.7" })])));
    await settle();
    expect(await short()).toEqual(["gptbot failed /good 200 4", "slackbot none /good 200 1"]);
  });
  it("leaves nothing behind that names a person", async () => {
    const said: unknown[][] = [], log = [vi.spyOn(console, "error"), vi.spyOn(console, "log"), vi.spyOn(console, "warn")]; for (const one of log) one.mockImplementation((...words) => { said.push(words); });
    await names(() => null);
    await took(send(lines([line({ url: "https://example.com/u/anna@example.org/x?email=anna@example.org", ua: "Googlebot/2.1", ip: "198.51.100.77", referer: "https://example.org/secret" }), line({ ua: PERSON, ip: "198.51.100.78" }), '{"broken":"198.51.100.79'])));
    expect((await send('[{"ua":"GPTBot","ip":"198.51.100.79"')).status).toBe(400);
    await settle();
    const everything = JSON.stringify([await sql("select * from frondsight.crawls"), await sql("select * from frondsight.crawl_ids"), await sql("select * from frondsight.usage"), await sql("select * from frondsight.chores")]);
    expect(everything).toContain("googlebot");
    for (const word of ["anna", "198.51.100", "Mozilla", "secret", "example.org"]) { expect(everything).not.toContain(word); expect(JSON.stringify(said)).not.toContain(word); }
    expect(said).toEqual([]);
  });
  it("counts once for one id, however often and from wherever it comes", async () => {
    const vercel = (id: string, more = {}) => ({ id: Math.random(), requestId: id, proxy: { timestamp: Date.now(), method: "GET", host: "example.com", path: "/a?x=1", scheme: "https", userAgent: [GOOD.ua], clientIp: REAL, statusCode: 200, ...more } });
    expect(await took(send(lines([vercel("r1"), vercel("r1"), vercel("r2")])))).toEqual({ visits: 2, left: { twice: 1 } });
    expect((await took(send(lines([vercel("r2"), vercel("r3"), vercel("r4", { statusCode: -1 })])))).left).toEqual({ twice: 1 });
    await Promise.all([1, 2, 3].map(async () => took(send(JSON.stringify([vercel("r1"), vercel("r5")]))))); await settle();
    // Later, when nothing of it is in memory any more.
    await took(send(JSON.stringify(vercel("r1")))); await settle();
    expect(await short()).toEqual(["gptbot list /a 200 4"]);
    expect(await sql("select id from frondsight.crawl_ids order by id")).toEqual([{ id: "r1" }, { id: "r2" }, { id: "r3" }, { id: "r5" }]);
    // The same id on another site is another request.
    await makeSite("s2", { hostnames: ["example.com"] }); await took(send(JSON.stringify(vercel("r1")), { with: await createKey("s2", "Bots", "write") })); await settle();
    expect(await rows("site_id = 's2'")).toHaveLength(1);
    // Without an id, the same line twice is two visits: a server writes a line for each.
    await took(send(lines([line(), line()].map(one => ({ ...one, time: "2026-12-23T10:00:00Z" })).map(one => ({ ...one, time: new Date().toISOString() }))))); await settle();
    expect(await short("site_id = 's1' and path = '/good'")).toEqual(["gptbot list /good 200 2"]);
  });
  it("belongs to the hour of the place where the site is", async () => {
    for (const [timezone, minutes] of [["Asia/Kolkata", 30], ["Asia/Kathmandu", 15], ["America/New_York", 0]] as const) {
      const id = timezone.replace(/\W/g, ""), other = await makeSite(id, { timezone, hostnames: ["example.com"] });
      await takeVisits(other, Buffer.from(lines([line({ time: "2026-12-23T10:20:00Z" }), line({ time: "2026-12-23T10:40:00Z" })])), { most: 10_000, now: NOON }); await written(true);
      const local = await sql<{ at: string; hits: number }>("select to_char(c.hour at time zone s.timezone, 'MI:SS') as at, hits from frondsight.crawls c join frondsight.sites s on s.id = c.site_id where site_id = $1", [id]);
      expect(local.every(row => row.at === "00:00"), timezone).toBe(true);
      expect((await rows(`site_id = '${id}'`)).map(row => row.hour.getUTCMinutes()), timezone).toEqual(minutes === 30 ? [30, 30] : [minutes]);
    }
  });
});

describe("who may send", () => {
  it("needs a key that writes, and counts for the site of the key", async () => {
    const reading = await createKey("s1", "Reader", "read"), body = JSON.stringify(line());
    expect((await send(body, { with: "" })).status).toBe(401); expect((await send(body, { with: reading })).status).toBeGreaterThanOrEqual(401); expect((await send(body, { with: `${key}x` })).status).toBe(401);
    await makeSite("s2", { hostnames: ["other.example"] });
    expect(await took(send(body, { with: await createKey("s2", "Bots", "write") }))).toEqual({ visits: 0, left: { other_host: 1 } });
    await settle(); expect(await rows()).toEqual([]);
  });
  it("is asked before the first byte of a body is read", async () => {
    let read = 0;
    const body = () => new ReadableStream({ pull(controller) { if (++read > 100) controller.close(); else controller.enqueue(new TextEncoder().encode("x".repeat(1_000))); } }, { highWaterMark: 0 }), ask = (secret: string) => POST(new Request("http://localhost/api/v1/crawls", { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: body(), duplex: "half" } as RequestInit));
    expect((await ask("nobody")).status).toBe(401); expect(read).toBe(0);
    undo.push(hostedOn());
    const [workspace] = await sql("select workspace_id from frondsight.sites where id = 's1'"); await sql("update frondsight.workspaces set suspended_at = now(), suspended_for = 'Test' where id = $1", [workspace.workspace_id]); (holder.__frondsightStandings as Map<string, unknown>).clear();
    expect((await ask(key)).status).toBe(402); expect(read).toBe(0);
  });
  it("may send 1,200 bodies a minute, after a start of 2,400", async () => {
    let last = 200, sent = 0; const began = Date.now();
    while (last === 200 && sent < 10_000) { last = (await send("")).status; sent++; }
    // While we send, more may be sent: 20 a second. A slow machine gets further before it is told to stop.
    expect(last).toBe(429); expect(sent).toBeGreaterThan(2_400); expect(sent).toBeLessThanOrEqual(2_401 + Math.ceil((Date.now() - began) / 50));
  }, 120_000);
  it("names the site for logs that do not, and only its own", async () => {
    const log = `${REAL} - - [${new Date().toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) (.*) GMT$/, "$1/$2/$3:$4 +0000")}] "GET /a?b=1 HTTP/1.1" 200 5 "https://example.org/x" "${GOOD.ua}"`;
    expect(await took(send(log))).toEqual({ visits: 0, left: { unreadable: 1 }, hint: expect.stringContaining("?site=https://example.com") });
    for (const query of ["?site=example.com", "?site=https://other.example", "?site=ftp://example.com", "?site=x"]) expect((await send(log, { query })).status, query).toBe(400);
    for (const query of ["?site=https://example.com", "?site=https%3A%2F%2Fwww.example.com%2F"]) expect((await took(send(log, { query }))).visits).toBe(1);
    await settle(); expect(await short()).toEqual(["gptbot list /a 200 2"]);
  });
});

describe("how much may come", () => {
  const large = (megabytes: number, one = line({ ua: PERSON })) => { const text = `${JSON.stringify(one)}\n`; return text.repeat(Math.ceil((megabytes * 1_000_000) / text.length)); };
  it("is 10 MB of lines, also when they were packed", async () => {
    const most = large(9.9), over = large(10.1);
    expect((await took(send(most))).left.not_a_bot).toBeGreaterThan(10_000);
    expect((await took(send(gzipSync(most), { headers: { "content-encoding": "gzip" } }))).left.not_a_bot).toBeGreaterThan(10_000);
    expect((await send(over)).status).toBe(413);
    const small = gzipSync(over); expect(small.length).toBeLessThan(100_000);
    expect((await send(small)).status).toBe(413);
    // Nothing of a body that is refused counts, or its sender could not send it again.
    expect((await send(gzipSync(`${JSON.stringify(line())}\n${over}`))).status).toBe(413);
    expect((await send(gzipSync(`${JSON.stringify(line())}\n${"x".repeat(10_100_000)}`))).status).toBe(413);
    await settle(); expect(await rows()).toEqual([]);
  });
  it("is 1 MB of a list", async () => {
    const list = (count: number) => JSON.stringify(Array.from({ length: count }, () => line())), one = JSON.stringify(line()).length + 1;
    expect((await took(send(list(Math.floor(1_050_000 / one))))).visits).toBeGreaterThan(3_000);
    expect((await send(list(Math.ceil(1_200_000 / one)))).status).toBe(413); expect((await send(gzipSync(list(Math.ceil(1_200_000 / one))))).status).toBe(413);
  });
  it("is nothing of what broke off on its way", async () => {
    const packed = gzipSync(lines(Array.from({ length: 5_000 }, (_, i) => line({ url: `https://example.com/${i}` }))));
    for (const bytes of [packed.subarray(0, packed.length - 20), packed.subarray(0, packed.length / 2), Buffer.concat([packed.subarray(0, 200), Buffer.alloc(200, 7), packed.subarray(400)]), Buffer.from([0x1f, 0x8b, 1, 2, 3])]) expect((await send(bytes)).status).toBe(400);
    await settle(); expect(await rows()).toEqual([]);
  });
  it("is 64 kB of one line, and the next one counts again", async () => {
    const far = "x".repeat(200_000);
    expect(await took(send(`${JSON.stringify(line({ far }))}\n${JSON.stringify(line())}`))).toMatchObject({ visits: 1, left: { unreadable: 1 } });
    // Also beyond the first megabyte, where lines are read one by one.
    expect(await took(send(`${large(1.5)}${JSON.stringify(line({ far }))}\n${JSON.stringify(line())}`))).toMatchObject({ visits: 1, left: { unreadable: 1 } });
    expect(await took(send(`${large(1.5)}${JSON.stringify(line())}\n${JSON.stringify(line({ far }))}`))).toMatchObject({ visits: 1, left: { unreadable: 1 } });
  });
  it("gives the others a turn while it is read", async () => {
    let turns = 0, on = true;
    const count = () => { turns++; if (on) setImmediate(count); };
    setImmediate(count); await took(send(large(5))); on = false;
    expect(turns).toBeGreaterThan(50);
  });
  it("is held packed while it waits", async () => {
    const text = large(8), slices = (async function* () { for (let i = 0; i < text.length; i += 65_536) yield Buffer.from(text.slice(i, i + 65_536)); })(), held = (await holdBody(slices))!;
    expect(held.large).toBe(true); expect(held.bytes.length).toBeLessThan(400_000); expect(gunzipSync(held.bytes).toString()).toBe(text);
    let read = 0;
    expect(await holdBody((async function* () { for (;;) { read++; yield new Uint8Array(1_000_000); } })())).toBeNull(); expect(read).toBe(11);
  });
  it("goes through a line of its own where many share a server", async () => {
    undo.push(hostedOn());
    const workspace = await workspaceIn("active"), other = await makeSite("h1", { workspace_id: workspace, hostnames: ["example.com"] }), secret = await createKey(other.id, "Bots", "write");
    const answers = await Promise.all(Array.from({ length: 30 }, () => send(gzipSync(large(3)), { with: secret })));
    // One of a workspace at a time and twenty that wait. The others are asked to come back.
    const codes = answers.map(answer => answer.status);
    expect(codes.filter(code => code === 200).length).toBeGreaterThanOrEqual(1); expect(new Set(codes)).toEqual(new Set([200, 503]));
    expect(answers.find(answer => answer.status === 503)!.headers.get("retry-after")).toBe("5");
  });
  it("is not counted for a sender who gave up while it waited, because the same comes once more", async () => {
    const sender = new AbortController(), request = new Request("http://localhost/api/v1/crawls", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(line()), signal: sender.signal });
    sender.abort(); expect((await POST(request)).status).toBe(503);
    await settle(); expect(await rows()).toEqual([]);
  });
});

describe("the names of addresses", () => {
  // One that has no list, so its name is the only way.
  const YANDEX = "Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)", OWN = "5.255.253.1";
  it("are asked for after the answer, once for each address", async () => {
    let open = () => {};
    const wait = new Promise<void>(done => { open = done; }), server = await names(async ({ type }) => { await wait; return type === "PTR" ? ["a.spider.yandex.com"] : [OWN]; });
    const { visits } = await took(send(lines([...Array.from({ length: 50 }, (_, i) => line({ ua: YANDEX, ip: OWN, url: `https://example.com/${i % 3}` })), line()])));
    expect(visits).toBe(51); expect(goingOn()).toBe(1);
    open(); await settle();
    expect(await short("bot = 'yandex-search'")).toEqual(["yandex-search name /0 200 17", "yandex-search name /1 200 17", "yandex-search name /2 200 16"]); expect(server.asked).toHaveLength(2); expect(goingOn()).toBe(0);
  });
  it("are asked for 200 addresses of one body, and the rest counts as not confirmed", async () => {
    const server = await names(({ type }) => (type === "PTR" ? ["x.example.com"] : 3));
    await took(send(lines(Array.from({ length: 300 }, (_, i) => line({ ua: YANDEX, ip: `203.0.${i >> 8}.${i & 255}` }))))); await settle();
    expect(server.asked).toHaveLength(200); expect(await short()).toEqual(["yandex-search failed /good 200 300"]);
  });
  it("do not hold up a server that is told to stop", async () => {
    await names(() => null);
    await took(send(lines([line({ ua: YANDEX, ip: OWN }), line()])));
    const from = Date.now(), done = Promise.all(later.splice(0).map(run => run())); expect(goingOn()).toBe(1); hurry(); await done;
    expect(Date.now() - from).toBeLessThan(1_000);
    expect(await short()).toEqual(["gptbot list /good 200 1", "yandex-search failed /good 200 1"]);
    // What comes after that is written at once, too.
    await took(send(lines([line({ ua: YANDEX, ip: "5.255.253.2" }), line()]))); const again = Date.now(); await Promise.all(later.splice(0).map(run => run())); expect(Date.now() - again).toBeLessThan(1_000);
    expect(await short()).toEqual(["gptbot list /good 200 2", "yandex-search failed /good 200 2"]);
  });
  it("show when a server tells the address of its own proxy", async () => {
    await names(() => 3);
    await took(send(lines([line(), line({ ip: "10.0.0.7" })]))); expect(heardOf("s1")).toEqual({ at: expect.any(Number), visits: 2, left: {}, hosts: [] });
    await took(send(lines(Array.from({ length: 5 }, () => line({ ip: "10.0.0.7" }))))); expect(heardOf("s1")).toMatchObject({ visits: 7, proxy: "private" });
    await makeSite("s2", { hostnames: ["example.com"] }); await took(send(lines(Array.from({ length: 5 }, () => line({ ip: "104.16.0.5" }))), { with: await createKey("s2", "Bots", "write") })); expect(heardOf("s2")!.proxy).toBe("cloudflare");
  });
  it("and what else came is told to whoever sets a server up, from memory", async () => {
    expect(heardOf("s1")).toBeUndefined();
    await took(send(lines([line({ url: "https://shop.example/a" }), line({ url: "https://shop.example/b" }), line({ url: "https://b.example/" }), line({ url: "https://c.example/" }), line({ url: "https://d.example/" }), line({ ua: PERSON })]))); await took(send(lines([line({ ua: PERSON })])));
    expect(heardOf("s1")).toEqual({ at: expect.any(Number), visits: 0, left: { other_host: 5, not_a_bot: 2 }, hosts: ["shop.example", "b.example", "c.example"] });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 25 * 3_600_000 });
    await took(send(lines([line()]))); expect(heardOf("s1")).toMatchObject({ visits: 1, left: {}, hosts: [] });
  });
});

describe("what a site does not want to count", () => {
  it("is a bot, a company, a purpose or a kind, and all that is not proven", async () => {
    const claude = botById("claudebot")!, seo = json("own-batch.json") && botById("ahrefsbot");
    expect(botSettings(site)).toEqual({ off: [], proven: false, hidden: false, unseen: [] });
    expect(await saveBotSettings("s1", { off: ["gptbot", "gptbot", "nobody", "company:anthropic", "company:nobody", "class:x", "kind:seo", 5 as unknown as string] })).toEqual({ off: ["company:anthropic", "gptbot", "kind:seo"], proven: false, hidden: false, unseen: [] });
    expect(await saveBotSettings("s1", { hidden: true })).toEqual({ off: ["company:anthropic", "gptbot", "kind:seo"], proven: false, hidden: true, unseen: [] });
    const off = leavesOut(botSettings((await siteById("s1"))!));
    expect([botById("gptbot")!, claude, seo!, botById("chatgpt-user")!].map(off)).toEqual([true, true, true, false]);
    expect(companyId("Common Crawl")).toBe("common-crawl"); expect([...idsOf(["company:openai", "gptbot", "company:nobody"])]).toContain("chatgpt-user"); expect(["gptbot", "company:common-crawl", "class:training", "kind:seo", "x"].map(nameOf)).toEqual(["GPTBot", "Common Crawl", "Training", "SEO tools", "x"]);
    expect((await took(send(lines([line(), line({ ua: claude.agent }), line({ ua: botById("chatgpt-user")!.agent, ip: "203.0.113.9" })])))).left).toEqual({ left_out: 2 });
    await saveBotSettings("s1", { off: ["class:training"], proven: true });
    await names(({ name, type }) => (type === "PTR" ? (name === reverseOf("5.255.253.1") ? ["a.spider.yandex.com"] : 3) : ["5.255.253.1"]));
    expect(await took(send(lines([line(), line({ ua: botById("chatgpt-user")!.agent, ip: "203.0.113.9" }), line({ ua: "YandexBot/3.0", ip: "5.255.253.1" }), line({ ua: "YandexBot/3.0", ip: "5.255.253.2" })])))).toEqual({ visits: 2, left: { left_out: 1, unproven: 1 } });
    await settle(); expect(await short()).toEqual(["chatgpt-user failed /good 200 1", "yandex-search name /good 200 1"]);
    await expect(saveBotSettings("nobody", {})).rejects.toThrow("no longer exists");
  });
});

describe("the room of a month", () => {
  const used = async (workspace: string) => (await sql<{ bots: number }>("select coalesce(sum(bots), 0)::bigint as bots from frondsight.usage where workspace_id = $1", [workspace]))[0].bots;
  it("is as large as the plan, beside its events", async () => {
    undo.push(hostedOn());
    const workspace = await workspaceIn("active", {}, { events: 100_000 }), other = await makeSite("h1", { workspace_id: workspace, hostnames: ["example.com"] }), secret = await createKey(other.id, "Bots", "write");
    await insert("usage", { workspace_id: workspace, day: new Date().toISOString().slice(0, 10), bots: 99_997, events: 5 });
    await insert("usage", { workspace_id: workspace, day: "2026-01-01", bots: 100_000 });
    expect(await botMonth(workspace)).toEqual({ month: new Date().toISOString().slice(0, 7), room: 100_000, used: 99_997, over: 0 });
    // Three still fit. The answer is the same as always, or the sender would try for ever.
    expect(await took(send(lines(Array.from({ length: 5 }, () => line())), { with: secret }))).toEqual({ visits: 5, left: {} });
    expect(await took(send(lines([line({ url: "https://example.com/late" })]), { with: secret }))).toEqual({ visits: 1, left: {} }); await settle();
    expect(await short()).toEqual(["gptbot list /good 200 3"]);
    expect(await botMonth(workspace)).toMatchObject({ used: 100_003, over: 3 });
    expect(await sql("select events, bots from frondsight.usage where workspace_id = $1 order by day desc", [workspace])).toEqual([{ events: 5, bots: 100_003 }, { events: 0, bots: 100_000 }]);
    // A larger plan is seen within seconds.
    await sql("update frondsight.billing set events = 500000 where workspace_id = $1", [workspace]); (holder.__frondsightStandings as Map<string, unknown>).clear(); delete holder.__frondsightCrawls;
    await took(send(lines([line({ url: "https://example.com/late" })]), { with: secret })); await settle(); expect(await short("path = '/late'")).toEqual(["gptbot list /late 200 1"]);
  });
  it("is one for all sites of a workspace, also between two writes", async () => {
    undo.push(hostedOn());
    const workspace = await workspaceIn("active", {}, { events: 100_000 }), secrets: string[] = [];
    for (const id of ["h1", "h2"]) { await makeSite(id, { workspace_id: workspace, hostnames: ["example.com"] }); secrets.push(await createKey(id, "Bots", "write")); }
    await insert("usage", { workspace_id: workspace, day: new Date().toISOString().slice(0, 10), bots: 99_990 });
    await Promise.all(Array.from({ length: 10 }, (_, i) => took(send(lines([line(), line()]), { with: secrets[i % 2] })))); await settle();
    expect((await rows()).reduce((sum, row) => sum + row.hits, 0)).toBe(10); expect(await used(workspace)).toBe(100_010);
  });
  it("has no end for whoever runs it for themselves, and is not counted there", async () => {
    await took(send(lines([line()]))); await settle();
    expect(await botMonth(site.workspace_id)).toMatchObject({ room: null, used: 0, over: 0 }); expect(await sql("select 1 from frondsight.usage")).toEqual([]);
  });
});

describe("counting", () => {
  const visit = (more: Partial<Visit> = {}): Visit => ({ hour: Date.parse("2026-12-23T10:00:00Z"), bot: "gptbot", proof: "list", path: "/a", status: 200, hits: 1, ...more });
  it("is written at once where the host puts the process to sleep after each answer", async () => {
    await countVisits(site, [visit()]); vi.stubEnv("VERCEL", "1"); const began = performance.now();
    try { await written(); } finally { vi.unstubAllEnvs(); } expect(performance.now() - began).toBeLessThan(2_000); expect(await rows()).toHaveLength(1);
  });
  it("is written a few seconds later by itself, in one statement", async () => {
    await countVisits(site, [visit(), visit({ path: "/b" })]); await countVisits(site, [visit()]);
    expect(await rows()).toEqual([]);
    await vi.waitFor(async () => { expect(await short()).toEqual(["gptbot list /a 200 2", "gptbot list /b 200 1"]); }, { timeout: 9_000, interval: 200 });
    await countVisits(site, [visit()]); await written(true); expect(await short()).toEqual(["gptbot list /a 200 3", "gptbot list /b 200 1"]);
  });
  it("keeps 200 pages of a bot in an hour, the most fetched first, and adds up the rest", async () => {
    const pages = (from: number, count: number, hits = 1) => Array.from({ length: count }, (_, i) => visit({ path: `/p${String(from + i).padStart(4, "0")}`, hits }));
    await countVisits(site, [...pages(0, 150), ...pages(500, 100, 2)]); await written(true);
    const of = async (where = "true") => (await sql<{ pages: number; hits: number; other: number }>(`select count(distinct path) filter (where path <> '')::int as pages, sum(hits)::int as hits, coalesce(sum(hits) filter (where path = ''), 0)::int as other from frondsight.crawls where ${where}`))[0];
    expect(await of()).toEqual({ pages: PAGES, hits: 350, other: 50 }); expect(await of("path > '/p04'")).toMatchObject({ pages: 100 });
    // Also after a restart, and pages that are there already go on with every status and proof.
    delete holder.__frondsightCrawls;
    await countVisits(site, [visit({ path: "/p0500", status: 404 }), visit({ path: "/p0500", proof: "failed" }), visit({ path: "/new" }), visit({ path: "/new", status: 404 })]); await written(true);
    expect(await of()).toEqual({ pages: PAGES, hits: 354, other: 52 }); expect(await short("path = '/p0500'")).toEqual(["gptbot failed /p0500 200 1", "gptbot list /p0500 200 2", "gptbot list /p0500 404 1"]);
    // What tells bots about a site is never among the rest.
    await countVisits(site, [visit({ path: "/robots.txt" }), visit({ path: "/llms.txt", status: 404 })]); await written(true); expect(await of("path in ('/robots.txt', '/llms.txt')")).toMatchObject({ pages: 2, hits: 2 });
    // Another bot and another hour have their own.
    await countVisits(site, [visit({ path: "/new", bot: "claudebot" }), visit({ path: "/new", hour: Date.parse("2026-12-23T11:00:00Z") })]); await written(true); expect(await rows("path = '/new'")).toHaveLength(2);
  });
  it("tries again when the database was away, and loses nothing", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await countVisits(site, [visit(), visit({ id: "r1" })]);
    await sql("alter table frondsight.crawls rename to away");
    const done = written(true); await vi.waitFor(() => { expect(said).toHaveBeenCalled(); }, { timeout: 9_000 });
    await countVisits(site, [visit()]); await sql("alter table frondsight.away rename to crawls"); await done;
    await written(true); expect(await short()).toEqual(["gptbot list /a 200 3"]); expect(await sql("select id from frondsight.crawl_ids")).toEqual([{ id: "r1" }]); expect(said).toHaveBeenCalledTimes(1);
  });
  it("is not held up by a site that is gone", async () => {
    const other = await makeSite("s2"); await countVisits(other, [visit(), visit({ id: "r1" })]); await countVisits(site, [visit()]);
    await sql("delete from frondsight.sites where id = 's2'"); await written(true); expect((await rows()).map(row => row.site_id)).toEqual(["s1"]);
  });
  it("goes well when several processes write the same rows at once", async () => {
    // Each sends the same hundred requests with an id, in another order, and a hundred of its own.
    const code = `const { countVisits, written } = await import(${JSON.stringify(new URL("../lib/bots/count.ts", import.meta.url).href)}), at = Number(process.argv[1]);
      const all = Array.from({ length: 100 }, (_, i) => ({ hour: 0, bot: "gptbot", proof: "list", path: "/" + i, status: 200, hits: 1, id: "r" + i }));
      const { pool } = await import(${JSON.stringify(new URL("../lib/core/db.ts", import.meta.url).href)});
      for (let round = 0; round < 5; round++) { await countVisits({ id: "s1", workspace_id: "x" }, [...(at % 2 ? all : all.toReversed()), ...all.map(one => ({ ...one, id: undefined }))]); await written(true); }
      await pool().end();`;
    await Promise.all([0, 1, 2, 3].map(at => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code, "--", String(at)], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, timeout: 25_000 })));
    expect((await rows()).reduce((sum, row) => sum + row.hits, 0)).toBe(100 + 4 * 5 * 100); expect(await sql("select count(*)::int as ids from frondsight.crawl_ids")).toEqual([{ ids: 100 }]);
  });
  it("takes nothing more when far too much waits", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await sql("alter table frondsight.crawls rename to away");
    try {
      for (let i = 0; i < 41; i++) await countVisits(site, Array.from({ length: 5_000 }, (_, at) => visit({ path: `/${i}/${at}`, status: 200 })));
      expect(isFull()).toBe(true); expect((await send(JSON.stringify(line()))).status).toBe(503);
    } finally { delete holder.__frondsightCrawls; await sql("alter table frondsight.away rename to crawls"); }
    expect(said.mock.calls.length).toBeLessThan(3);
  });
});

describe("reading a body", () => {
  it("hands over a request, or a word for a line that is not one", async () => {
    const found: (Sent | string)[] = [];
    expect(await readRecords(Buffer.from(`${JSON.stringify(line({ time: 5 }))}\n${JSON.stringify(line({ ua: PERSON }))}\nGPTBot was here\n{"ua":"GPTBot"\n[1]\n`), { most: 10_000 }, one => { found.push(one); })).toBeUndefined();
    expect(found).toEqual([{ id: undefined, url: GOOD.url, method: "GET", agent: GOOD.ua, ip: REAL, status: 200, time: 5, signature: undefined, signatureInput: undefined, signatureAgent: undefined }, "person", "odd", "odd", "person"]);
  });
});
