import { mkdtempSync, openSync, closeSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIDDLES } from "../components/map/world.ts";
import { country as nameOf } from "../lib/format.ts";
import { fileProblem, lookupFailed, openPlaces, placeHeaders, placesSetting, settingsProblem } from "../lib/places/file.ts";
import { COUNTRIES, LARGE } from "../lib/places/large.ts";
import { placeFor } from "../lib/places/lookup.ts";
import { addressBytes, openMmdb, type Mmdb } from "../lib/places/mmdb.ts";
import { cityName, countries, countryCode, countryOfZone, regionName, regionsOf } from "../lib/places/names.ts";
import { fold, placeFromHeaders, placeFromRecord, type Place, type PlaceHost } from "../lib/places/place.ts";
import { REGIONS } from "../lib/places/regions.ts";
import { mayName, middleOf, placeName, placeOf } from "../lib/places/show.ts";
import { CITIES, OTHERS } from "../lib/places/spellings.ts";
import { at, NETWORKS, writeMmdb } from "./write-mmdb.ts";

const folder = mkdtempSync(join(tmpdir(), "places-")), opened: Mmdb[] = [];
const MARK = Buffer.from("\xab\xcd\xefMaxMind.com", "latin1");
let made = 0;
const put = (bytes: Buffer, name = `${++made}.mmdb`) => { const path = join(folder, name); writeFileSync(path, bytes); return path; };
const from = (bytes: Buffer, blocks?: number) => { const db = openMmdb(put(bytes), blocks); opened.push(db); return db; };
afterEach(() => { for (const db of opened.splice(0)) db.close(); });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const FOUND: [ip: string, prefix: number | null, place: [string | null, string | null, string | null]][] = [
  ["192.0.2.1", 24, ["SE", "Stockholm", "Stockholm"]], ["192.0.2.255", 24, ["SE", "Stockholm", "Stockholm"]], ["192.0.3.0", null, [null, null, null]], ["::ffff:192.0.2.1", 24, ["SE", "Stockholm", "Stockholm"]],
  ["198.51.100.1", 25, ["DE", "Baden-Württemberg", "Stuttgart"]], ["198.51.100.127", 25, ["DE", "Baden-Württemberg", "Stuttgart"]], ["198.51.100.128", 25, ["CH", "Zürich", "Zurich"]],
  ["203.0.113.6", 32, ["SG", null, "Singapore"]], ["203.0.113.7", 32, [null, null, null]], ["203.0.113.8", 29, ["SG", null, "Singapore"]],
  ["2001:db8::1", 42, ["US", "California", "Mountain View"]], ["2001:db8:47::1", 48, ["NO", "Akershus", "Lillestrøm"]], ["2001:0DB8:0047:0:0:0:0:1", 48, ["NO", "Akershus", "Lillestrøm"]], ["2001:db8:48::1", 45, ["US", "California", "Mountain View"]], ["2001:db9::1", null, [null, null, null]],
  ["fe80::1%eth0", null, [null, null, null]], ["192.168.1.1", null, [null, null, null]], ["0.0.0.0", null, [null, null, null]], ["not an address", null, [null, null, null]], ["", null, [null, null, null]],
];
const list = ({ country, region, city }: Place) => [country, region, city];

