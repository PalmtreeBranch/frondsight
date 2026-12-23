import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { insert, sql, stop } from "./helpers.ts";
import { places } from "../lib/chores/places.ts";
import { runChores } from "../lib/chores/run.ts";
import { choreRow, runSoon } from "../lib/chores/soon.ts";
import type { Chore } from "../lib/chores/types.ts";
import { forgetKept } from "../lib/core/kept.ts";
import type { Outside } from "../lib/core/outside.ts";
import { creditOf, placesCredit, placesStatus } from "../lib/places/credit.ts";
import { openPlaces } from "../lib/places/file.ts";
import { placeFor } from "../lib/places/lookup.ts";
import { at, NETWORKS, writeMmdb } from "./write-mmdb.ts";

const all = mkdtempSync(join(tmpdir(), "places-file-")), holder = globalThis as unknown as { __frondsightOutside?: Outside; __frondsightPlaces?: unknown };
const SETTINGS = ["PLACES", "PLACE_HEADERS", "DATA_DIR", "NODE_ENV", "HOSTED"], before = SETTINGS.map(name => [name, process.env[name]] as const);
const set = (settings: Record<string, string | undefined>) => { for (const [name, to] of Object.entries(settings)) if (to === undefined) delete process.env[name]; else process.env[name] = to; delete holder.__frondsightPlaces; forgetKept(""); };
let data = "", folder = "", turn = 0;
const servers: Server[] = [], there = () => (existsSync(folder) ? readdirSync(folder).sort() : []);
beforeAll(() => sql("delete from frondsight.chores"));
beforeEach(() => { data = join(all, String(++turn)); folder = join(data, "places"); mkdirSync(data); set({ PLACES: "dbip", PLACE_HEADERS: undefined, DATA_DIR: data, HOSTED: undefined }); });
afterEach(async () => { vi.useRealTimers(); set(Object.fromEntries(before)); delete holder.__frondsightOutside; await sql("delete from frondsight.chores"); await Promise.all(servers.splice(0).map(server => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }))); });
afterAll(async () => { rmSync(all, { recursive: true, force: true }); await stop(); });

const MARK = Buffer.from("\xab\xcd\xefMaxMind.com", "latin1");
/** The file of a month as DB-IP has it, large enough for three pieces: between the records and the description stands what nobody reads. */
const fileOf = (built: string, networks = NETWORKS, size = 4_500_000) => { const small = writeMmdb(networks, { built: new Date(built) }), mark = small.lastIndexOf(MARK); return Buffer.concat([small.subarray(0, mark), randomBytes(size), small.subarray(mark)]); };
const pack = (file: Buffer) => gzipSync(file, { level: 1 });
const NOVEMBER = fileOf("2026-11-01T02:00:00Z"), DECEMBER = fileOf("2026-12-01T02:00:00Z", [...NETWORKS, ["192.0.2.0/24", at("SE", "Skane", "Malmö (Centrum)", 55.6, 13)]]);
const november = pack(NOVEMBER), december = pack(DECEMBER);
const FILE = "dbip-city-lite-2026-12.mmdb", OLD = "dbip-city-lite-2026-11.mmdb", PIECES = ["0-1999999", "2000000-3999999", "4000000-5999999"], NOW = "2026-12-23T05:00:00Z";

