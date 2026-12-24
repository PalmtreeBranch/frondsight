import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { insert, makeMember, reset, sql, stop } from "./helpers.ts";
import { threeVisitors } from "./three.ts";
import { NETWORKS, writeMmdb } from "./write-mmdb.ts";
import Accounts from "../app/[site]/accounts/page.tsx";
import Bots from "../app/[site]/bots/page.tsx";
import OneEvent from "../app/[site]/events/[name]/page.tsx";
import Events from "../app/[site]/events/page.tsx";
import OneFunnel from "../app/[site]/funnels/[id]/page.tsx";
import NewFunnel from "../app/[site]/funnels/new/page.tsx";
import Funnels from "../app/[site]/funnels/page.tsx";
import Journeys from "../app/[site]/journeys/page.tsx";
import Leads from "../app/[site]/leads/page.tsx";
import Overview from "../app/[site]/page.tsx";
import Retention from "../app/[site]/retention/page.tsx";
import Buyers from "../app/[site]/buyers/page.tsx";
import Revenue from "../app/[site]/revenue/page.tsx";
import Sources from "../app/[site]/sources/page.tsx";
import Visits from "../app/[site]/visits/page.tsx";
import { GET as TABLE } from "../app/api/app/[site]/export/route.ts";
import { GET as VALUES } from "../app/api/app/[site]/values/route.ts";
import type { Site } from "../lib/core/sites.ts";
import { lookAgain } from "../lib/places/file.ts";
import { reportByName } from "../lib/reports/registry.ts";

/** The file of places is free as long as its name stands wherever one is shown, and a city is a guess. A filter names places on every page, and so does the menu that offers them. */
const page: { bar?: any } = {};
vi.mock("../components/app/filter-bar.tsx", async real => ({ ...(await real<object>()), FilterBar: (props: object) => { page.bar = props; return null; } }));
const { FilterBar } = await vi.importActual<typeof import("../components/app/filter-bar.tsx")>("../components/app/filter-bar.tsx");
const PAGES = { accounts: Accounts, bots: Bots, buyers: Buyers, events: Events, "events/[name]": OneEvent, funnels: Funnels, "funnels/[id]": OneFunnel, "funnels/new": NewFunnel, journeys: Journeys, leads: Leads, retention: Retention, revenue: Revenue, sources: Sources, visits: Visits };

const file = join(mkdtempSync(join(tmpdir(), "places-")), "small.mmdb"), LINK = "https://db-ip.com", GUESS = "Regions and cities are estimated from the network of a visitor.", CREDIT = "IP Geolocation by DB-IP (https://db-ip.com)";
const set = (settings: Record<string, string>) => { vi.unstubAllEnvs(); for (const [name, value] of Object.entries({ PLACES: "", PLACE_HEADERS: "", ...settings })) vi.stubEnv(name, value); lookAgain(); };
let me: Browser, site: Site, funnel: string;
beforeAll(async () => {
  writeFileSync(file, writeMmdb(NETWORKS)); await reset(); site = await threeVisitors(); me = await signedIn(await makeMember());
  await insert("funnels", { site_id: "s1", name: "Start", steps: JSON.stringify([{ event: "looked" }, { event: "report_made" }]) }); funnel = (await sql<{ id: string }>("select id from frondsight.funnels"))[0].id;
});
beforeEach(() => set({ PLACES: file }));
afterAll(async () => { vi.unstubAllEnvs(); lookAgain(); await stop(); });

const times = (html: string, words: string) => html.split(words).length - 1;
/** How often the filters of a page say that places are a guess, and how often they name the file. */
const told = async (name: keyof typeof PAGES, query: Record<string, string>): Promise<[guess: number, link: number]> => {
  page.bar = undefined; await me.show(PAGES[name], { site: "s1", name: "looked", id: funnel }, query);
  const html = renderToStaticMarkup(createElement(FilterBar, { ...page.bar, address: { search: new URLSearchParams(query), set() {} } })); expect(html, name).toContain('aria-label="Filters"');
  return [times(html, GUESS), times(html, LINK)];
};
const list = async (name: keyof typeof PAGES, query: Record<string, string>) => { const html: string = await me.show(PAGES[name], { site: "s1" }, query); return [times(html, GUESS), times(html, LINK)]; };

