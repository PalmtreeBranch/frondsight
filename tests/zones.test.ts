import { describe, expect, it } from "vitest";
import { CITIES, zoneChoices } from "../lib/zones.ts";
import { ZONES } from "../lib/places/zones.ts";

const known = Intl.supportedValuesOf("timeZone"), choices = zoneChoices("Europe/Stockholm", known);
/** What the list shows for what somebody typed, by the rule of the Combobox. */
const find = (typed: string, among = choices) => among.filter(({ label, keywords }) => [label, ...keywords].some(term => term.toLocaleLowerCase().includes(typed.trim().toLocaleLowerCase()))).map(({ label }) => label);

describe("the list of time zones", () => {
  it("is found by the city, by a large city near it, by the country and by the name of today", () => {
    for (const [typed, zone] of [["kyiv", "Europe/Kyiv"], ["Kiev", "Europe/Kyiv"], ["ukraine", "Europe/Kyiv"], ["lviv", "Europe/Kyiv"], ["kolkata", "Asia/Kolkata"], ["calcutta", "Asia/Kolkata"], ["India", "Asia/Kolkata"], ["mumbai", "Asia/Kolkata"], ["bangalore", "Asia/Kolkata"], ["ho chi minh", "Asia/Ho Chi Minh"], ["vietnam", "Asia/Ho Chi Minh"], ["nuuk", "America/Nuuk"], ["san francisco", "America/Los Angeles"], ["Malmö", "Europe/Stockholm"], ["sweden", "Europe/Stockholm"], ["münchen", "Europe/Berlin"], ["São Paulo", "America/Sao Paulo"], ["zürich", "Europe/Zurich"], ["los angeles", "America/Los Angeles"], ["America/Los_Angeles", "America/Los Angeles"], ["utc", "UTC"]]) expect(find(typed), typed).toContain(zone);
    expect(find("sweden")).toEqual(["Europe/Stockholm"]); expect(find("atlantis")).toEqual([]);
  });
  it("shows each clock once and sends the name that the browser gave", () => {
    for (const given of [known, [...known, "Europe/Kyiv", "Asia/Kolkata", "Asia/Ho_Chi_Minh"]]) { const all = zoneChoices("UTC", given), labels = all.map(({ label }) => label); expect(new Set(labels).size).toBe(labels.length); expect(new Set(all.map(({ value }) => value)).size).toBe(all.length); expect(labels).toEqual([...labels].sort((a, b) => (a < b ? -1 : 1))); }
    expect(choices.find(({ label }) => label === "Asia/Kolkata")!.value).toBe(known.includes("Asia/Calcutta") ? "Asia/Calcutta" : "Asia/Kolkata"); expect(choices.length).toBeGreaterThan(400);
  });
  it("keeps the one that is set, by whatever name", () => {
    for (const set of ["Europe/Kyiv", "Europe/Kiev", "Asia/Kolkata", "Asia/Calcutta", "Moon/Tranquillity", "UTC"]) expect(zoneChoices(set, known).filter(({ value }) => value === set), set).toHaveLength(1);
    expect(find("kyiv", zoneChoices("Europe/Kyiv", known))).toEqual(["Europe/Kyiv"]); expect(zoneChoices("", known).some(({ value }) => !value)).toBe(false);
  });
  it("names only time zones that there are, and no city twice", () => {
    const real = new Set(Object.values(ZONES).flatMap(names => names.split(" "))), cities = Object.values(CITIES).flatMap(names => names.split(", "));
    for (const zone of Object.keys(CITIES)) expect(real.has(zone), zone).toBe(true); expect(new Set(cities).size).toBe(cities.length); for (const city of cities) expect(city).toMatch(/^\p{Lu}[\p{L} ]+$/u);
  });
});