/** A service that has these files. `odd` can let somebody wait, or answer in another way, and says so then. What was asked for is in the list that comes back. */
async function dbip(files: Record<string, Buffer>, odd: (asked: string[], response: ServerResponse, request: IncomingMessage) => unknown = () => false) {
  const asked: string[] = [], server = createServer(async (request, response) => {
    const month = /^\/free\/dbip-city-lite-(\d{4}-\d{2})\.mmdb\.gz$/.exec(request.url ?? "")?.[1] ?? "nothing", [, from, to] = (/^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "") ?? []).map(Number);
    asked.push(`${month} ${from}-${to}`);
    if (await odd(asked, response, request)) return;
    const file = files[month];
    if (!file) return void response.writeHead(404, { "content-type": "text/html" }).end("<html>Not Found</html>");
    if (from >= file.length) return void response.writeHead(416, { "content-range": `bytes */${file.length}` }).end();
    const part = file.subarray(from, to + 1);
    response.writeHead(206, { "content-range": `bytes ${from}-${from + part.length - 1}/${file.length}`, "content-type": "application/octet-stream" }).end(part);
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  // Whoever is not DB-IP is nobody that may be asked.
  holder.__frondsightOutside = { instead: url => `http://127.0.0.1:${url.origin === "https://download.db-ip.com" ? (server.address() as AddressInfo).port : 1}` };
  return asked;
}
type Done = { state: { used?: string[]; absent?: Record<string, string> }; again?: number };
const run = (now = NOW, state: Done["state"] = {}, ms = 20_000) => places.run(null, { state, now: new Date(now), signal: AbortSignal.timeout(ms) }) as Promise<Done>;
const failed = (work: Promise<unknown>) => work.then(() => { throw new Error("It worked."); }, (error: Error) => error.message);
const city = (ip = "192.0.2.1") => placeFor(new Headers(), ip).city;

describe("fetching the file of places", () => {
  it("asks nobody as long as nobody wants it", async () => {
    const asked = await dbip({ "2026-12": december });
    set({ PLACES: "" });
    expect(await run()).toEqual({ state: { used: [] }, again: undefined });
    set({ PLACES: "/nowhere/at/all.mmdb" });
    expect(await run()).toEqual({ state: { used: [] }, again: undefined });
    const own = join(data, "own.mmdb");
    writeFileSync(own, writeMmdb(NETWORKS, { type: "GeoLite2-City" }));
    set({ PLACES: own });
    expect(await run(NOW, { used: ["DBIP-City-Lite"] })).toEqual({ state: { used: ["DBIP-City-Lite", "GeoLite2-City"] }, again: undefined });
    expect([asked, there()]).toEqual([[], []]);
    expect(places).toMatchObject({ id: "places", sites: null, outside: true });
  });
  it("brings it in pieces, whole, and only once", async () => {
    const asked = await dbip({ "2026-12": december, "2026-11": november });
    expect(city()).toBeNull();
    const { state, again } = await run();
    expect([again, state]).toEqual([undefined, { used: ["DBIP-City-Lite"], absent: {} }]);
    expect(asked).toEqual(PIECES.map(piece => `2026-12 ${piece}`));
    expect(there()).toEqual([FILE]);
    expect(readFileSync(join(folder, FILE)).equals(DECEMBER)).toBe(true);
    // The process that fetched it does not wait a minute for it.
    expect(city()).toBe("Malmö");
    expect(await run("2026-12-31T23:59:00Z", state)).toEqual({ state, again: undefined });
    expect(asked).toHaveLength(3);
  });
  it("takes the one of last month until the new one is there, and asks for that once a day", async () => {
    const files: Record<string, Buffer> = { "2026-11": november }, asked = await dbip(files);
    let { state } = await run("2026-12-01T00:10:00Z");
    expect(asked).toEqual(["2026-12 0-1999999", ...PIECES.map(piece => `2026-11 ${piece}`)]);
    expect([there(), city(), state.absent]).toEqual([[OLD], "Stockholm", { "2026-12": "2026-12-01T00:10:00.000Z" }]);
    const old = openPlaces()!;
    files["2026-12"] = december;
    ({ state } = await run("2026-12-01T23:50:00Z", state));
    expect([asked.length, there()]).toEqual([4, [OLD]]);
    ({ state } = await run("2026-12-02T00:10:00Z", state));
    expect(asked.slice(4)).toEqual(PIECES.map(piece => `2026-12 ${piece}`));
    expect([there(), city(), state.used]).toEqual([[FILE], "Malmö", ["DBIP-City-Lite"]]);
    expect(() => old.get("192.0.2.1")).toThrow("closed");
    // In January the months before are not asked for any more, and what was noted about them goes.
    delete files["2026-12"];
    ({ state } = await run("2027-01-01T03:00:00Z", state));
    expect([asked.slice(7), state.absent, there()]).toEqual([["2027-01 0-1999999"], { "2027-01": "2027-01-01T03:00:00.000Z" }, [FILE]]);
  });
  it("goes on after a line that broke, also in another process", async () => {
    const asked = await dbip({ "2026-12": december }, (asked, response) => { if (asked.length === 2) { response.writeHead(206, { "content-range": `bytes 2000000-3999999/${december.length}`, "content-length": 2_000_000 }).write(Buffer.alloc(1_000)); setTimeout(() => response.destroy(), 20); return true; } });
    expect(await failed(run())).toBe("The file of places could not be fetched. DB-IP: The answer broke off, or could not be read.");
    expect(there()).toEqual([`dbip-city-lite-2026-12.${december.length}.part`]);
    expect(await placesStatus()).toEqual({ text: "fetching, 2 of 5 MB", problem: null });
    set({});
    expect((await run()).again).toBeUndefined();
    expect(asked.slice(2)).toEqual([`2026-12 ${PIECES[1]}`, `2026-12 ${PIECES[2]}`]);
    expect([there(), readFileSync(join(folder, FILE)).equals(DECEMBER)]).toEqual([[FILE], true]);
  });
  it("stops in time on a slow line, and leaves unpacking to a run of its own", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const asked = await dbip({ "2026-12": december }, () => { vi.advanceTimersByTime(4_500); });
    expect([(await run()).again, asked.length, there().length]).toEqual([0, 2, 1]);
    expect([(await run()).again, asked.length, existsSync(join(folder, FILE))]).toEqual([0, 3, false]);
    expect([(await run()).again, asked.length, there()]).toEqual([undefined, 3, [FILE]]);
  });
  it("keeps what it has when unpacking takes too long", async () => {
    const asked = await dbip({ "2026-12": december }), part = `dbip-city-lite-2026-12.${december.length}.part`;
    mkdirSync(folder); writeFileSync(join(folder, part), december);
    expect(await failed(places.run(null, { state: {}, now: new Date(NOW), signal: AbortSignal.abort() }))).toBe("The file of places could not be fetched. Unpacking it took too long.");
    expect(there()).toEqual([part]);
    await run();
    expect([there(), asked, city()]).toEqual([[FILE], [], "Malmö"]);
  });
  it("gives up on somebody who says nothing, when its time is over", async () => {
    await dbip({}, () => true);
    const from = performance.now();
    await expect(run(NOW, {}, 200)).rejects.toThrow();
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(there()).toEqual([]);
  });
  it("begins anew when the file over there was replaced", async () => {
    const files = { "2026-12": november }, asked = await dbip(files, asked => { if (asked.length === 2) files["2026-12"] = december; });
    expect(await failed(run())).toBe("The file of places could not be fetched. It was replaced at DB-IP in the meantime. The next try begins anew.");
    expect(there()).toEqual([]);
    await run();
    expect([asked.length, readFileSync(join(folder, FILE)).equals(DECEMBER)]).toEqual([5, true]);
  });
  it("finds out when pieces of two files have come together, or when one is wrong", async () => {
    const wrong = Buffer.from(december); wrong[2_500_000] ^= 0xff;
    const files = { "2026-12": wrong };
    await dbip(files);
    mkdirSync(folder);
    writeFileSync(join(folder, OLD), NOVEMBER);
    expect(await failed(run())).toMatch(/^The file of places could not be fetched\. What came is damaged \(.+\)\. The next try begins anew\.$/);
    // The old one goes on.
    expect([there(), city()]).toEqual([[OLD], "Stockholm"]);
    files["2026-12"] = december;
    await run();
    expect([there(), city()]).toEqual([[FILE], "Malmö"]);
  });
  it("takes nothing but the piece that it asked for", async () => {
    const piece = december.subarray(0, 2_000_000), range = (text: string) => ({ "content-range": text });
    const answers: [status: number, headers: Record<string, string>, body: Buffer | string, said: string][] = [
      [200, { "content-type": "text/html" }, "<html>Please sign in to this network</html>", "status 200"], [200, {}, "", "status 200"], [200, {}, december, "too large"],
      [206, {}, piece, "status 206"], [206, range(`bytes 0-1999999/${december.length}`), piece.subarray(0, 100), "status 206"], [206, range(`bytes 1-2000000/${december.length}`), piece, "status 206"], [206, range(`bytes 1-1999999/${december.length}`), piece.subarray(1), "status 206"], [206, range("bytes 0-1999999/5000000000"), piece, "status 206"], [206, range("bytes 0-1999999/*"), piece, "status 206"], [206, range("bytes 0-99/2000"), piece.subarray(0, 100), "status 206"],
      [302, { location: "https://elsewhere.example.com/" }, "", "leads on to"], [403, {}, "no", "status 403"], [500, {}, "", "status 500"], [416, range("bytes */9"), "", "status 416"],
    ];
    for (const [status, headers, body, said] of answers) {
      const asked = await dbip({}, (_, response) => response.writeHead(status, headers).end(body));
      const message = await failed(run());
      expect(message, `${status} ${JSON.stringify(headers)}`).toMatch(/^The file of places could not be fetched\. DB-IP/);
      expect(message).toContain(said);
      expect([asked.length, there()]).toEqual([1, []]);
    }
  });
  it("gives no name to what is no file of cities", async () => {
    for (const file of ["<html>Nothing here</html>", writeMmdb(NETWORKS, { type: "DBIP-ASN-Lite" }), writeMmdb(NETWORKS.slice(1)), DECEMBER.subarray(0, 4_000_000)]) {
      await dbip({ "2026-12": gzipSync(file) });
      expect(await failed(run())).toBe("The file of places could not be fetched. What came is damaged (it does not answer as it should). The next try begins anew.");
      expect(there()).toEqual([]);
    }
    await dbip({ "2026-12": Buffer.from("not packed at all") });
    expect(await failed(run())).toContain("What came is damaged (incorrect header check)");
    expect(there()).toEqual([]);
  });
  it("says so when there is none at all", async () => {
    const asked = await dbip({});
    expect(await failed(run())).toBe("The file of places could not be fetched. DB-IP has none for this month and none for the last one.");
    expect(asked).toEqual(["2026-12 0-1999999", "2026-11 0-1999999"]);
  });
  it("can be done by two at the same moment", async () => {
    await dbip({ "2026-12": december });
    const both = await Promise.all([run(), run(), run()]);
    expect(both.map(({ state }) => state.used)).toEqual(Array(3).fill(["DBIP-City-Lite"]));
    expect([there(), readFileSync(join(folder, FILE)).equals(DECEMBER)]).toEqual([[FILE], true]);
  });
  it("is not spoiled by a second one that is slower", async () => {
    const gate = () => { let open!: () => void; const shut = new Promise<void>(done => { open = done; }); return { open, shut }; }, late = gate(), written = gate(), done = gate();
    // The second one writes its first piece when the first one has two, and its next ones when the first one is done and has cleaned up.
    const asked = await dbip({ "2026-12": december }, async ({ length }) => { if (length === 2) await late.shut; else if (length === 4) { late.open(); await written.shut; } else if (length === 5) { written.open(); await done.shut; } });
    const both = [run(), run()];
    expect((await Promise.race(both)).state.used).toEqual(["DBIP-City-Lite"]);
    expect([there(), asked.length]).toEqual([[FILE], 5]);
    done.open();
    await Promise.all(both);
    expect([there(), asked.length, readFileSync(join(folder, FILE)).equals(DECEMBER)]).toEqual([[FILE], 6, true]);
  });
  it("fetches one again that can no longer be read, and clears away what a crash left behind", async () => {
    const asked = await dbip({ "2026-12": december }), long = new Date(Date.now() - 7_200_000);
    mkdirSync(folder);
    for (const name of [FILE, "dbip-city-lite-2026-10.mmdb", `dbip-city-lite-2026-10.5.part`, `${FILE}.1.new`, `${FILE}.2.new`, "GeoLite2-City.mmdb", "notes.txt"]) writeFileSync(join(folder, name), "x");
    utimesSync(join(folder, `${FILE}.1.new`), long, long);
    await run();
    expect(asked).toHaveLength(3);
    expect([there(), city()]).toEqual([["GeoLite2-City.mmdb", FILE, `${FILE}.2.new`, "notes.txt"].sort(), "Malmö"]);
  });
  it("says what is wrong with the folder", async () => {
    const asked = await dbip({ "2026-12": december });
    set({ DATA_DIR: "", NODE_ENV: "production" });
    expect(await failed(run())).toBe("PLACES=dbip needs a folder that is still there after a restart. Set DATA_DIR.");
    writeFileSync(join(data, "file"), "");
    set({ DATA_DIR: join(data, "file"), NODE_ENV: "test" });
    expect(await failed(run())).toBe(`The file of places could not be fetched. The folder ${join(data, "file", "places")} cannot be written.`);
    expect(asked).toEqual([]);
  });
  it("has its turn in the background like every other chore", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {}), chores: Chore[] = [places], broke = "The file of places could not be fetched. DB-IP: The answer broke off, or could not be read.";
    const asked = await dbip({ "2026-12": december }, (asked, response) => { if (asked.length === 2) { response.destroy(); return true; } });
    const round = () => runChores("outside", { chores, fresh: true }), wait = async () => Number((await sql("select extract(epoch from next_at - now()) / 60 as n from frondsight.chores"))[0].n);
    try {
      expect(await round()).toBe(1);
      expect(await choreRow("places", null)).toMatchObject({ failed: 1, error: broke, okAt: null });
      expect(await placesStatus()).toEqual({ text: "fetching, 2 of 5 MB", problem: broke });
      expect(await wait()).toBeGreaterThan(15);
      expect([await round(), asked.length]).toEqual([0, 2]);
      await runSoon("places", null); forgetKept("");
      expect([await round(), asked.length]).toEqual([1, 4]);
      expect(await choreRow("places", null)).toMatchObject({ failed: 0, error: null, state: { used: ["DBIP-City-Lite"], absent: {} } });
      expect(await wait()).toBeLessThan(11);
      expect(await placesStatus()).toEqual({ text: "DB-IP City Lite, December 2026", problem: null });
      set({ PLACES: "" });
      expect(await placesCredit()).toEqual([{ text: "IP Geolocation by DB-IP", href: "https://db-ip.com" }]);
      expect(errors.mock.calls).toEqual([[`[frondsight] places: ${broke}`]]);
    } finally { errors.mockRestore(); }
  });
  // This folder is memory on every Linux, and in the hosted service DATA_DIR is.
  it.runIf(existsSync("/dev/shm"))("does not fill the memory of a server for many", async () => {
    const asked = await dbip({ "2026-12": december }), memory = mkdtempSync("/dev/shm/places-");
    try {
      set({ DATA_DIR: memory, HOSTED: "on" });
      expect(await failed(run())).toContain(`The folder ${join(memory, "places")} is memory`);
      expect(asked).toEqual([]);
      set({ HOSTED: undefined });
      expect((await run()).state.used).toEqual(["DBIP-City-Lite"]);
    } finally { rmSync(memory, { recursive: true, force: true }); }
  });
});

