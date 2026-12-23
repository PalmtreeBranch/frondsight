import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { GET } from "../app/api/v1/reports/[name]/route.ts";
import { createKey } from "../lib/auth/keys.ts";
import type { Site } from "../lib/core/sites.ts";
import { FILTER_KEYS, NO_RIGHT, TOO_MANY } from "../lib/query/filters.ts";
import { narrowedBy } from "../lib/reports/args.ts";
import { reportByName, reports } from "../lib/reports/registry.ts";
import { keyView } from "../lib/share/view.ts";

/** What a program is told about the filters it sent: which are refused and why, and what an answer has to say about them. That the numbers are right is held against a plain count in `filters-pages.test.ts`. */
let site: Site, key: string;
const day = (days: number) => new Date(Date.now() - days * 86_400_000), DAYS = { range: "30d" }, FULL = keyView(["read", "visits", "money"]);
const ask = (name: string, filters: object = {}, more: object = {}) => reportByName(name)!.run(site, { ...(reportByName(name)!.input.properties.range ? DAYS : {}), ...more, filters }) as Promise<any>;
const over = async (name: string, address: string) => { const answer = await GET(new Request(`http://localhost/api/v1/reports/${name}?range=30d${address}`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ name }) }); return [answer.status, await answer.json()] as [number, any]; };
const KIRUNA = { city: "SE:Norrbotten:Kiruna" };

beforeAll(async () => {
  await reset(); site = await makeSite("s1", { single_visits: true, currency: "SEK", account_noun: "company" }); key = await createKey(site.id, "Test", "read");
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, came = { channel: "Email", entry_path: "/", exit_path: "/", pageviews: 1 };
  const account = (id: string, extra: object = {}) => insert("accounts", { site_id: "s1", id, first_seen_at: day(9), created_at: day(9), props: "{}", ...extra });
  await account("a1", { channel: "Email", auto_channel: "Email", landing_path: "/", country: "SE", region: "Norrbotten", device: "Mobile", props: '{"plan":"Pro"}', attributed_by: "visit" }); await account("a2", { props: '{"plan":"Free"}' }); await account("a3");
  // Three visitors, one of them of a1 from Kiruna, one from Stockholm, one from nowhere. The last came twice, and agreed to be known again.
  for (const [n, visitor, who, place] of [[1, "p1", "a1", ["SE", "Norrbotten", "Kiruna"]], [2, "p2", null, ["SE", "Stockholm", "Stockholm"]], [3, "p3", null, [null, null, null]], [4, "p3", null, [null, null, null]]] as [number, string, string | null, (string | null)[]][]) {
    await insert("sessions", { site_id: "s1", id: uuid(n), visitor_id: visitor.padEnd(19, "0"), account_id: who, started_at: day(9 - n), last_at: new Date(+day(9 - n) + 300_000), ...came, country: place[0], region: place[1], city: place[2], device: "Mobile" });
    await insert("events", { site_id: "s1", ts: day(9 - n), name: "$pageview", source: "browser", visitor_id: visitor.padEnd(19, "0"), session_id: uuid(n), account_id: who, path: "/", props: "{}" });
    await insert("events", { site_id: "s1", ts: new Date(+day(9 - n) + 60_000), name: "looked", source: "browser", visitor_id: visitor.padEnd(19, "0"), session_id: uuid(n), account_id: who, path: "/", props: "{}" });
  }
  // a1 pays and has a subscription, and sent a form. a2 pays without a visit that anybody knows of.
  for (const [id, revenue] of [["a1", 100], ["a2", 40]] as const) await insert("events", { site_id: "s1", ts: day(2), name: "invoice_paid", source: "stripe", account_id: id, revenue, currency: "SEK", props: "{}" });
  await insert("subscriptions", { site_id: "s1", id: "sub1", source: "stripe", account_id: "a1", status: "active", currency: "SEK", monthly: 100, started_at: day(8), props: "{}" }); await insert("subscription_changes", { site_id: "s1", subscription_id: "sub1", at: day(8), monthly: 100, how: "start" });
  await insert("leads", { site_id: "s1", id: "l1", at: day(8), source: "browser", kind: "Demo", kind_key: "demo", visitor_id: "p1".padEnd(19, "0"), session_id: uuid(1), account_id: "a1", props: "{}" });
  await insert("events", { site_id: "s1", ts: day(1), name: "report_made", source: "server", account_id: "a2", props: "{}" });
});
afterAll(stop);