describe("the file of places", () => {
  it("knows where every address is, however its tree is written and however little of it is in memory", () => {
    for (const [bits, blocks] of [[24, undefined], [28, undefined], [32, undefined], [28, 1]] as const) {
      const db = from(writeMmdb(NETWORKS, { bits }), blocks);
      expect(db).toMatchObject({ type: "DBIP-City-Lite", built: new Date("2026-12-01T02:42:46Z") });
      for (const [ip, prefix, place] of FOUND) { const found = db.get(ip); expect([ip, found?.prefix ?? null, list(placeFromRecord(found?.record, REGIONS))]).toEqual([ip, prefix, place]); }
    }
    expect([...from(writeMmdb(NETWORKS)).all()]).toHaveLength(7);
  });
  it("can be one for the old addresses only", () => {
    const db = from(writeMmdb(NETWORKS.slice(0, 2), { ipv6: false }));
    expect(db.get("192.0.2.9")?.record.country.iso_code).toBe("SE");
    expect(db.get("2001:db8::1")).toBeNull();
    expect(db.get("::ffff:192.0.2.9")?.prefix).toBe(24);
  });
  /** A tree of one step to both sides, and then these bytes where the records are. */
  const holding = (data: Buffer, from = 0) => { const whole = writeMmdb([["0.0.0.0/1", { a: 1 }], ["128.0.0.0/1", { a: 1 }]], { bits: 32, ipv6: false }), tree = Buffer.from(whole.subarray(0, 24)); tree.writeUInt32BE(17 + from, 0); tree.writeUInt32BE(17 + from, 4); return Buffer.concat([tree, data, whole.subarray(whole.lastIndexOf(MARK))]); };
  const hex = (text: string) => Buffer.from(text, "hex"), value = (data: Buffer, at?: number) => from(holding(data, at)).get("1.2.3.4")!.record;
  it("reads every kind of value that the format has", () => {
    for (const [bytes, wanted] of [["426869", "hi"], ["40", ""], ["0107", true], ["0007", false], ["683ff8000000000000", 1.5], ["04083fc00000", 1.5], ["a2ffff", 65_535], ["c401020304", 16_909_060], ["c0", 0], ["0401ffffffff", -1], ["010105", 5], ["0202ffff", 65_535n], ["010301", 1n], ["0204426869a105", ["hi", 5]], ["83010203", hex("010203")]] as const) expect(value(hex(bytes)), bytes).toEqual(wanted);
    expect({ ...value(hex("e142656e434d6178")) }).toEqual({ en: "Max" });
  });
  it("reads text of every length, and follows pointers of every width", () => {
    for (const [head, size] of [["5c", 28], ["5d00", 29], ["5dff", 284], ["5e0000", 285], ["5effff", 65_820], ["5f000000", 65_821]] as const) expect(value(Buffer.concat([hex(head), Buffer.alloc(size, "x")])), head).toBe("x".repeat(size));
    for (const [bytes, to] of [["2005", 5], ["27ff", 2_047], ["280000", 2_048], ["2fffff", 526_335], ["30000000", 526_336], ["3800000010", 16]] as const) { const data = Buffer.alloc(to + 3); hex(bytes).copy(data); hex("426869").copy(data, to); expect(value(data), bytes).toBe("hi"); }
  });
  it("reads numbers of 28 bits, whose highest four lie between the others", () => {
    const whole = writeMmdb([["0.0.0.0/1", { a: 1 }], ["128.0.0.0/1", { a: 1 }]], { ipv6: false }), mark = whole.lastIndexOf(MARK), path = join(folder, "wide.mmdb"), file = openSync(path, "w");
    const far = 2 ** 24 + 5, farther = 2 ** 25 + 9, node = Buffer.alloc(7), [left, right] = [far + 17, farther + 17];
    node.writeUIntBE(left % 2 ** 24, 0, 3); node[3] = (left >> 24) << 4 | right >> 24; node.writeUIntBE(right % 2 ** 24, 4, 3);
    // Nothing lies between them, so the file takes no room.
    for (const [bytes, position] of [[node, 0], [hex("426869"), 23 + far], [hex("43796f75"), 23 + farther], [whole.subarray(mark), 23 + farther + 4]] as const) writeSync(file, bytes, 0, bytes.length, position);
    closeSync(file);
    const db = openMmdb(path); opened.push(db);
    expect([db.get("1.2.3.4")?.record, db.get("200.2.3.4")?.record]).toEqual(["hi", "you"]);
  });
  it("says that it is damaged, wherever it breaks off and whatever byte is wrong", () => {
    const whole = writeMmdb(NETWORKS), path = join(folder, "broken.mmdb"), ways = { opened: 0, found: 0, refused: 0 };
    const attempt = (bytes: Buffer) => {
      writeFileSync(path, bytes);
      let db: Mmdb | undefined;
      try { db = openMmdb(path); ways.opened++; for (const ip of ["192.0.2.1", "203.0.113.7", "2001:db8:47::1"]) { try { placeFromRecord(db.get(ip)?.record, REGIONS); ways.found++; } catch (error) { ways.refused++; expect((error as Error).message).toMatch(/^The places file is damaged: /); } } }
      catch (error) { ways.refused++; expect((error as Error).message).toMatch(/^The places file is damaged: /); } finally { db?.close(); }
    };
    for (let length = 0; length < whole.length; length += 7) attempt(whole.subarray(0, length));
    expect(ways).toMatchObject({ opened: 0 });
    for (let i = 0; i < whole.length; i++) { const bytes = Buffer.from(whole); bytes[i] ^= 1 << i % 8 | 0x80 >> i % 3; attempt(bytes); }
    expect(Math.min(...Object.values(ways))).toBeGreaterThan(100);
    // A pointer to itself, one to another pointer, maps in maps without an end, and a list that says it is far longer than the file.
    for (const bytes of ["2000", "2002200042", `${"e14161".repeat(600)}40`, "1f04ffffff", "e1", "00", "0009"]) expect(() => value(hex(bytes)), bytes.slice(0, 10)).toThrow(/^The places file is damaged/);
  });
  it("does not read on with a number that may belong to another file by now", () => {
    const db = from(writeMmdb(NETWORKS));
    db.close(); db.close();
    expect(() => db.get("192.0.2.1")).toThrow("The places file was closed.");
    expect(() => [...db.all()]).toThrow("The places file was closed.");
  });
  it("takes addresses apart in every way they are written", () => {
    expect([...addressBytes("::ffff:1.2.3.4")!]).toEqual([1, 2, 3, 4]);
    expect([...addressBytes("::ffff:102:304")!]).toEqual([1, 2, 3, 4]);
    expect(addressBytes("1::")!.toString("hex")).toBe(`0001${"0".repeat(28)}`);
    expect(addressBytes("1:2:3:4:5:6:7:8")!.toString("hex")).toBe("00010002000300040005000600070008");
    expect([addressBytes("1.2.3"), addressBytes("1.2.3.4:80"), addressBytes("x")]).toEqual([null, null, null]);
  });
});