describe("the credit for places", () => {
  const DBIP = { text: "IP Geolocation by DB-IP", href: "https://db-ip.com" }, MAXMIND = { text: "This product includes GeoLite Data created by MaxMind, available from https://www.maxmind.com.", href: "https://www.maxmind.com" };
  const remember = async (state: object, error: string | null = null) => { await sql("delete from frondsight.chores"); await insert("chores", { id: "places", state: JSON.stringify(state), error }); forgetKept(""); };
  it("is what the licence of the file asks for", () => {
    expect(["DBIP-City-Lite", "DBIP-Location (compat=City)", "GeoLite2-City", "Something-else", ""].map(creditOf)).toEqual([DBIP, DBIP, MAXMIND, null, null]);
  });
  it("is there while a file is used, and as long as there are visits that hold its places", async () => {
    expect(await placesCredit()).toEqual([]);
    mkdirSync(folder); writeFileSync(join(folder, FILE), writeMmdb(NETWORKS)); set({});
    expect(await placesCredit()).toEqual([DBIP]);
    await remember({ used: ["DBIP-City-Lite", "GeoLite2-City", "DBIP-Location"] });
    expect(await placesCredit()).toEqual([DBIP, MAXMIND]);
    set({ PLACES: "" });
    expect(await placesCredit()).toEqual([DBIP, MAXMIND]);
    for (const odd of [{}, { used: "DBIP" }, { used: [7, null] }]) { await remember(odd); expect(await placesCredit()).toEqual([]); }
  });
  it("does not need the database for the file that is open", async () => {
    mkdirSync(folder); writeFileSync(join(folder, FILE), writeMmdb(NETWORKS)); set({});
    await sql("alter table frondsight.chores rename to chores_away");
    try { expect(await placesCredit()).toEqual([DBIP]); expect(await placesStatus(new Date(NOW))).toEqual({ text: "DB-IP City Lite, December 2026", problem: null }); } finally { await sql("alter table frondsight.chores_away rename to chores"); }
  });
});

