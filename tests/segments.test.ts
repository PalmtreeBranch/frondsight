import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { POST } from "../app/api/v1/changes/[name]/route.ts";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { threeVisitors } from "./three.ts";
import { createKey } from "../lib/auth/keys.ts";
import type { Site } from "../lib/core/sites.ts";
import { filtersFor, testsOf, together, type FilterKey, type Filters } from "../lib/query/filters.ts";
import { segmentChanges, listSegments } from "../lib/reports/segments.ts";
import { reportByName } from "../lib/reports/registry.ts";
import { addSegment, changeSegment, deleteSegment, filtersIn, MOST_SEGMENTS, moveSegment, segmentNamed, segmentsOf, usedBy } from "../lib/segments.ts";
import { keyView } from "../lib/share/view.ts";

let site: Site, off = () => {};
const ALL = { accounts: true, member: null }, FEW = { accounts: false, member: null }, GONE = "00000000-0000-4000-8000-000000000000";
beforeEach(async () => { off(); off = () => {}; await reset(); site = await makeSite("s1"); });
afterAll(async () => { off(); await stop(); });
const add = (name: string, filters: object = { country: ["SE", "NO"] }, more: object = {}) => addSegment(site, ALL, { name, filters, ...more }), names = async () => (await segmentsOf("s1")).map(({ name }) => name);