/** What a network in front sends, as Node hands it on: Cloudflare's bytes are UTF-8, and Node reads them as latin1. */
const latin = (text: string) => Buffer.from(text, "utf8").toString("latin1");
const SENT: [host: PlaceHost, headers: Record<string, string>, place: [string | null, string | null, string | null]][] = [
  ["vercel", { "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "CA", "x-vercel-ip-city": "San%20Francisco", "x-vercel-ip-latitude": "37.7749" }, ["US", "California", "San Francisco"]],
  ["vercel", { "x-vercel-ip-country": "BR", "x-vercel-ip-country-region": "SP", "x-vercel-ip-city": "S%C3%A3o%20Paulo" }, ["BR", "São Paulo", "São Paulo"]],
  // Only a code. It has to become the name that DB-IP's "Vilnius" becomes as well.
  ["vercel", { "x-vercel-ip-country": "LT", "x-vercel-ip-country-region": "VL", "x-vercel-ip-city": "Vilnius" }, ["LT", "Vilnius County", "Vilnius"]],
  ["cloudflare", { "cf-ipcountry": "SE", "cf-region": latin("Skåne County"), "cf-region-code": "M", "cf-ipcity": latin("Malmö"), "cf-postal-code": "211 18", "cf-iplatitude": "55.60587" }, ["SE", "Skåne", "Malmö"]],
  ["cloudflare", { "cf-ipcountry": "SE" }, ["SE", null, null]],
  ["cloudflare", { "cf-ipcountry": "T1" }, [null, null, null]],
  ["cloudfront", { "cloudfront-viewer-country": "CH", "cloudfront-viewer-country-region": "ZH", "cloudfront-viewer-country-region-name": "Zurich", "cloudfront-viewer-city": "Z%C3%BCrich" }, ["CH", "Zürich", "Zürich"]],
  ["bunny", { "cdn-requestcountrycode": "US", "cdn-requeststatecode": "CA" }, ["US", "California", null]],
  // A country that is no code: then nothing is kept, not even the city.
  ["vercel", { "x-vercel-ip-country": "Sweden", "x-vercel-ip-city": "x" }, [null, null, null]],
  ["vercel", { "x-vercel-ip-country": "SE", "x-vercel-ip-country-region": "Q9", "x-vercel-ip-city": "x".repeat(81) }, ["SE", "Q9", null]],
  ["vercel", { "x-vercel-ip-country": "SE", "x-vercel-ip-country-region": "AB", "x-vercel-ip-city": "%E0%A4%A" }, ["SE", "Stockholm", "%E0%A4%A"]],
  // Called like something that every object has. It is text like any other.
  ["cloudfront", { "cloudfront-viewer-country": "US", "cloudfront-viewer-country-region-name": "constructor" }, ["US", "constructor", null]],
  // Whoever writes into such a header what is no place gets nowhere with it.
  ["cloudfront", { "cloudfront-viewer-country": "SE", "cloudfront-viewer-country-region-name": "070-123 45 67", "cloudfront-viewer-city": "jo%40example.com" }, ["SE", null, null]],
  ["vercel", { "x-vercel-ip-country": "SE", "x-vercel-ip-city": "Mal%00m%C3%B6%0A%E2%80%AE" }, ["SE", null, "Mal mö"]],
];

describe("names of places", () => {
  it("are the same from every network in front", () => {
    for (const [host, headers, place] of SENT) expect([host, headers, list(placeFromHeaders(name => headers[name] ?? null, host, REGIONS))]).toEqual([host, headers, place]);
  });
  it("are the same from files that know codes and from files that only know names", () => {
    const region = (country: string, name: string, code?: string) => placeFromRecord({ country: { iso_code: country }, subdivisions: [{ ...(code ? { iso_code: code } : {}), names: { en: name } }] }, REGIONS).region;
    expect([region("SE", "Stockholm"), region("SE", "Stockholm County", "AB"), region("SE", "Stockholm County")]).toEqual(["Stockholm", "Stockholm", "Stockholm"]);
    expect([region("DE", "Baden-Wurttemberg"), region("DE", "Baden-Württemberg Region", "BW")]).toEqual(["Baden-Württemberg", "Baden-Württemberg"]);
    // DB-IP can write a name in a new way next month. A word such as "County" more or less is the same region, unless two can be meant.
    expect([region("SE", "Vastra Gotaland"), region("SE", "Västra Götaland County"), region("DE", "Baden Wurttemberg")]).toEqual(["Västra Götaland", "Västra Götaland", "Baden-Württemberg"]);
    expect([region("RU", "Moscow"), region("RU", "Moscow Oblast"), region("RU", "Moscow Region"), region("SE", "constructor"), region("SE", "x".repeat(81))]).toEqual(["Moscow", "Moscow Oblast", "Moscow Region", "constructor", null]);
    // The first of several is the largest.
    expect(placeFromRecord({ country: { iso_code: "GB" }, subdivisions: [{ iso_code: "ENG", names: { en: "England" } }, { iso_code: "DEV", names: { en: "Devon" } }], city: { names: { en: "Exeter" } } }, REGIONS)).toEqual({ country: "GB", region: "England", city: "Exeter" });
    for (const odd of [null, undefined, {}, { country: {} }, { country: { iso_code: 7 } }, { country: { iso_code: "ZZ" }, city: { names: { en: "Nowhere" } } }, { country: { iso_code: "se" } }]) expect(placeFromRecord(odd, REGIONS)).toEqual({ country: null, region: null, city: null });
    expect(placeFromRecord({ country: { iso_code: "SE" }, city: { names: { en: 7 } }, subdivisions: "x" }, REGIONS)).toEqual({ country: "SE", region: null, city: null });
  });
  it("are compared without accents, capitals and signs", () => {
    expect(["GÖTEBORG", "Goteborg", "Göteborg", " göte-borg "].map(fold)).toEqual(["goteborg", "goteborg", "goteborg", "gote borg"]);
    expect(["Łódź", "Straße", "Đà Nẵng", "Diyarbakır", "Sana'a", "Ta‘izz", "Reykjavík", "København", "東京"].map(fold)).toEqual(["lodz", "strasse", "da nang", "diyarbakir", "sanaa", "taizz", "reykjavik", "kobenhavn", "東京"]);
  });
  it("exist for every country and every region once", () => {
    for (const [country, names] of Object.entries(REGIONS.names)) {
      const all = Object.values(names), plain = new Set(all.map(fold));
      expect([country, plain.size], country).toEqual([country, new Set(all).size]);
      for (const name of [...all, ...Object.values(REGIONS.spellings[country] ?? {})]) { expect(name.length, name).toBeLessThanOrEqual(80); expect(placeFromRecord({ country: { iso_code: country }, subdivisions: [{ names: { en: name } }] }, REGIONS).region, name).toBe(name); }
    }
    expect(countries().length).toBeGreaterThan(240);
    expect(countries().filter(({ code, name }) => !name || name === code || name !== nameOf(code))).toEqual([]);
    expect(countries().map(({ name }) => name)).toEqual([...countries()].map(({ name }) => name).sort((a, b) => a.localeCompare(b, "en")));
  });
  it("are found by what somebody types", () => {
    expect(["se", "SE", "sweden", "Czech Republic", "USA", "uk", "Turkey", "côte d’ivoire", "Kosovo", "constructor", "", "Narnia"].map(countryCode)).toEqual(["SE", "SE", "SE", "CZ", "US", "GB", "TR", "CI", "XK", null, null, null]);
    expect(["AB", "se-ab", "stockholm", "Stockholm County", "Skane", "constructor", "", "Texas"].map(text => regionName("SE", text))).toEqual(["Stockholm", "Stockholm", "Stockholm", "Stockholm", "Skåne", null, null, null]);
    expect(regionName("constructor", "x")).toBeNull();
    expect(regionsOf("SE")).toHaveLength(21);
    expect(regionsOf("US")).toContain("District of Columbia");
    // These have no code of their own, but visits hold them.
    expect(regionsOf("HK")).toEqual(expect.arrayContaining(["Eastern District", "Kowloon", "Kwun Tong District"]));
    expect([regionsOf("GI"), regionsOf("constructor")]).toEqual([[], []]);
  });
  it("are written in one way for each city, however the file or a network writes them", () => {
    expect(["Malmo", "MALMÖ", "Malmö", "Kiruna", "constructor", ""].map(name => cityName("SE", name))).toEqual(["Malmö", "Malmö", "Malmö", "Kiruna", "constructor", ""]);
    // Others in other countries are not meant.
    expect([cityName("US", "St Louis"), cityName("PL", "Lodz"), cityName("CA", "Montréal"), cityName("IR", "Tehrān"), cityName("NO", "Malmo"), cityName("constructor", "Malmo")]).toEqual(["St. Louis", "Łódź", "Montreal", "Tehran", "Malmo", "Malmo"]);
    for (const [country, names] of Object.entries(CITIES)) { const all = names.split("|"); expect([new Set(all.map(fold)).size, all.filter(name => !fold(name) || cityName(country, name) !== name)], country).toEqual([all.length, []]); }
    expect(statSync(new URL("../lib/places/spellings.ts", import.meta.url)).size).toBeLessThan(20_000);
  });
  it("are one name for each city, where the file has two", () => {
    expect([cityName("KR", "Cheonan-si", "Chungcheongnam-do"), cityName("KR", "CHEONAN SI", "Chungcheongnam-do"), cityName("US", "Indpls", "Indiana"), cityName("IT", "Padova", "Veneto")]).toEqual(["Cheonan", "Cheonan", "Indianapolis", "Padua"]);
    // Only in its region: a Durán is another town elsewhere, and an American township is another place than the town.
    expect([cityName("EC", "Eloy Alfaro", "Guayas"), cityName("EC", "Eloy Alfaro", "Manabí"), cityName("EC", "Eloy Alfaro"), cityName("US", "Union Township", "New Jersey"), cityName("KR", "constructor", "constructor")]).toEqual(["Durán", "Eloy Alfaro", "Eloy Alfaro", "Union Township", "constructor"]);
    // Both names lie at the same point, or are both small, and what is used here is no other name of something else.
    for (const [area, names] of Object.entries(OTHERS)) for (const [other, name] of Object.entries(names)) {
      const [country, region] = area.split("|"), point = (city: string) => middleOf({ country, region, city });
      expect([cityName(country, other, region), cityName(country, name, region), fold(name) === other, point(other)], `${area}, ${other}`).toEqual([name, name, false, point(name)]);
    }
  });
  it("have a country for every time zone that a browser can name", () => {
    expect(Intl.supportedValuesOf("timeZone").filter(zone => !countryOfZone(zone) && !/^(Etc\/|UTC|GMT|EST5EDT|CST6CDT|MST7MDT|PST8PDT|[A-Z]{3}$)/.test(zone))).toEqual([]);
    expect(["Europe/Moscow", "Asia/Riyadh", "Europe/Belgrade", "Asia/Ho_Chi_Minh", "Asia/Saigon", "America/Panama", "Europe/Stockholm", "Asia/Calcutta", "Europe/Kiev", "America/New_York"].map(countryOfZone)).toEqual(["RU", "SA", "RS", "VN", "VN", "PA", "SE", "IN", "UA", "US"]);
    expect(["UTC", "", null, undefined, "constructor", "Europe/Atlantis"].map(countryOfZone)).toEqual([null, null, null, null, null, null]);
  });
});

describe("what may be named of a single visit", () => {
  const shown = (country: string | null, region?: string | null, city?: string | null) => { const { lat, lon, ...rest } = placeOf({ country, region, city }); return [...Object.values(rest), ...(lat === undefined ? [] : [lat, lon])]; };
  it("is the city when more than 100,000 people live there, else the region, else the country", () => {
    expect(shown("SE", "Västra Götaland", "Göteborg")).toEqual(["SE", "Västra Götaland", "Göteborg", 57.7, 12]);
    // However a file or a network writes it. The name stays as it came.
    expect(shown("SE", "Västra Götaland", "Gothenburg")).toEqual(["SE", "Västra Götaland", "Gothenburg", 57.7, 12]);
    expect(shown("SE", "Vastra Gotaland", "goteborg")).toEqual(["SE", "Vastra Gotaland", "goteborg", 57.7, 12]);
    // 12,000 people in a region of two million, and 25,000 on an island of 61,000.
    expect(shown("SE", "Stockholm", "Vaxholm").slice(0, 2)).toEqual(["SE", "Stockholm"]);
    expect(shown("SE", "Gotland", "Visby")).toEqual(["SE", COUNTRIES.SE[0] / 10, COUNTRIES.SE[1] / 10]);
    expect(shown("SG", null, "Singapore")).toEqual(["SG", "Singapore", 1.3, 103.8]);
    expect(shown("IS", "Capital Region", "Reykjavík").slice(0, 3)).toEqual(["IS", "Capital Region", "Reykjavík"]);
  });
  it("is never a small town that is called like a large one", () => {
    expect(shown("US", "Arizona", "Nogales").slice(0, 2)).toEqual(["US", "Arizona"]);
    expect(shown("US", "Texas", "Paris")).toHaveLength(4);
    expect(shown("US", "Texas", "Paris")).not.toContain("Paris");
    expect(shown("FR", "Île-de-France", "Paris")).toContain("Paris");
    // Without a region nobody knows which one it is.
    expect(shown("US", null, "Paris")).toEqual(["US", COUNTRIES.US[0] / 10, COUNTRIES.US[1] / 10]);
  });
  it("is never a small town that has grown together with a large one, and never the dot of its neighbour", () => {
    // Tirumala has a few thousand people, eight kilometres from Tirupati. Some lists give both one name.
    expect([shown("IN", "Andhra Pradesh", "Tirupati")[2], shown("IN", "Andhra Pradesh", "Tirumala")]).toEqual(["Tirupati", shown("IN", "Andhra Pradesh")]);
    expect([shown("ID", "Bali", "Denpasar")[2], shown("ID", "Bali", "Kuta")]).toEqual(["Denpasar", shown("ID", "Bali")]);
    expect([shown("CN", "Guangdong", "Guangzhou"), shown("CN", "Guangdong", "Dongguan")]).toEqual([["CN", "Guangdong", "Guangzhou", 23.1, 113.3], ["CN", "Guangdong", "Dongguan", 23, 113.7]]);
  });
  it("is nothing that this list does not know", () => {
    for (const odd of ["constructor", "__proto__", "Atlantis"]) { expect(shown("SE", odd, odd)).toEqual(shown("SE")); expect(shown("SE", "Stockholm", odd)).toEqual(shown("SE", "Stockholm")); expect(shown(odd, odd, odd)).toEqual([odd]); }
    expect(shown(null, "Stockholm", "Stockholm")).toEqual([null]);
    expect(placeOf({})).toEqual({ country: null });
    expect(shown("SE", "", "")).toEqual(shown("SE"));
  });
  it("can be asked of a filter before single visits are listed", () => {
    expect([mayName({ country: "SE" }), mayName({ country: "SE", region: "Stockholm" }), mayName({ country: "SE", region: "Stockholm", city: "Stockholm" })]).toEqual([true, true, true]);
    expect([mayName({ country: "SE", region: "Gotland" }), mayName({ country: "SE", region: "Stockholm", city: "Vaxholm" }), mayName({ country: "SE", city: "Stockholm" }), mayName({ region: "Stockholm" })]).toEqual([false, false, false, false]);
  });
  it("is one point for everybody from there, and none for whoever comes from a small place", () => {
    expect(middleOf({ country: "SE", region: "Stockholm", city: "Stockholm" })).toEqual({ lat: 59.3, lon: 18.1 });
    expect([middleOf({ country: "SE", region: "Stockholm", city: "Vaxholm" }), middleOf({ country: "SE", region: "Stockholm" }), middleOf({ country: "SE" }), middleOf({})]).toEqual([null, null, null, null]);
  });
  it("reads as people say it", () => {
    expect(placeName({ country: "SE", region: "Västra Götaland", city: "Göteborg" })).toBe("Göteborg, Västra Götaland, Sweden");
    expect(placeName(placeOf({ country: "SE", region: "Stockholm", city: "Stockholm" }))).toBe("Stockholm, Sweden");
    expect([placeName({ country: "SG", city: "Singapore" }), placeName({ country: "SE" }), placeName({ country: null })]).toEqual(["Singapore", "Sweden", "Unknown"]);
  });
  it("rests on lists that are whole, small, and written as names are compared", () => {
    expect(COUNTRIES).toEqual(Object.fromEntries(Object.entries(MIDDLES).map(([code, [lon, lat]]) => [code, [lat, lon]])));
    const cities = Object.entries(LARGE).flatMap(([country, regions]) => Object.entries(regions).flatMap(([region, [lat, lon, ...rest]]) => {
      expect([country in COUNTRIES || ["HK", "MO", "XK", "GI"].includes(country), Math.abs(Number(lat)) <= 900, Math.abs(Number(lon)) <= 1_800, rest.length % 3], `${country} ${region}`).toEqual([true, true, true, 0]);
      return Array.from({ length: rest.length / 3 }, (_, i) => ({ country, region, names: String(rest[i * 3]).split("|"), at: [Number(rest[i * 3 + 1]), Number(rest[i * 3 + 2])] }));
    }));
    expect(cities.length).toBeGreaterThan(4_000);
    expect(cities.filter(({ names, at: [lat, lon] }) => !names.length || names.some(name => !name || fold(name) !== name) || !Number.isInteger(lat) || !Number.isInteger(lon) || Math.abs(lat) > 900 || Math.abs(lon) > 1_800)).toEqual([]);
    expect(statSync(new URL("../lib/places/large.ts", import.meta.url)).size).toBeLessThan(180_000);
    // Both spellings of a region would be two regions here, and one of them without its cities.
    for (const [country, regions] of Object.entries(LARGE)) expect(new Set(Object.keys(regions).map(fold)).size, country).toBe(Object.keys(regions).length);
  });
});

describe("the place of a visit", () => {
  const SETTINGS = ["PLACES", "PLACE_HEADERS", "DATA_DIR", "NODE_ENV"] as const, before = Object.fromEntries(SETTINGS.map(name => [name, process.env[name]]));
  const set = (settings: Partial<Record<(typeof SETTINGS)[number], string>>) => { for (const name of SETTINGS) { const to = name in settings ? settings[name] : before[name]; if (to === undefined) delete process.env[name]; else (process.env as Record<string, string>)[name] = to; } delete (globalThis as { __frondsightPlaces?: unknown }).__frondsightPlaces; };
  const where = (ip: string, headers: Record<string, string> = {}) => Object.values(placeFor(new Headers(headers), ip)), NOTHING = [null, null, null, null, null];
  const say = vi.spyOn(console, "warn").mockImplementation(() => {}), said = () => say.mock.calls.map(call => call.join(" "));
  beforeEach(() => { vi.useFakeTimers({ toFake: ["performance"] }); say.mockClear(); set({ PLACES: "", PLACE_HEADERS: "" }); });
  afterEach(() => { vi.useRealTimers(); set({}); });
  const minute = () => vi.advanceTimersByTime(60_001);

  it("is only the country, and only from a network in front, as long as nothing is set", () => {
    expect(where("192.0.2.1")).toEqual(NOTHING);
    expect(where("192.0.2.1", { "cf-ipcountry": "SE", "cf-region-code": "M", "cf-ipcity": "Lund", "x-vercel-ip-city": "Lund" })).toEqual(["SE", null, null, null, null]);
    expect([placesSetting(), placeHeaders(), settingsProblem(), openPlaces()]).toEqual(["", null, null, null]);
  });
  it("comes from the file, with the middle of a large city and never the point of the network", () => {
    set({ PLACES: put(writeMmdb(NETWORKS)) });
    expect(where("192.0.2.1")).toEqual(["SE", "Stockholm", "Stockholm", 59.3, 18.1]);
    expect(where("198.51.100.128")).toEqual(["CH", "Zürich", "Zurich", 47.4, 8.5]);
    // 14,000 people: the name is counted, but no point is kept.
    expect(where("2001:db8:47::1")).toEqual(["NO", "Akershus", "Lillestrøm", null, null]);
    for (const ip of ["0.0.0.0", "", "x", "10.0.0.1", "203.0.113.7"]) expect(where(ip), ip).toEqual(NOTHING);
    // A country in the headers of today counts first. The file only adds to it when it means the same country.
    expect(where("192.0.2.1", { "cf-ipcountry": "SE" })).toEqual(["SE", "Stockholm", "Stockholm", 59.3, 18.1]);
    expect(where("192.0.2.1", { "cf-ipcountry": "CA" })).toEqual(["CA", null, null, null, null]);
    expect(where("203.0.113.7", { "x-geo-country": "SE" })).toEqual(["SE", null, null, null, null]);
    // Such headers are free text as long as nobody said who stands in front.
    expect(where("192.0.2.1", { "x-vercel-ip-country": "SE", "x-vercel-ip-city": "Lund", "x-vercel-ip-country-region": "M" })).toEqual(["SE", "Stockholm", "Stockholm", 59.3, 18.1]);
  });
  it("is one place for one city, although the file has it in two ways or under two names", () => {
    set({ PLACES: put(writeMmdb([["192.0.2.0/25", at("SE", "Skåne", "Malmo", 55.59, 13.02)], ["192.0.2.128/25", at("SE", "Skane County", "Malmö (Centrum)", 55.61, 13)]])) });
    expect([where("192.0.2.1"), where("192.0.2.200")]).toEqual([["SE", "Skåne", "Malmö", 55.6, 13], ["SE", "Skåne", "Malmö", 55.6, 13]]);
    set({ PLACES: put(writeMmdb([["192.0.2.0/25", at("KR", "Chungcheongnam-do", "Cheonan-si", 36.8, 127.1)], ["192.0.2.128/25", at("KR", "Chungcheongnam-do", "Cheonan", 36.8, 127.2)]])) });
    expect([where("192.0.2.1"), where("192.0.2.200")]).toEqual([["KR", "Chungcheongnam-do", "Cheonan", 36.8, 127.1], ["KR", "Chungcheongnam-do", "Cheonan", 36.8, 127.1]]);
    set({ PLACES: "", PLACE_HEADERS: "cloudflare" });
    expect(where("192.0.2.1", { "cf-ipcountry": "SE", "cf-region-code": "M", "cf-ipcity": "Malmo" })).toEqual(["SE", "Skåne", "Malmö", 55.6, 13]);
  });
  it("comes from the network in front that the settings name, and the file fills in what it leaves out", () => {
    set({ PLACES: put(writeMmdb(NETWORKS)), PLACE_HEADERS: " Vercel " });
    expect(where("192.0.2.1", { "x-vercel-ip-country": "SE", "x-vercel-ip-country-region": "M", "x-vercel-ip-city": "Malm%C3%B6" })).toEqual(["SE", "Skåne", "Malmö", 55.6, 13]);
    expect(where("192.0.2.1", { "x-vercel-ip-country": "SE" })).toEqual(["SE", "Stockholm", "Stockholm", 59.3, 18.1]);
    expect(where("192.0.2.1", { "x-vercel-ip-country": "SE", "x-vercel-ip-country-region": "AB" })).toEqual(["SE", "Stockholm", "Stockholm", 59.3, 18.1]);
    // The city of the file lies in another region, and the region of the file has nothing to do with the city.
    expect(where("192.0.2.1", { "x-vercel-ip-country": "SE", "x-vercel-ip-country-region": "M" })).toEqual(["SE", "Skåne", null, null, null]);
    expect(where("192.0.2.1", { "x-vercel-ip-country": "SE", "x-vercel-ip-city": "Lund" })).toEqual(["SE", null, "Lund", null, null]);
    expect(where("192.0.2.1", { "x-vercel-ip-country": "CA" })).toEqual(["CA", null, null, null, null]);
    expect(where("192.0.2.1")).toEqual(["SE", "Stockholm", "Stockholm", 59.3, 18.1]);
  });
  it("is not lost over a wrong word in the settings, and somebody is told", () => {
    set({ PLACES: put(writeMmdb(NETWORKS)), PLACE_HEADERS: "constructor" });
    expect(where("192.0.2.1", { "x-vercel-ip-city": "Lund" })).toEqual(["SE", "Stockholm", "Stockholm", 59.3, 18.1]);
    expect(settingsProblem()).toBe('PLACE_HEADERS is "constructor". It can be vercel, cloudflare, cloudfront or bunny. Such headers are not read until then.');
    for (const off of ["off", " None ", "0", "false"]) { set({ PLACES: off }); expect([placesSetting(), where("192.0.2.1")]).toEqual(["", NOTHING]); }
    set({ PLACES: "on" });
    expect([where("192.0.2.1"), fileProblem()]).toEqual([NOTHING, 'The file of places cannot be read. PLACES is "on", and there is no such file. It can be dbip, or the path of an .mmdb file.']);
    set({ PLACES: "DBIP", DATA_DIR: "", NODE_ENV: "production" });
    expect([where("192.0.2.1"), settingsProblem()]).toEqual([NOTHING, "PLACES=dbip needs a folder that is still there after a restart. Set DATA_DIR."]);
  });
  it("comes from a new file within a minute, and the old one goes on until that can be opened", () => {
    const path = put(writeMmdb(NETWORKS), "mine.mmdb"), beside = join(folder, "mine.new"), old = (set({ PLACES: path }), where("192.0.2.1"), openPlaces()!);
    writeFileSync(beside, writeMmdb([["192.0.2.0/24", at("NO", "Oslo", "Oslo", 59.9, 10.7)]]));
    renameSync(beside, path);
    expect(where("192.0.2.1").slice(0, 3)).toEqual(["SE", "Stockholm", "Stockholm"]);
    minute();
    expect(where("192.0.2.1").slice(0, 3)).toEqual(["NO", "Oslo", "Oslo"]);
    expect(() => old.get("192.0.2.1")).toThrow("The places file was closed.");
    // Half of a file, and then none at all.
    writeFileSync(beside, readFileSync(path).subarray(0, 700)); renameSync(beside, path); minute();
    expect(where("192.0.2.1").slice(0, 3)).toEqual(["NO", "Oslo", "Oslo"]);
    expect(fileProblem()).toBe("The file of places cannot be read. The places file is damaged: it is no .mmdb file.");
    rmSync(path); minute();
    expect(where("192.0.2.1").slice(0, 3)).toEqual(["NO", "Oslo", "Oslo"]);
    expect(fileProblem()).toContain("there is no such file");
    writeFileSync(path, writeMmdb(NETWORKS)); minute();
    expect([where("192.0.2.1").slice(0, 3), fileProblem()]).toEqual([["SE", "Stockholm", "Stockholm"], null]);
  });
  it("is left open when a lookup breaks off, and the log says so once, without an address", () => {
    const whole = writeMmdb(NETWORKS), broken = Buffer.from(whole), at = broken.indexOf("Stockholm (Norrmalm)"), path = put(broken);
    // The record of this one network leads out of the file. The others are as they were.
    broken[at - 1] = 0x5f; broken.fill(0xff, at, at + 3); writeFileSync(path, broken);
    set({ PLACES: path });
    for (let i = 0; i < 3; i++) { expect(where("192.0.2.1")).toEqual(NOTHING); expect(where("192.0.2.1", { "cf-ipcountry": "SE" })).toEqual(["SE", null, null, null, null]); expect(where("198.51.100.1").slice(0, 3)).toEqual(["DE", "Baden-Württemberg", "Stuttgart"]); minute(); }
    expect(said()).toEqual([expect.stringMatching(/^\[frondsight\] The file of places cannot be read\. The places file is damaged: /)]);
    expect(said().join()).not.toContain("192.0.2");
    // Closed by somebody, which nobody does.
    set({ PLACES: put(whole) });
    openPlaces()!.close();
    expect(where("192.0.2.1")).toEqual(NOTHING);
    minute();
    expect(where("192.0.2.1").slice(0, 3)).toEqual(["SE", "Stockholm", "Stockholm"]);
  });
  it("never throws, whatever it is given", () => {
    set({ PLACES: put(writeMmdb(NETWORKS)), PLACE_HEADERS: "cloudflare" });
    expect(Object.values(placeFor(null as unknown as Headers, "192.0.2.1"))).toEqual(NOTHING);
    expect(Object.values(placeFor(new Headers(), undefined as unknown as string))).toEqual(NOTHING);
    lookupFailed("not even an error");
    expect(where("192.0.2.1")[0]).toBe("SE");
  });
});