describe("what Settings says about places", () => {
  const status = (now = NOW) => placesStatus(new Date(now));
  it("names where they come from", async () => {
    set({ PLACES: "" });
    expect(await status()).toEqual({ text: "only the country", problem: null });
    set({ PLACES: "dbip" });
    expect(await status()).toEqual({ text: "fetching, 60 MB", problem: null });
    set({ PLACE_HEADERS: "bunny" });
    expect((await status()).text).toBe("from the headers of bunny.net, then fetching, 60 MB");
    set({ PLACES: "" });
    expect((await status()).text).toBe("from the headers of bunny.net");
    const own = join(data, "own.mmdb"); writeFileSync(own, writeMmdb(NETWORKS, { type: "GeoLite2-City" }));
    set({ PLACES: own, PLACE_HEADERS: undefined });
    expect(await status()).toEqual({ text: "GeoLite2-City, December 2026", problem: null });
  });
  it("says what is wrong, and what to do about it", async () => {
    set({ PLACE_HEADERS: "akamai" });
    expect((await status()).problem).toContain('PLACE_HEADERS is "akamai"');
    set({ PLACE_HEADERS: undefined });
    await insert("chores", { id: "places", state: "{}", error: "The file of places could not be fetched. DB-IP: Nobody answered in time." });
    expect(await status()).toEqual({ text: "fetching, 60 MB", problem: "The file of places could not be fetched. DB-IP: Nobody answered in time." });
    // A new one that does not come is worth a word only when the old one has become too old.
    mkdirSync(folder); writeFileSync(join(folder, FILE), writeMmdb(NETWORKS)); set({});
    expect(await status("2027-02-08T00:00:00Z")).toEqual({ text: "DB-IP City Lite, December 2026", problem: null });
    expect((await status("2027-02-10T03:00:00Z")).problem).toBe("The file of places is 71 days old, so more and more places are wrong. The file of places could not be fetched. DB-IP: Nobody answered in time.");
    set({ PLACES: join(folder, FILE) });
    expect((await status("2027-02-10T03:00:00Z")).problem).toBe("The file of places is 71 days old, so more and more places are wrong. Put a new one in its place.");
    set({ PLACES: "/nowhere.mmdb" });
    expect((await status()).problem).toContain('PLACES is "/nowhere.mmdb", and there is no such file.');
  });
});
