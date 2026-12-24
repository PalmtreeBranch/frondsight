import { globSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { at, from, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { NETWORKS, writeMmdb } from "./write-mmdb.ts";
import { PlacesCredit } from "../components/app/places-credit";
import { flagOf, valueLabel } from "../lib/labels.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { placesShown } from "../lib/places/credit.ts";
import { lookAgain } from "../lib/places/file.ts";
import { readFilters, type Filters } from "../lib/query/filters.ts";
import { liveNow } from "../lib/query/live.ts";
import { isBreakdownKey, breakdown } from "../lib/query/web.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { memberView } from "../lib/share/view.ts";

const signedIn = vi.hoisted(() => ({ id: "" }));
vi.mock("../lib/auth/session.ts", () => ({ currentMember: async () => ({ id: signedIn.id, role: "viewer" }) }));
const { GET: table } = await import("../app/api/app/[site]/export/route.ts");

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

it("lists regions and cities with where they lie, and narrows a report to them", async () => {
  const site = await makeSite(), now = Date.now(), range = { from: new Date(now - 86_400_000), to: new Date(now + 60_000) } as Parameters<typeof breakdown>[1];
  const places: [string, string | null, string | null][] = [["SE", "Stockholm", "Stockholm"], ["SE", "Stockholm", "Solna"], ["US", "Illinois", "Springfield"], ["US", "Missouri", "Springfield"], ["SG", null, "Singapore"], ["VN", null, null]];
  for (const [i, [country, region, city]] of places.entries()) await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, country, region, city, entry_path, exit_path) values (gen_random_uuid(), $1, $2, now() - interval '1 minute', now(), $3, $4, $5, '/', '/')", [site.id, `v${i}`, country, region, city]);
  const list = async (by: string, filters: Filters = {}) => { if (!isBreakdownKey(by)) throw new Error(by); return Object.fromEntries((await breakdown(site, range, by, filters)).map(row => [row.value, row.visitors])); };
  expect(await list("region")).toEqual({ "(none)": 2, "SE:Stockholm": 2, "US:Illinois": 1, "US:Missouri": 1 });
  expect(await list("city")).toEqual({ "(none)": 1, "SE:Stockholm:Stockholm": 1, "SE:Stockholm:Solna": 1, "US:Illinois:Springfield": 1, "US:Missouri:Springfield": 1, "SG::Singapore": 1 });
  expect(await list("city", readFilters(new URLSearchParams("region=SE:Stockholm")))).toEqual({ "SE:Stockholm:Stockholm": 1, "SE:Stockholm:Solna": 1 });
  expect(await list("region", readFilters(new URLSearchParams("city.has=springfield")))).toEqual({ "US:Illinois": 1, "US:Missouri": 1 });
  expect(await list("country", readFilters(new URLSearchParams("city=SG::Singapore")))).toEqual({ SG: 1 });
  expect(await list("country", readFilters(new URLSearchParams("region.not=SE:Stockholm")))).toEqual({ US: 2, SG: 1, VN: 1 });
  expect([valueLabel("city", "US:Illinois:Springfield"), valueLabel("city", "SG::Singapore"), valueLabel("region", "SE:Stockholm"), valueLabel("city", "SE:Stockholm:Stockholm"), valueLabel("region", "(none)")]).toEqual(["Springfield, Illinois, United States", "Singapore", "Stockholm, Sweden", "Stockholm, Sweden", "Unknown region"]);
  expect([flagOf("city", "SE:Stockholm:Solna"), flagOf("country", "SE"), flagOf("device", "SE"), flagOf("region", "(none)")]).toEqual(["\u{1f1f8}\u{1f1ea}", "\u{1f1f8}\u{1f1ea}", "", ""]);
  // Of a city with many people single visits may be seen. Of a small one, and of whatever a word finds, there are only sums.
  const live = async (query: string) => { const now = await liveNow(site, memberView("admin"), { filters: readFilters(new URLSearchParams(query)) }); return [now.visitors, now.people?.length ?? null, now.events && "events"]; };
  expect(await live("")).toEqual([6, 6, "events"]); expect(await live("city=SE:Stockholm:Stockholm")).toEqual([1, 1, "events"]); expect(await live("country=US")).toEqual([2, 2, "events"]);
  for (const query of ["city=SE:Stockholm:Solna&city=SE:Stockholm:Nowhere", "city.has=spring", "region.not=SE:Stockholm", "city=(none)"]) expect((await live(query)).slice(1), query).toEqual([null, null]);
});
it("offers them only where places are known, with the credit that the file asks for", async () => {
  expect(await placesShown()).toBeNull(); set({ PLACE_HEADERS: "vercel" }); expect(await placesShown()).toEqual([]);
  const path = join(mkdtempSync(join(tmpdir(), "places-")), "small.mmdb"); writeFileSync(path, writeMmdb(NETWORKS)); set({ PLACES: path }); expect(await placesShown()).toEqual(expect.any(Array));
});
it("names the file below every list of places, and says nothing below another one", async () => {
  const below = async (props: Parameters<typeof PlacesCredit>[0]) => renderToStaticMarkup(await PlacesCredit(props)), link = '<a class="link" href="https://db-ip.com" target="_blank" rel="noreferrer">IP Geolocation by DB-IP</a>';
  for (const by of ["country", "city"]) expect(await below({ by }), by).toBe("");
  // The company in front of the server says the places here, and wants no credit.
  set({ PLACE_HEADERS: "vercel" }); expect(await below({ by: "country" })).toBe(""); expect(await below({ by: "city" })).toMatch(/estimated from the network of a visitor\.<\/span><\/p>$/);
  const path = join(mkdtempSync(join(tmpdir(), "places-")), "small.mmdb"); writeFileSync(path, writeMmdb(NETWORKS)); set({ PLACES: path });
  const said = (html: string) => html.replace(/class="[^"]*link[^"]*"/, 'class="link"');
  for (const by of ["region", "city", undefined]) { const html = said(await below({ by })); expect(html, by).toContain(link); expect(html, by).toContain("estimated"); }
  // A country is no estimate worth a word, but it comes out of the file as well.
  const countries = said(await below({ by: "country" })); expect(countries).toContain(link); expect(countries).not.toContain("estimated");
  expect(said(await below({ short: true })).trim()).toBe(link);
  for (const by of ["channel", "page", "device", "prop:country", "account:city", "sub:region", "plan"]) expect(await below({ by }), by).toBe("");
});
it("is on every page of the app with a list that can be by country, or with a timeline", () => {
  const pages = globSync("{app,components}/**/*.tsx").filter(file => /\b(SOURCE_BY|SPLITS)\b|\bsplitsOf\(|<Timeline\b|<LiveView\b|key: "region"/.test(readFileSync(file, "utf8")));
  expect(pages.length).toBeGreaterThanOrEqual(9);
  // The last one only says "which city it was", and names none.
  expect(pages.filter(file => !readFileSync(file, "utf8").includes("<PlacesCredit"))).toEqual(["components/app/seen-before.tsx"]);
});
it("says where they are from in every answer and table that names one, and in no other", async () => {
  const site = await makeSite("s1", { timezone: "UTC" }), credit = "IP Geolocation by DB-IP (https://db-ip.com)"; signedIn.id = (await makeMember("viewer@example.com", "viewer")).id;
  const ask = async (name: string, args = {}) => ((await reportByName(name)!.run(site, args as never)) as { places_from?: string[] }).places_from;
  const heading = async (by: string) => (await (await table(new Request(`http://localhost/api/app/s1/export?report=breakdown&by=${by}`), { params: Promise.resolve({ site: "s1" }) })).text()).replace(/^\uFEFF/, "").split(/\r?\n/)[0];
  const id = async () => (await sql<{ id: string }>("select id from frondsight.sessions limit 1"))[0].id, funnel = { steps: [{ page: "/" }, { page: "/pricing" }], counts: "visitor" };
  await recordBrowserHit(site, page("Europe/Stockholm"), from("192.0.2.9"));
  // Without a file only the time zone said anything, and it wants no credit.
  for (const [name, args] of [["get_live"], ["get_visits"], ["get_visit", { visit_id: await id() }], ["get_breakdown", { by: "city" }], ["run_funnel", { ...funnel, by: "city" }]] as [string, object?][]) expect(await ask(name, args), name).toBeUndefined();
  expect(await heading("city")).toMatch(/^City,Visitors,/);
  const path = join(mkdtempSync(join(tmpdir(), "places-")), "small.mmdb"); writeFileSync(path, writeMmdb(NETWORKS)); set({ PLACES: path });
  for (const [name, args] of [["get_live"], ["get_visits"], ["get_visit", { visit_id: await id() }], ["get_breakdown", { by: "city" }], ["get_breakdown", { by: "region" }], ["run_funnel", { ...funnel, by: "city" }], ["run_funnel", { ...funnel, by: "region" }]] as [string, object?][]) expect(await ask(name, args), name).toEqual([credit]);
  for (const [name, args] of [["get_breakdown", { by: "page" }], ["get_overview"], ["get_visits", { filters: { page: "/nowhere" } }], ["run_funnel", funnel], ["run_funnel", { ...funnel, by: "channel" }]] as [string, object?][]) expect(await ask(name, args), name).toBeUndefined();
  expect(await heading("city")).toMatch(`"City, ${credit}",Visitors,`); expect(await heading("region")).toMatch(`"Region, ${credit}",Visitors,`); expect(await heading("page")).toMatch(/^Page,Visitors,/);
});