describe("a filter that cannot be followed", () => {
  it("is refused when it does not exist, or its value cannot be read", async () => {
    const wrong: [object, string][] = [
      [{ contry: "SE" }, 'There is no filter called "contry". The keys are channel, service,'], [{ "country.is": "SE" }, "There is no filter called"], [{ __proto__: null, constructor: "x" }, 'There is no filter called "constructor"'], [{ "visits.has": "2" }, "There is no filter called"], [{ "reached.has": "paid" }, "There is no filter called"], [{ "account:": "x" }, "There is no filter called"],
      [{ visits: "many" }, "visits wants a whole number from 1 to 1000."], [{ "visits.least": 0 }, "visits.least wants a whole number from 1 to 1000."], [{ visits: ["1", "2.5"] }, "visits wants a whole number"],
      [{ channel: null }, 'channel wants a text, or a list of them. "(none)" stands for those without it.'], [{ channel: { is: "Email" } }, "channel wants a text"], [{ channel: ["Email", 7] }, "channel wants a text"], [{ "account:plan": { a: 1 } }, "account:plan wants a text"],
      [{ country: "Swedn" }, 'There is no country called "Swedn". Write its two letters, such as SE.'], [{ "country.not": ["SE", "Europe"] }, 'There is no country called "Europe"'],
      [{ page: `/${"x".repeat(300)}` }, "A value of page is longer than 300 characters."], [{ page: Array.from({ length: 51 }, (_, i) => `/${i}`) }, "page has 51 values. 50 are the most."],
      [Object.fromEntries([...FILTER_KEYS.slice(0, 11)].map(name => [name, "1"])), TOO_MANY], [["SE"], "filters must be an object"],
    ];
    for (const [filters, text] of wrong) await expect(ask("get_overview", filters), text).rejects.toThrow(text);
    for (const text of ["SE", "[]", "7", "null", "{"]) await expect(reportByName("get_overview")!.run(site, { filters: text }), text).rejects.toThrow("filters must be an object");
  });
  it("is refused with the reason, when this report has nothing to say about it", async () => {
    await expect(ask("get_recurring", { page: "/", country: "SE", "city.not": "SE:Stockholm:Stockholm" })).rejects.toThrow("This report cannot follow city.not and page. An account keeps its source, its first page, country, region and device. It does not keep its other pages and the city.");
    await expect(ask("get_visits", { "region.has": "Stock", country: "SE" })).rejects.toThrow("This report cannot follow region.has. Where visits are shown one by one, a region or a city can be chosen, but not left out or searched.");
    await expect(ask("get_journeys", { event: "looked" }, { unit: "account" })).rejects.toThrow("This report cannot follow event."); expect((await ask("get_journeys", { event: "looked" })).total).toBe(4);
    await expect(ask("get_bots", { country: "SE" })).rejects.toThrow("get_bots knows no filters. Bots are not visitors. Use class and bot."); await expect(ask("list_notes", { country: "SE" })).rejects.toThrow("list_notes knows no filters. A note belongs to a day and not to visitors.");
  });
  it("is refused to a key that may not see customers, when it asks about them", async () => {
    const few = keyView(["read"]);
    for (const filters of [{ reached: "paid" }, { reached: "invoice_paid" }, { "reached.not": "signed_up" }, { "account:plan": "Pro" }, { event: "invoice_paid" }, { "event.has": "invoice" }]) { await expect(narrowedBy(site, { filters }, "visits", few), JSON.stringify(filters)).rejects.toThrow(`This report cannot follow ${Object.keys(filters)[0]}. ${NO_RIGHT}`); await expect(narrowedBy(site, { filters }, "visits", FULL)).resolves.toMatchObject({ any: true }); }
    await expect(narrowedBy(site, { filters: { reached: "looked", "visits.least": 2, channel: "Email" } }, "visits", few)).resolves.toMatchObject({ filters: { reached: "looked", "visits.least": "2", channel: "Email" } });
  });
  it("is no filter when it is empty", async () => {
    const everybody = await ask("get_overview");
    for (const filters of [{ channel: "" }, { channel: [] }, { channel: ["", " "], page: "" }]) expect((await ask("get_overview", filters)).web, JSON.stringify(filters)).toEqual(everybody.web);
    expect(everybody.product).toMatchObject({ created: 3, paying: 2, revenue: 140 }); for (const name of ["filtersFollowedInPart", "nothingFits", "notKnown", "productLeftOut"]) expect(everybody).not.toHaveProperty(name);
  });
});

