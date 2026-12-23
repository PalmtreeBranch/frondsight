import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { at, from, makeSite, reset, sql, stop } from "./helpers.ts";
import { NETWORKS, writeMmdb } from "./write-mmdb.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { lookAgain } from "../lib/places/file.ts";

const set = (settings: Record<string, string>) => { vi.unstubAllEnvs(); for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value); lookAgain(); };
beforeEach(async () => { await reset(); set({ PLACES: "", PLACE_HEADERS: "" }); });
afterAll(async () => { vi.unstubAllEnvs(); lookAgain(); await stop(); });
const page = (tz?: string) => ({ n: "$pageview", u: "https://x.se/", ...(tz ? { tz } : {}) });
const rows = async () => (await sql<{ country: string; region: string; city: string; lat: number; lon: number }>("select country, region, city, lat, lon from frondsight.sessions order by started_at")).map(row => Object.values(row));

it("stores where a visit comes from, and never whose address it was", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "places-")), "small.mmdb"); writeFileSync(path, writeMmdb(NETWORKS)); set({ PLACES: path });
  const site = await makeSite(), addresses = ["192.0.2.9", "8.8.8.8", "203.0.113.3", "9.9.9.9"];
  for (const [i, address] of addresses.entries()) await recordBrowserHit(site, page("Asia/Saigon"), from(address), at(`2026-12-01T10:0${i}:00Z`));
  // A city with many people comes with its middle, a small one without, and where the file knows nothing the time zone says the country.
  expect(await rows()).toEqual([["SE", "Stockholm", "Stockholm", 59.3, 18.1], ["US", "California", "Mountain View", null, null], ["SG", null, "Singapore", 1.3, 103.8], ["VN", null, null, null, null]]);
  expect((await sql<{ country: string }>("select country from frondsight.events order by id")).map(row => row.country)).toEqual(["SE", "US", "SG", "VN"]);
  const all = JSON.stringify([await sql("select * from frondsight.sessions"), await sql("select * from frondsight.events")]); expect(addresses.filter(address => all.includes(address))).toEqual([]);
});
it("stores the country alone without a file, also for time zones with an old name", async () => {
  const site = await makeSite();
  for (const [i, tz] of ["Europe/Stockholm", "Asia/Saigon", "Europe/Moscow", "Asia/Calcutta", undefined].entries()) await recordBrowserHit(site, page(tz), from(`5.6.7.${i}`), at(`2026-12-01T10:0${i}:00Z`));
  expect(await rows()).toEqual(["SE", "VN", "RU", "IN", null].map(country => [country, null, null, null, null]));
});