describe("a page that is narrowed to a place", () => {
  it("says that regions and cities are a guess, and names the file they are out of", async () => {
    for (const name of Object.keys(PAGES) as (keyof typeof PAGES)[]) if (name !== "bots" && name !== "funnels/new") {
      expect(await told(name, { region: "SE:Norrbotten" }), name).toEqual([1, 1]); expect(await told(name, { "country.not": "NO" }), name).toEqual([0, 1]); expect(await told(name, { channel: "Email" }), name).toEqual([0, 0]);
    }
    expect(await told("revenue", { view: "recurring", region: "SE:Norrbotten" })).toEqual([1, 1]); expect(await told("sources", { "city.has": "kiruna", country: "SE" })).toEqual([1, 1]);
  });
  it("says nothing of a filter that it does not follow", async () => {
    for (const name of ["bots", "funnels/new"] as const) expect(await told(name, { region: "SE:Norrbotten" }), name).toEqual([0, 0]);
    expect(await told("accounts", { city: "SE:Norrbotten:Kiruna" })).toEqual([0, 0]);
    // What a country is there says Google.
    expect(await told("sources", { view: "search", country: "SE" })).toEqual([0, 0]);
  });
  it("says it once on the overview, which has it below its lists", async () => {
    for (const query of [{}, { country: "SE" }, { city: "SE:Norrbotten:Kiruna" }] as Record<string, string>[]) { const html: string = await me.show(Overview, { site: "s1" }, query); expect([times(html, GUESS), times(html, LINK)]).toEqual([1, 1]); expect(page.bar.places).toBeNull(); }
  });
  it("names no file where there is none", async () => {
    set({ PLACE_HEADERS: "vercel" }); expect(await told("sources", { region: "SE:Norrbotten" })).toEqual([1, 0]); expect(await told("sources", { country: "SE" })).toEqual([0, 0]);
    set({}); expect(await told("sources", { region: "SE:Norrbotten" })).toEqual([0, 0]);
  });
});

it("a list by place names the file, and no other list", async () => {
  for (const [name, setting, query] of [["sources", "by", {}], ["leads", "by", {}], ["revenue", "by", { view: "payments" }], ["revenue", "split", { view: "recurring" }]] as ["sources" | "leads" | "revenue", string, object][]) {
    for (const by of ["region", "city"]) expect(await list(name, { ...query, [setting]: by }), `${name} by ${by}`).toEqual([1, 1]);
    expect(await list(name, { ...query, [setting]: "country" }), name).toEqual([0, 1]); expect(await list(name, { ...query, [setting]: "channel" }), name).toEqual([0, 0]);
  }
  // Behind a number of such a list stand accounts, and above them the place.
  for (const [by, row, said] of [["city", "SE:Norrbotten:Kiruna", [1, 1]], ["country", "SE", [0, 1]], ["channel", "Email", [0, 0]]] as const) expect(await list("accounts", { new: "signed_up", by, row }), by).toEqual(said);
});

it("so does a table by place in its first line, and an answer to a program", async () => {
  const line = async (report: string, asked: string) => (await (await me.ask(TABLE, `/api/app/s1/export?report=${report}&${asked}`, { site: "s1" })).text()).replace(/^\uFEFF/, "").split("\r\n")[0];
  for (const [table, setting] of [["breakdown", "by"], ["sources", "by"], ["leads", "by"], ["revenue", "by"], ["recurring", "split"]]) {
    expect(await line(table, `${setting}=region`), table).toMatch(`"Region, ${CREDIT}",`); expect(await line(table, `${setting}=city`), table).toMatch(`"City, ${CREDIT}",`);
    for (const by of ["country", "channel", "whole_link"]) expect(await line(table, `${setting}=${by}`), table).not.toContain(LINK);
  }
  for (const name of ["get_breakdown", "get_sources", "get_leads", "get_revenue", "get_recurring"]) {
    const ask = async (by: string) => { const { note, places_from } = await reportByName(name)!.run(site, { by, range: "30d" }) as Record<string, unknown>; return [note, places_from]; };
    for (const by of ["region", "city"]) expect(await ask(by), name).toEqual(["Estimated from the visitor's network.", [CREDIT]]); expect(await ask("channel"), name).toEqual([undefined, undefined]);
  }
});

it("the menu says it below the places it offers", async () => {
  const places = async (by: string) => (await (await me.ask(VALUES, `/api/app/s1/values?by=${by}`, { site: "s1" })).json()).places, credits = [{ text: "IP Geolocation by DB-IP", href: LINK }];
  for (const by of ["region", "city"]) expect(await places(by), by).toEqual({ sure: expect.stringContaining("two of three cities are wrong"), credits });
  expect(await places("country")).toEqual({ sure: null, credits }); for (const by of ["device", "entry", "account:plan"]) expect(await places(by), by).toBeUndefined();
  set({}); for (const by of ["region", "country"]) expect(await places(by), by).toBeUndefined();
});

it("a program is told as well", async () => {
  const ask = async (name: string, filters: object) => { const report = reportByName(name)!, { filtersEstimated, places_from } = await report.run(site, { ...(report.input.properties.range ? { range: "30d" } : {}), filters }) as Record<string, unknown>; return [filtersEstimated, places_from]; };
  const guess = expect.stringContaining("two of three cities are wrong");
  for (const name of ["get_overview", "get_live", "get_live_history", "get_sources", "get_retention", "get_journeys", "list_accounts"]) {
    expect(await ask(name, { region: "SE:Norrbotten" }), name).toEqual([guess, [CREDIT]]); expect(await ask(name, { channel: "Email" }), name).toEqual([undefined, undefined]);
  }
  expect((await ask("get_overview", { country: "SE" }))[0]).toBeUndefined();
  set({ PLACE_HEADERS: "vercel" }); expect(await ask("get_overview", { "city.not": "Kiruna" })).toEqual([guess, undefined]); set({}); expect(await ask("get_overview", { city: "Kiruna" })).toEqual([undefined, undefined]);
});