describe("what an answer says about its filters", () => {
  it("over HTTP every name can be written, and written twice", async () => {
    const visitors = async (address: string) => (await over("get_overview", address))[1].web.visitors;
    expect([await visitors(""), await visitors("&filter.channel="), await visitors("&filter.country=SE&filter.country=NO"), await visitors("&filter.country.not=SE"), await visitors("&filter.account:plan=Pro"), await visitors("&filter.account%3Aplan.not=Pro"), await visitors("&filter.visits.least=2"), await visitors("&filter.reached=paid"), await visitors("&filter.city=Kiruna"), await visitors(`&filters=${encodeURIComponent('{"country":["SE"],"city.not":"Kiruna"}')}`)]).toEqual([3, 3, 2, 1, 1, 0, 1, 1, 1, 1]);
    expect(await over("get_overview", "&filter.contry=SE")).toEqual([400, { error: expect.stringContaining('There is no filter called "contry"') }]);
    expect(await over("get_recurring", "&filter.city=Kiruna")).toEqual([400, { error: expect.stringContaining("This report cannot follow city. An account keeps") }]);
    expect(await over("get_data_status", "&filter.city=Kiruna")).toEqual([400, { error: "get_data_status knows no filters. It is about connections and not about visitors." }]);
  });
  it("the overview tells of the accounts that fit, or why it cannot", async () => {
    expect(await ask("get_overview", { "account:plan": "Pro" })).toMatchObject({ web: { visitors: 1 }, product: { active: 1, created: 1, paying: 1 }, productBefore: { active: 0, created: 0, paying: 0 } }); expect((await ask("get_overview", { "account:plan": "Pro" })).product).not.toHaveProperty("revenue");
    const place = await ask("get_overview", { country: "SE" }); expect(place).toMatchObject({ web: { visitors: 2 }, results: { revenue: 100 }, product: { paying: 1 }, notKnown: "For 2 of 3 companies nobody knows the country, so they are left out." });
    const page = await ask("get_overview", { page: "/" }); expect(page).toMatchObject({ web: { visitors: 3 }, productLeftOut: expect.stringContaining("An account keeps its source"), filtersFollowedInPart: { page: "Customers and revenue are counted only where the visit is still stored." } }); for (const name of ["product", "productBefore", "notKnown"]) expect(page).not.toHaveProperty(name);
  });
  it("names the filter in the way when nothing fits, so that a wrong value is not taken for a zero", async () => {
    const says = async (name: string, filters: object, more: object = {}) => (await ask(name, filters, more)).nothingFits;
    expect(await says("get_overview", { country: "Norway" })).toBe("Without country it is 3 visitors in this period. get_breakdown with by=country gives the values there are.");
    expect(await says("get_breakdown", { channel: "Email", country: "Norway" }, { by: "page" })).toBe("Without country it is 3 visitors in this period. get_breakdown with by=country gives the values there are.");
    expect(await says("get_visits", { "account:plan": "pro" })).toBe("Without account:plan it is 3 visitors in this period. list_accounts gives the properties with their values.");
    expect(await says("get_sources", { reached: "invoice_payed" })).toBe("Without reached it is 3 visitors in this period. list_events gives the names there are."); expect(await says("get_overview", { "visits.least": 3 })).toBe("Without visits.least it is 3 visitors in this period.");
    expect(await says("get_visits", { event: "report_made" })).toBe("report_made comes from your server and belongs to no visit. The filter reached finds everybody who ever did it."); expect(await says("get_overview", { country: "Norway", device: "Phone" })).toBe("Whichever filter is left out, nothing fits the others.");
    expect(await says("list_accounts", { "account:plan": "pro" })).toBe("Without account:plan it is 3 accounts. list_accounts gives the properties with their values."); expect(await says("get_event", { channel: "Podcast" }, { event: "looked" })).toBe("Without channel it is 4 events in this period. get_breakdown with by=channel gives the values there are.");
    expect(await says("get_recurring", { device: "Desktop" })).toBe("Without device it is 3 accounts. get_breakdown with by=device gives the values there are."); expect(await says("run_funnel", { country: "Norway" }, { steps: [{ event: "looked" }, { event: "never" }], counts: "visitor" })).toContain("Without country it is 3 visitors");
    // Somebody fits, only nothing of this kind happened to them. Then no filter is to blame.
    expect(await says("get_revenue", { city: "Stockholm" })).toBeUndefined(); expect(await says("get_overview", { country: "SE" })).toBeUndefined();
  });
  it("says how much money no visit is known of, and only with a filter about a visit", async () => {
    expect(await ask("get_revenue")).not.toHaveProperty("untold"); expect(await ask("get_revenue", { country: "SE" })).toMatchObject({ totals: { revenue: 100 }, untold: 40 }); expect(await ask("get_revenue", { "account:plan": "Free" })).toMatchObject({ totals: { revenue: 40 }, untold: 0 });
  });
  it("lists nobody one by one from a place where few people live, and still tells the totals", async () => {
    const why = "Too few people live there to list anybody one by one. Choose the country, or a larger place.", region = { region: "SE:Norrbotten" };
    expect(await ask("get_event", KIRUNA, { event: "looked" })).toMatchObject({ totals: { count: 1 }, most: null, latest: null, notListed: why }); expect(await ask("get_leads", KIRUNA)).toMatchObject({ totals: { leads: 1 }, latest: null, notListed: why }); expect(await ask("get_revenue", KIRUNA)).toMatchObject({ totals: { revenue: 100 }, latestPayments: null, notListed: why });
    expect(await ask("get_visits", KIRUNA)).toMatchObject({ visits: [], note: expect.stringContaining("Too few people live there") }); expect(await ask("get_live", KIRUNA)).toMatchObject({ people: null, events: null, notListed: expect.stringContaining("Too few people live there") });
    expect(await ask("get_stuck_accounts", KIRUNA, { steps: [{ event: "looked" }, { event: "never" }], step: 1 })).toMatchObject({ total: 1, accounts: null, notListed: why });
    // More than a quarter of a million people live in this part of Sweden, and an account keeps no city.
    for (const filters of [region, { country: "SE" }]) { expect((await ask("list_accounts", filters)).accounts).toMatchObject([{ id: "a1" }]); expect((await ask("get_recurring", filters)).latestChanges).toHaveLength(1); expect(await ask("get_leads", filters)).not.toHaveProperty("notListed"); }
    const out = "Nobody is listed one by one while a region or a city is left out or searched. Choose the one you mean instead."; expect(await ask("list_accounts", { "region.not": "SE:Norrbotten" })).toMatchObject({ total: 2, accounts: null, notListed: out }); expect(await ask("get_recurring", { "region.has": "norr" })).toMatchObject({ totals: { paying: 1 }, latestChanges: null, coming: { next: null }, notListed: out });
    for (const name of ["get_event", "get_leads", "get_revenue", "get_stuck_accounts", "list_accounts", "get_recurring"]) for (const filters of [KIRUNA, { "region.not": "SE:Stockholm" }]) { const text = await ask(name, filters, { event: "looked", steps: [{ event: "looked" }, { event: "never" }], step: 1 }).then(answer => JSON.stringify(answer), String); expect(text, `${name} ${JSON.stringify(filters)}`).not.toMatch(/"a[123]"/); }
  });
  it("and each names what it can follow among its settings", () => {
    for (const { name, input } of reports.filter(report => report.input.properties.filters)) { const text: string = input.properties.filters.description; expect(text, name).toContain("reached is what somebody ever did"); expect(text.length, name).toBeLessThan(1_300); expect(text.includes("city"), name).toBe(!["list_accounts", "get_recurring", "get_retention"].includes(name) || text.includes("Springfield a city")); }
    expect(reportByName("get_recurring")!.input.properties.filters.description).toContain("Names: channel, service, referrer, utm_source, utm_medium, utm_campaign, utm_content, utm_term, entry, host, country, region, device, browser, os, reached, visits, and account:");
    expect(reportByName("get_overview")!.input.properties.filters.description).toContain(`Names: ${FILTER_KEYS.join(", ")}, and account:`);
  });
});