describe("a segment", () => {
  it("keeps cleaned filters under a name, in the order in which they were added", async () => {
    const { id } = await add("  The \n Nordics ", { country: ["sweden", "NO", "sweden"], "page.has": "/blog", nothing: "x", "~device": "Mobile", range: "7d" });
    await add("Phones", { device: "mobile" });
    expect(await segmentsOf("s1")).toEqual([{ id, name: "The Nordics", filters: { country: ["SE", "NO"], "page.has": "/blog" } }, { id: expect.any(String), name: "Phones", filters: { device: "Mobile" } }]);
    expect(await segmentNamed("s1", " the nordics ")).toMatchObject({ id }); expect(await segmentNamed("s1", id.toUpperCase())).toMatchObject({ id });
    // Of another site it is as unknown as one that never was.
    await makeSite("s2"); for (const given of [id, "The Nordics", GONE, "", "x".repeat(10_000), "\0"]) expect(await segmentNamed("s2", given), given.slice(0, 40)).toBeNull();
    expect(await usedBy("s1", id)).toEqual([]);
  });
  it("needs a name of its own, in words, and at least one filter", async () => {
    await add("Nordics");
    for (const [name, filters, why] of [["", {}, "Give the segment a name."], [" \u200b\n ", {}, "Give the segment a name."], ["x".repeat(61), {}, "at most 60 characters"], [GONE, { device: "Mobile" }, "a name in words"], ["NORDICS", { device: "Mobile" }, "There is a segment called “Nordics” already."], ["New", {}, "Choose a filter first."], ["New", { nothing: 1, country: "" }, "Choose a filter first."], ["New", null, "Choose a filter first."], ["New", ["country"], "Choose a filter first."],
      ["New", Object.fromEntries(["channel", "service", "referrer", "utm_source", "utm_medium", "utm_campaign", "entry", "exit", "host", "country", "device"].map(key => [key, "x"])), "Ten filters are the most."], ["New", { "page.has": Array.from({ length: 50 }, (_, n) => `${n} ${"x".repeat(290)}`), "entry.has": Array.from({ length: 50 }, (_, n) => `${n} ${"y".repeat(290)}`) }, "too many values"]] as [string, object, string][])
      await expect(add(name, filters), why).rejects.toThrow(why);
    // Half a letter is no text that Postgres takes, and a program can send one.
    const { id } = await add("Half", { "page.has": `${"a".repeat(299)}\u{1f600}`, "entry.has": "\udc00x" }); expect(await segmentNamed("s1", id)).toMatchObject({ filters: { "page.has": "a".repeat(299), "entry.has": "\ufffdx" } }); await deleteSegment("s1", id);
    // Sixty signs that take two places each are sixty.
    await add("🇸🇪".repeat(30)); expect(await names()).toEqual(["Nordics", "🇸🇪".repeat(30)]);
  });
  it("is renamed and changed, and keeps what is not named", async () => {
    const { id } = await add("Nordics"), other = await add("Phones", { device: "Mobile" });
    expect(await changeSegment(site, ALL, id, { name: "North" })).toEqual({ id, name: "North", filters: { country: ["SE", "NO"] } });
    expect(await changeSegment(site, ALL, id, { name: "NORTH", filters: { country: "FI" } })).toEqual({ id, name: "NORTH", filters: { country: "FI" } });
    await expect(changeSegment(site, ALL, id, { name: "phones" })).rejects.toThrow("There is a segment called “Phones” already."); await expect(changeSegment(site, ALL, id, { filters: {} })).rejects.toThrow("Choose a filter first.");
    for (const gone of [GONE, "x", null, undefined, {}]) await expect(changeSegment(site, ALL, gone, { name: "New" })).rejects.toThrow("This segment was deleted.");
    await makeSite("s2"); await expect(changeSegment({ id: "s2", account_noun: "account" }, ALL, other.id, { name: "Taken" })).rejects.toThrow("This segment was deleted."); expect(await deleteSegment("s2", other.id)).toBe(false); await expect(moveSegment("s2", other.id, -1)).rejects.toThrow("This segment was deleted.");
    expect(await deleteSegment("s1", id)).toBe(true); expect(await deleteSegment("s1", id)).toBe(false); expect(await names()).toEqual(["Phones"]);
  });
  it("moves one place at a time, and stops at the ends", async () => {
    const ids = await ["A", "B", "C"].reduce(async (all, name) => [...await all, (await add(name)).id], Promise.resolve([] as string[]));
    await moveSegment("s1", ids[2], -1); expect(await names()).toEqual(["A", "C", "B"]); await moveSegment("s1", ids[2], -1); await moveSegment("s1", ids[2], -1); expect(await names()).toEqual(["C", "A", "B"]);
    await moveSegment("s1", ids[1], 1); expect(await names()).toEqual(["C", "A", "B"]); await Promise.all([moveSegment("s1", ids[0], 1), moveSegment("s1", ids[2], 1)]); expect((await names()).sort()).toEqual(["A", "B", "C"]);
    await deleteSegment("s1", ids[0]); await add("D"); expect((await names()).at(-1)).toBe("D");
  });
  it("is added once when two do it at the same time, and never more than there is room for", async () => {
    const twice = await Promise.allSettled([add("Same"), add("same")]); expect(twice.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    await sql("insert into frondsight.segments (site_id, name, filters) select 's1', 'N' || n, '{\"country\":\"SE\"}' from generate_series(1, $1) n", [MOST_SEGMENTS - 2]);
    const last = await Promise.allSettled([add("One"), add("Two"), add("Three")]); expect(last.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    await expect(add("More")).rejects.toThrow("This site has 100 segments. Delete one first.");
  });
  it("has room in a workspace of the service, and less of it in a trial", async () => {
    off = hostedOn(); const workspace = await workspaceIn("trial"), here = await makeSite("t1", { workspace_id: workspace });
    await sql("insert into frondsight.segments (site_id, name, filters) select 't1', 'N' || n, '{\"country\":\"SE\"}' from generate_series(1, 49) n"); const one = (name: string) => addSegment(here, ALL, { name, filters: { country: "SE" } });
    await one("Last"); await expect(one("More")).rejects.toThrow("During the trial a workspace has room for 50 segments.");
  });
  it("can be about customers only when whoever makes it may see those", async () => {
    for (const filters of [{ "account:plan": "pro" }, { reached: "paid" }]) { await expect(addSegment(site, FEW, { name: "Paying", filters })).rejects.toThrow("Only people who may see customers can use this."); }
    const { id } = await addSegment(site, FEW, { name: "North", filters: { country: "SE" } }); await expect(changeSegment(site, FEW, id, { filters: { reached: "paid" } })).rejects.toThrow("Only people who may see customers can use this.");
  });
  it("forgets a filter that no longer exists instead of failing", async () => {
    await sql(`insert into frondsight.segments (site_id, name, filters) values ('s1', 'Old', '{"country":"SE","gone":"x","visits":"many"}'), ('s1', 'Empty', '{}'), ('s1', 'Odd', '["country"]')`);
    expect((await segmentsOf("s1")).map(({ filters }) => filters).filter(filters => Object.keys(filters).length)).toEqual([{ country: "SE" }]);
  });
});

describe("a segment with more on top of it", () => {
  const called = (key: FilterKey) => key, both = (segment: Filters, above: Filters) => together(segment, above, called);
  it("is made into one, as far as that says the same", () => {
    expect(both({ country: ["SE", "NO", "DK"], device: "Mobile" }, { country: ["NO", "FI", "DK"], channel: "Email" })).toEqual({ filters: { channel: "Email", country: ["NO", "DK"], device: "Mobile" }, why: null });
    expect(both({ "country.not": "SE", "visits.least": "2", "visits.most": "9" }, { "country.not": ["SE", "NO"], "visits.least": "5", "visits.most": "20" })).toEqual({ filters: { "country.not": ["SE", "NO"], "visits.least": "5", "visits.most": "9" }, why: null });
    expect(both({ page: ["/a", "/b"] }, { page: ["/b", "/a"], "page.has": "x" }).filters).toEqual({ page: ["/b", "/a"], "page.has": "x" });
    // What a visit can have two of, and what is not said by its letters alone.
    for (const [segment, above] of [[{ page: "/a" }, { page: "/b" }], [{ event: "a" }, { event: "b" }], [{ reached: "paid" }, { reached: "signed_up" }], [{ entry: "/blog/*" }, { entry: "/blog/a" }], [{ "channel.has": "a" }, { "channel.has": "b" }], [{ city: "Paris" }, { city: "FR:Paris:Paris" }], [{ utm_campaign: "120000199" }, { utm_campaign: "Spring" }], [{ country: "SE" }, { country: "NO" }]] as [Filters, Filters][]) expect(both(segment, above), JSON.stringify(segment)).toEqual({ filters: null, why: expect.stringMatching(/^“\w+” is in the segment and on top of it, and the two do not make one filter\. Take one of them away first\.$/) });
    expect(both(Object.fromEntries(["channel", "referrer", "utm_source", "utm_medium", "entry", "exit"].map(key => [key, "x"])), Object.fromEntries(["host", "country", "device", "browser", "os"].map(key => [key, "x"]))).why).toBe("Ten filters are the most. Take one away first.");
  });
  it("is saved as a new one", async () => {
    const { id } = await add("Nordics"); await add("Nordics on a phone", { device: "Mobile" }, { on: id }); expect((await segmentsOf("s1"))[1].filters).toEqual({ country: ["SE", "NO"], device: "Mobile" });
    await expect(add("Nobody", { country: "FI" }, { on: id })).rejects.toThrow("“Country” is in the segment and on top of it"); await expect(add("Lost", { device: "Mobile" }, { on: GONE })).rejects.toThrow("This segment was deleted.");
  });
  it("has ten filters of its own, and room for ten others", () => {
    const many = Object.fromEntries(["channel", "service", "referrer", "utm_source", "utm_medium", "utm_campaign", "entry", "exit", "host", "country", "region"].map(key => [key, "x"])), { filters, left } = filtersFor("visits", ALL, many, many);
    expect(testsOf(filters)).toHaveLength(20); expect(left.map(({ key, segment }) => [key, segment])).toEqual([["region", undefined], ["region", true]]);
  });
  it("cannot be written into an address or a question", () => {
    for (const input of [new URLSearchParams("~country=SE&country=NO"), { "~country": "SE", country: "NO" }]) expect(filtersFor("visits", ALL, input).filters).toEqual({ country: "NO" });
  });
  it("leaves out what a page cannot follow, and what is not for everybody, with the reason", () => {
    const { filters, left, noRight } = filtersFor("accounts", FEW, { device: "Mobile" }, { city: "SE:Stockholm:Stockholm", "account:plan": "pro", country: "SE" });
    expect(testsOf(filters).map(({ key, segment }) => [key, segment])).toEqual([["device", undefined], ["country", true]]); expect(noRight).toBe(true);
    expect(left).toEqual([{ name: "~city", key: "city", segment: true, why: expect.stringContaining("does not keep") }, { name: "~account:plan", key: "account:plan", segment: true, why: "Only people who may see customers can use this." }]);
  });
});

describe("the reports for programs", () => {
  const ask = (name: string, args: object = {}): Promise<any> => reportByName(name)!.run(site, args), change = (name: string, args: object, dry = false): Promise<any> => segmentChanges.find(item => item.name === name)!.run(site, args as Record<string, unknown>, { kind: "key", id: "k", name: "Key" }, { dry });
  it("take one by its name or its id, and say which it was", async () => {
    await reset(); site = await threeVisitors(); const { id } = await add("North", { country: "SE" }), alone = await ask("get_overview", { range: "30d", filters: { country: "SE" } }), plain = await ask("get_overview", { range: "30d" });
    for (const segment of ["north", id]) { const told = await ask("get_overview", { range: "30d", segment }); expect(told.segment).toBe("North"); expect([told.web, told.results, told.product]).toEqual([alone.web, alone.results, alone.product]); }
    expect(alone.web.visitors).toBeLessThan(plain.web.visitors); await expect(ask("get_overview", { range: "30d", segment: "" })).rejects.toThrow("segment is empty.");
    const nobody = await ask("get_overview", { range: "30d", segment: "North", filters: { country: "NO" } }); expect(nobody.web.visitors).toBe(0); expect(nobody.nothingFits).toMatch(/^Without (country|the segment) it is \d+ visitors in this period\./);
    for (const segment of ["South", GONE, 7]) await expect(ask("get_overview", { segment })).rejects.toThrow("There is no segment called"); await expect(ask("get_overview", { segment: {} })).rejects.toThrow("segment must be a text."); await expect(ask("get_data_status", { segment: "North" })).rejects.toThrow("get_data_status knows no filters.");
  });
  it("refuse what they cannot follow, and say that it is in the segment", async () => {
    await add("Stockholm", { city: "SE:Stockholm:Stockholm" }); await expect(ask("list_accounts", { segment: "Stockholm" })).rejects.toThrow("This report cannot follow city of the segment.");
    expect((await ask("get_sources", { segment: "Stockholm" })).filtersFollowedInPart).toEqual({ "city of the segment": "Customers and revenue are counted only where the visit is still stored." });
  });
  it("list them, without those about customers for whoever may not see customers", async () => {
    await add("North", { country: "SE" }); await add("Paying", { reached: "paid" });
    expect((await ask("list_segments")).segments).toEqual([{ id: expect.any(String), name: "North", filters: { country: "SE" } }, { id: expect.any(String), name: "Paying", filters: { reached: "paid" } }]);
    expect(await listSegments.run(site, {}, keyView(["read"]))).toEqual({ segments: [expect.objectContaining({ name: "North" })], leftOut: "1 more is about customers, which nobody without the right to them may see." });
  });
  it("save, change and delete one, and with dry only say what would happen", async () => {
    expect(await change("save_segment", { name: "North", filters: { country: "SE" } }, true)).toMatchObject({ segment: { name: "North", filters: { country: "SE" } } }); expect(await names()).toEqual([]);
    await change("save_segment", { name: "North", filters: { country: "SE" } }); await expect(change("save_segment", { name: "north", filters: { country: "SE" } }, true)).rejects.toThrow("There is a segment called “North” already.");
    await change("save_segment", { segment: "North", name: "Up", filters: { country: "NO" } }, true); expect(await names()).toEqual(["North"]); expect(await change("save_segment", { segment: "North", name: "Up" })).toMatchObject({ segment: { name: "Up", filters: { country: "SE" } } });
    await expect(change("save_segment", { segment: "Up" })).rejects.toThrow("Give a name or filters."); await expect(change("save_segment", { segment: "None", name: "x" })).rejects.toThrow("There is no segment called"); await expect(change("delete_segment", {})).rejects.toThrow("There is no segment called");
    expect(await change("delete_segment", { segment: "Up" }, true)).toMatchObject({ deleted: { name: "Up" } }); expect(await names()).toEqual(["Up"]); await change("delete_segment", { segment: "up" }); expect(await names()).toEqual([]);
  });
  it("take the call that stands in the guide, with a key that writes and no other", async () => {
    const guide = readFileSync(new URL("../docs/filters.md", import.meta.url), "utf8"), [, name, body] = guide.match(/v1\/changes\/(\w+) \\[^]*?-d '([^']+)'/)!, call = async (name: string, kind: "read" | "write", body: string) => { const answer = await POST(new Request(`http://localhost/api/v1/changes/${name}`, { method: "POST", headers: { authorization: `Bearer ${await createKey("s1", "Server", kind)}` }, body }), { params: Promise.resolve({ name }) }); return { status: answer.status, body: await answer.json() as any }; };
    expect((await call(name, "read", body)).status).toBe(403); expect(await call(name, "write", body)).toEqual({ status: 200, body: { segment: { id: expect.any(String), name: "Nordics", filters: { country: ["SE", "NO"] } } } }); expect(await names()).toEqual(["Nordics"]);
    expect(await call(name, "write", body)).toEqual({ status: 409, body: { error: expect.stringContaining("There is a segment called “Nordics” already"), code: "taken", field: "name" } }); expect((await call("delete_segment", "write", JSON.stringify({ segment: "Nordics", dry: true }))).status).toBe(200); expect(await names()).toEqual(["Nordics"]);
    expect((await call("delete_segment", "write", JSON.stringify({ segment: "Nordics" }))).body).toMatchObject({ deleted: { name: "Nordics" } }); expect(await names()).toEqual([]);
  });
});

describe("what a page asks for later", () => {
  it("follows the segment, and never shows everybody under the name of one that is gone", async () => {
    const { id } = await add("North"), of = (address: string) => filtersIn(site, "money", { accounts: true }, new URLSearchParams(address));
    expect((await of(`segment=${id}&device=Mobile&range=7d`)).filters).toEqual({ device: "Mobile", "~country": ["SE", "NO"] }); expect((await of("device=Mobile&segment=")).filters).toEqual({ device: "Mobile" });
    for (const gone of [GONE, "x"]) await expect(of(`segment=${gone}`)).rejects.toThrow("This segment was deleted. Load the page again.");
  });
  it("lives and goes with whoever made it, and with the site", async () => {
    const member = await makeMember("ann@example.com", "admin"); await addSegment(site, { accounts: true, member: member.id }, { name: "Hers", filters: { country: "SE" } });
    await sql("delete from frondsight.members where id = $1", [member.id]); expect(await names()).toEqual(["Hers"]); await sql("delete from frondsight.sites where id = 's1'"); expect(await names()).toEqual([]);
  });
});
