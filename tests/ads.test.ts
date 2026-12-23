import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { hostedOn, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import type { Cost } from "../lib/ads/costs.ts";
import { acceptName, compareNames, differentNames, joinedNames, keepName, likeness, partNames } from "../lib/ads/names.ts";
import type { Exchange } from "../lib/ads/rates.ts";
import { doubledBy, saveCosts, type SaveOptions } from "../lib/ads/save.ts";
import { saveRules } from "../lib/core/rules.ts";
import type { Site } from "../lib/core/sites.ts";
import { siteById } from "../lib/core/sites.ts";
import { listSpend, readSpend, saveSpend } from "../lib/spend.ts";

const NOW = new Date("2026-12-23T12:00:00Z");
let site: Site, undo: () => void;
beforeEach(async () => { await reset(); undo = () => {}; site = await makeSite("s1", { currency: "SEK" }); });
afterEach(() => undo());
afterAll(stop);

const cost = (over: Partial<Cost> = {}): Cost => ({ from: "2026-12-21", to: "2026-12-21", channel: "Paid social", source: "facebook", campaign: "spring-launch", campaignId: "120212345678900123", amount: 610.2, currency: "SEK", impressions: 9_000, clicks: 80, ...over });
const day = (date: string, over: Partial<Cost> = {}) => cost({ from: date, to: date, ...over });
const save = (rows: Cost[], options?: SaveOptions) => saveCosts("s1", rows, options);
const stored = () => sql<Record<string, any>>("select id, xmin::text as wrote, first_day as day, last_day as last, channel, auto_channel as auto, utm_source as source, utm_campaign as campaign, title, campaign_id as number, amount, was, was_currency, impressions, clicks, external_id as external from frondsight.spend where site_id = 's1' order by first_day, last_day, utm_source, title, amount, was");
/** Day, campaign, number and amount. */
const brief = async () => (await stored()).map(row => [row.day, row.campaign, row.number, row.amount]);
const visit = (over: Record<string, unknown> = {}) => insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `d${randomUUID()}`, started_at: "2026-12-21T10:00:00Z", last_at: "2026-12-21T10:01:00Z", channel: "Paid social", auto_channel: "Paid social", utm_source: "facebook", utm_medium: "paid", utm_campaign: "spring-launch", ...over });

describe("saving costs", () => {
  it("writes what is new, and touches nothing that is right already", async () => {
    const rows = [cost(), day("2026-12-22", { amount: 540.2 }), day("2026-12-22", { campaign: "retargeting", campaignId: "120212345678900456", amount: 100, impressions: null, clicks: null })];
    expect(await save(rows)).toEqual({ added: 3, changed: 0, removed: 0, same: 0, sort: false, notes: [] });
    const before = await stored();
    expect(before[0]).toMatchObject({ day: "2026-12-21", last: "2026-12-21", channel: "Paid social", auto: "Paid social", source: "facebook", campaign: "spring-launch", title: "spring-launch", number: "120212345678900123", amount: 610.2, was: null, was_currency: null, impressions: 9_000, clicks: 80, external: null });
    expect(await save(rows)).toMatchObject({ added: 0, changed: 0, removed: 0, same: 3 }); expect(await stored()).toEqual(before);
    // Yesterday was not over yet when it was read.
    expect(await save([rows[0], { ...rows[1], amount: 541, clicks: 81 }, rows[2]])).toMatchObject({ added: 0, changed: 1, same: 2 });
    const after = await stored();
    expect(after.map(row => row.id === before.find(old => old.title === row.title && old.day === row.day)!.id)).toEqual([true, true, false]); expect(after.find(row => row.amount === 541)).toMatchObject({ clicks: 81, impressions: 9_000, title: "spring-launch" });
  });
  it("takes a cost away with a 0, unless the ad was shown for nothing", async () => {
    await save([cost(), day("2026-12-22")]);
    expect(await save([cost({ amount: 0, impressions: 0, clicks: 0 }), day("2026-12-22", { amount: 0, impressions: 40, clicks: 0 }), day("2026-12-20", { amount: 0, impressions: null, clicks: null })])).toMatchObject({ added: 0, changed: 1, removed: 1 });
    expect((await stored()).map(row => [row.day, row.amount, row.impressions, row.clicks])).toEqual([["2026-12-22", 0, 40, 0]]);
    // Nothing is learned about a campaign that never cost anything.
    await save([cost({ campaign: "old-one", campaignId: "120212345678900999", amount: 0, impressions: null, clicks: null })]);
    expect(await sql("select 1 from frondsight.campaigns where id = '120212345678900999'")).toEqual([]);
  });
  it("counts the same cost once when it comes in two ways", async () => {
    // By a file that knows the number and nothing about clicks, by the reader of Meta, and by a list without numbers.
    await save([cost({ impressions: null, clicks: null })]); await save([cost()]);
    expect(await save([cost({ campaignId: undefined, impressions: null, clicks: null })])).toMatchObject({ same: 1 });
    expect(await stored()).toMatchObject([{ number: "120212345678900123", impressions: 9_000, clicks: 80, amount: 610.2 }]);
    // The other way round, the number is added to what had none.
    await save([day("2026-12-22", { campaignId: undefined })]); await save([day("2026-12-22")]);
    expect(await brief()).toEqual([["2026-12-21", "spring-launch", "120212345678900123", 610.2], ["2026-12-22", "spring-launch", "120212345678900123", 610.2]]);
    // What the older way of saving brought is replaced as well.
    await saveSpend("s1", readSpend("date,source,campaign,campaign id,amount\n2026-12-23,facebook,Spring launch,120212345678900123,5", { ...site, currency: "SEK" }).rows);
    expect(await save([day("2026-12-23", { amount: 7 })])).toMatchObject({ added: 0, changed: 1 });
    expect((await listSpend("s1")).reduce((sum, group) => sum + group.amount, 0)).toBe(1227.4);
  });
  it("keeps a campaign apart from another one with the same name, and together when it gets a new name", async () => {
    await save([cost({ campaignId: "120000000000000001", amount: 1 }), cost({ campaignId: "120000000000000002", amount: 2 })]);
    expect(await save([cost({ campaignId: "120000000000000001", amount: 1 }), cost({ campaignId: "120000000000000002", amount: 2 })])).toMatchObject({ same: 2 });
    await save([cost({ campaignId: "120000000000000001", campaign: "summer-launch", amount: 1 })]);
    expect((await brief()).map(row => row.slice(1)).sort()).toEqual([["spring-launch", "120000000000000002", 2], ["summer-launch", "120000000000000001", 1]]);
    // A list without numbers cannot say which of the two it means, so it takes the place of the one that is called so.
    await save([cost({ campaignId: undefined, campaign: "summer-launch", amount: 3 })]);
    expect((await brief()).map(row => row.slice(1)).sort()).toEqual([["spring-launch", "120000000000000002", 2], ["summer-launch", "120000000000000001", 3]]);
  });
  it("adds up the ads of one campaign, and keeps other sources, days and channels apart", async () => {
    await save([cost({ amount: 1.1, clicks: 1 }), cost({ amount: 2.2, clicks: 2 }), cost({ source: "instagram", amount: 4 }), cost({ channel: "Affiliates", amount: 5 }), cost({ from: "2026-12-01", to: "2026-12-31", amount: 6 })]);
    expect((await stored()).map(row => [row.day, row.source, row.channel, row.amount, row.clicks])).toEqual([["2026-12-01", "facebook", "Paid social", 6, 80], ["2026-12-21", "facebook", "Paid social", 3.3, 3], ["2026-12-21", "facebook", "Affiliates", 5, 80], ["2026-12-21", "instagram", "Paid social", 4, 80]]);
  });
  it("replaces a row with an id of its own by that id only", async () => {
    await save([cost({ id: "one", amount: 1 }), cost({ id: "two", amount: 2 })]); await save([cost({ amount: 3 })]);
    expect(await save([day("2026-12-20", { id: "one", amount: 1.5 }), cost({ id: "two", amount: 0, impressions: 0, clicks: 0 })])).toMatchObject({ changed: 1, removed: 1 });
    expect((await stored()).map(row => [row.day, row.external, row.amount])).toEqual([["2026-12-20", "api:one", 1.5], ["2026-12-21", null, 3]]);
  });
  it("takes away what is missing in a whole answer, and nothing else", async () => {
    await save([cost(), day("2026-12-22"), day("2026-12-23"), cost({ campaignId: "120000000000000002", campaign: "mine", amount: 2 }), cost({ source: "google", channel: "Paid search", amount: 9 }), cost({ source: "meta", amount: 4 }), cost({ id: "own", amount: 5 }), cost({ from: "2026-12-01", to: "2026-12-31", amount: 6 })]);
    const window = { from: "2026-12-21", to: "2026-12-22", source: "facebook", campaigns: ["120212345678900123"] };
    expect(await save([day("2026-12-22")], { window })).toMatchObject({ same: 1, removed: 2 });
    expect((await stored()).map(row => [row.day, row.source, row.number, row.amount])).toEqual([["2026-12-01", "facebook", "120212345678900123", 6], ["2026-12-21", "facebook", "120000000000000002", 2], ["2026-12-21", "facebook", "120212345678900123", 5], ["2026-12-21", "google", "120212345678900123", 9], ["2026-12-22", "facebook", "120212345678900123", 610.2], ["2026-12-23", "facebook", "120212345678900123", 610.2]]);
    expect(await save([], { window })).toMatchObject({ removed: 1 }); expect(await save([])).toMatchObject({ removed: 0 });
  });
  it("saves nothing when it may not any more", async () => {
    expect(await save([cost()], { only: async () => false })).toEqual({ added: 0, changed: 0, removed: 0, same: 0, sort: false, notes: [], stopped: true });
    expect(await stored()).toEqual([]); expect(await sql("select 1 from frondsight.campaigns")).toEqual([]);
    expect(await saveCosts("nobody", [cost()])).toMatchObject({ added: 0 });
  });
  it("refuses another currency, and counts it where a site lets it", async () => {
    await expect(save([cost(), day("2026-12-22", { currency: "USD" })])).rejects.toThrow("These costs were not saved: the amount is in USD, and this site counts in SEK."); expect(await stored()).toEqual([]);
    // A 0 is a 0 in every currency.
    await expect(save([cost({ currency: "USD", amount: 0 })])).resolves.toMatchObject({ added: 1 }); await sql("delete from frondsight.spend");
    await sql("update frondsight.sites set convert = true"); const asked: string[] = [];
    const exchange = (rate: number | null): Exchange => async (_site, currency, day) => { asked.push(`${currency} ${day}`); return { of: amount => (rate ? { amount: Math.round(amount * rate * 100) / 100, was: amount, wasCurrency: currency } : { amount: 0, was: amount, wasCurrency: currency }) }; };
    const rows = [cost({ currency: "USD", amount: 10 }), cost({ currency: "USD", amount: 5, campaignId: "120000000000000002" }), day("2026-12-22", { amount: 7 })];
    await save(rows, { exchange: exchange(10.5) });
    expect((await stored()).map(row => [row.amount, row.was, row.was_currency])).toEqual([[52.5, 5, "USD"], [105, 10, "USD"], [7, null, null]]); expect(asked).toEqual(["USD 2026-12-21"]);
    expect(await save(rows, { exchange: exchange(10.5) })).toMatchObject({ same: 3 }); expect(await save(rows, { exchange: exchange(10.6) })).toMatchObject({ same: 1, changed: 2 });
    // An amount that cannot be counted yet is there with what it was, and is not taken for a 0 that takes something away.
    expect(await save(rows, { exchange: exchange(null) })).toMatchObject({ same: 1, changed: 2, removed: 0 }); expect((await stored()).map(row => [row.amount, row.was])).toEqual([[0, 5], [0, 10], [7, null]]);
    // Somebody changed the currency of the site after the file was read.
    await sql("update frondsight.sites set currency = 'EUR' where id = 's1'");
    expect(await saveCosts("s1", [cost({ currency: "USD", amount: 10 })], { exchange: exchange(.9) })).toMatchObject({ changed: 1 });
  });
  it("follows the rules of the site for channels", async () => {
    await saveRules("s1", [{ field: "utm_campaign", op: "starts", value: "spring", channel: "Friends" }]);
    await save([cost(), cost({ campaign: "winter", campaignId: "120000000000000002" })]);
    expect((await stored()).map(row => [row.campaign, row.channel, row.auto])).toEqual([["spring-launch", "Friends", "Paid social"], ["winter", "Paid social", "Paid social"]]);
    expect(await save([cost(), cost({ campaign: "winter", campaignId: "120000000000000002" })])).toMatchObject({ same: 2 });
  });
  it("tells the visits that know only the number what their campaign is called", async () => {
    await visit({ utm_campaign: "120212345678900123", campaign_id: "120212345678900123", auto_campaign: true }); await visit({ utm_campaign: "own-name", campaign_id: "120212345678900123", auto_campaign: false });
    expect(await save([cost()])).toMatchObject({ sort: false });
    // Every tagged visit says the same name, so that is what the campaign is called, and the costs follow it.
    expect((await sql("select utm_campaign from frondsight.sessions")).map(row => row.utm_campaign)).toEqual(["own-name", "own-name"]); expect(await brief()).toEqual([["2026-12-21", "own-name", "120212345678900123", 610.2]]);
    await saveRules("s1", [{ field: "utm_campaign", op: "is", value: "retargeting", channel: "Friends" }]); await sql("update frondsight.sites set unsorted_at = null");
    await visit({ utm_campaign: "120000000000000002", campaign_id: "120000000000000002", auto_campaign: true });
    expect(await save([cost({ campaign: "retargeting", campaignId: "120000000000000002" })])).toMatchObject({ sort: true }); expect((await siteById("s1", true))!.unsorted_at).not.toBeNull();
    expect(await save([cost({ campaign: "retargeting", campaignId: "120000000000000002" })])).toMatchObject({ sort: false, same: 1 });
  });
  it("comes out right when the same costs arrive five times at the same moment", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => day(`2026-12-${String(1 + (i % 20)).padStart(2, "0")}`, { campaignId: `12000000000000${1000 + i}`, campaign: `c-${i}`, amount: 1 + i }));
    const all = await Promise.all([rows, [...rows].reverse(), rows, [...rows].reverse(), rows].map(some => save(some)));
    expect(all.reduce((sum, one) => sum + one.added, 0)).toBe(200); expect(all.reduce((sum, one) => sum + one.same, 0)).toBe(800); expect(await sql("select count(*)::int as n, sum(amount)::float as sum from frondsight.spend")).toEqual([{ n: 200, sum: 20_100 }]);
  });
  it("saves all costs of a hosted site, and names as many campaigns as there is room for", async () => {
    undo = hostedOn(); await reset(); site = await makeSite("s1", { currency: "SEK" });
    const rows = Array.from({ length: 640 }, (_, i) => cost({ campaignId: `12000000000000${1000 + i}`, campaign: `c-${i}`, amount: 1 + i })), { added, notes } = await save(rows);
    expect(added).toBe(640); expect(notes).toHaveLength(1); expect(notes[0]).toMatch(/500 campaigns.*All costs were saved\. 140 campaigns are known by the number only/);
    expect(await sql("select count(*)::int as n, min(replace(title, 'c-', '')::int) as least from frondsight.campaigns")).toEqual([{ n: 500, least: 140 }]);
    expect((await stored()).every(row => row.campaign === row.title)).toBe(true); expect(await save(rows)).toMatchObject({ same: 640, notes: [expect.stringContaining("140 campaigns")] });
  });
});

describe("costs that are there twice", () => {
  it("finds a sum for the month, and the same ads under another name", async () => {
    await save([cost({ from: "2026-12-01", to: "2026-12-31", campaign: null, campaignId: undefined, amount: 4_000 }), cost({ source: "meta", amount: 610.2 }), cost({ source: "google", channel: "Paid search", amount: 9 }), cost({ from: "2026-11-01", to: "2026-11-30", amount: 3 })]);
    expect((await doubledBy("s1", [cost()])).map(row => [row.source, row.campaign, row.from, row.to, row.amount])).toEqual([["facebook", null, "2026-12-01", "2026-12-31", 4_000], ["meta", "spring-launch", "2026-12-21", "2026-12-21", 610.2]]);
    expect(await doubledBy("s1", [])).toEqual([]);
  });
  it("says nothing about what is replaced, about days without costs, or about other ads", async () => {
    await save([cost(), cost({ campaign: "other", campaignId: "120000000000000002" }), day("2026-12-20", { source: "meta", amount: 5 })]);
    expect(await doubledBy("s1", [cost({ amount: 700 }), day("2026-12-19"), day("2026-12-22")])).toEqual([]);
    expect(await doubledBy("s1", [cost({ from: "2026-12-19", to: "2026-12-22" })])).toHaveLength(2);
  });
});

describe("names that differ", () => {
  it("sees what two names have in common, and leaves countries and years alone", () => {
    for (const [a, b, why] of [["spring-launch", "spring_launch", "same"], ["springlaunch", "spring.launch", "same"], ["våren-–-höst", "varen-host", "same"], ["launch-spring", "spring-launch", "order"], ["spring-launch-2026-se", "spring-launch", "short"], ["spring-lanuch", "spring-launch", "typo"], ["retargetting-all", "retargeting-all", "typo"], ["se-brand-search", "brand-search", "words"], ["brand", "brand-sweden", "short"],
      ["search-se", "search-de", null], ["spring-2025", "spring-2026", null], ["brand", "grand", null], ["x", "x-y", null], ["launch", "retargeting", null], ["", "a", null], ["–", "—", null]] as const) expect([a, b, likeness(a, b)], `${a} ${b}`).toEqual([a, b, why]);
  });
  const spent = { source: "facebook", name: "spring-launch", title: "spring-launch", number: "120212345678900123", amount: 10, from: "2026-12-01", to: "2026-12-22" }, came = { source: "facebook", name: "spring-launch-se", number: null, visitors: 5 };
  it("offers names, the best guess first, and only from the same platform", () => {
    const { offers, costs, visits } = compareNames([spent], [came, { ...came, name: "120212345678900123", visitors: 1 }, { ...came, name: "spring_launch", visitors: 2 }, { ...came, source: "google", name: "spring.launch", visitors: 90 }, { ...came, source: "instagram", name: "spring-lanuch", visitors: 3 }]);
    expect(offers).toEqual([{ kind: "campaign", says: "spring-launch", source: "facebook", numbers: ["120212345678900123"], amount: 10, from: "2026-12-01", to: "2026-12-22", visits: [{ name: "120212345678900123", visitors: 1, why: "number" }, { name: "spring_launch", visitors: 2, why: "same" }, { name: "spring-launch-se", visitors: 5, why: "short" }] }]);
    expect(costs).toEqual([{ source: "facebook", name: "spring-launch", amount: 10 }]); expect(visits).toHaveLength(5);
  });
  it("offers nothing for a campaign that both sides know, or that nobody visited", () => {
    expect(compareNames([spent], [{ ...came, name: "spring-launch" }, came])).toMatchObject({ offers: [], costs: [] }); expect(compareNames([spent], [])).toMatchObject({ offers: [], costs: [{ name: "spring-launch" }] }); expect(compareNames([], [came]).offers).toEqual([]);
  });
  it("offers meta for facebook, and not when both are in use", () => {
    const visits = [{ ...came, source: "meta", name: "spring-launch", visitors: 40 }, { ...came, source: "fb", name: "spring-launch", visitors: 60 }];
    expect(compareNames([spent], visits).offers).toEqual([{ kind: "source", says: "facebook", source: null, numbers: [], amount: 10, from: "2026-12-01", to: "2026-12-22", visits: [{ name: "fb", visitors: 60, why: "same" }, { name: "meta", visitors: 40, why: "same" }] }]);
    expect(compareNames([spent, { ...spent, source: "meta" }, { ...spent, source: "fb" }], visits).offers).toEqual([]); expect(compareNames([spent], [...visits, { ...came, name: "spring-launch", visitors: 50 }]).offers).toEqual([]);
  });
  it("puts a lone number with a lone name, when nothing else is left", () => {
    const visits = [{ ...came, name: "120999999999999999" }], bare = { ...spent, number: null };
    expect(compareNames([bare], visits).offers[0].visits).toEqual([{ name: "120999999999999999", visitors: 5, why: "only" }]);
    expect(compareNames([bare, { ...bare, name: "second" }], visits).offers).toEqual([]); expect(compareNames([spent], visits).offers).toEqual([]);
  });
  it("joins a campaign after somebody said yes, keeps it so for the next file, and takes it back", async () => {
    await visit({ utm_campaign: "spring-launch-se" }); await visit({ utm_campaign: "120212345678900123", campaign_id: "120212345678900123", auto_campaign: true }); await save([cost(), day("2026-12-22")]);
    const { offers: [offer] } = await differentNames("s1", { now: NOW });
    expect(offer).toMatchObject({ kind: "campaign", says: "spring-launch", numbers: ["120212345678900123"], amount: 1220.4, visits: [{ name: "spring-launch-se", why: "short", visitors: 1 }] });
    expect(await acceptName("s1", { ...offer, name: "spring-launch-se" })).toEqual({ sort: false });
    expect((await stored()).map(row => [row.campaign, row.title])).toEqual([["spring-launch-se", "spring-launch"], ["spring-launch-se", "spring-launch"]]); expect((await differentNames("s1", { now: NOW })).offers).toEqual([]);
    expect((await sql("select utm_campaign from frondsight.sessions")).map(row => row.utm_campaign)).toEqual(["spring-launch-se", "spring-launch-se"]);
    expect(await save([cost(), day("2026-12-22"), day("2026-12-23")])).toMatchObject({ same: 2, added: 1 }); expect((await brief()).map(row => row[1])).toEqual(["spring-launch-se", "spring-launch-se", "spring-launch-se"]);
    expect(await joinedNames("s1")).toEqual([{ kind: "campaign", id: "120212345678900123", says: "spring-launch", name: "spring-launch-se", kept: false }]);
    await partNames("s1", "120212345678900123");
    expect((await brief()).map(row => row[1])).toEqual(["spring-launch", "spring-launch", "spring-launch"]); expect(await joinedNames("s1")).toEqual([]); expect((await sql("select utm_campaign from frondsight.sessions order by 1")).map(row => row.utm_campaign)).toEqual(["spring-launch", "spring-launch-se"]);
  });
  it("does the same for a campaign without a number", async () => {
    const bare = { source: "linkedin", campaign: "fleet-directors", campaignId: undefined };
    await visit({ utm_source: "linkedin", utm_campaign: "fleet_directors" }); await save([cost(bare), cost({ ...bare, source: "reddit" })]);
    const { offers: [offer] } = await differentNames("s1", { now: NOW });
    expect(offer).toMatchObject({ source: "linkedin", says: "fleet-directors", numbers: [], visits: [{ name: "fleet_directors", why: "same" }] });
    await acceptName("s1", { ...offer, name: offer.visits[0].name }); await save([day("2026-12-22", bare)]);
    expect((await brief()).map(row => row[1])).toEqual(["fleet_directors", "fleet_directors", "fleet_directors"]);
    const [{ id }] = await joinedNames("s1");
    expect(id).toBe("title fleet-directors"); await partNames("s1", id); expect((await brief()).map(row => row[1])).toEqual(["fleet-directors", "fleet-directors", "fleet-directors"]); expect(await sql("select 1 from frondsight.campaigns")).toEqual([]);
  });
  it("does the same for a source, also for files that still have the old name", async () => {
    await visit({ utm_source: "meta" }); await save([cost()]);
    const { offers: [offer] } = await differentNames("s1", { now: NOW });
    expect(offer).toMatchObject({ kind: "source", says: "facebook", visits: [{ name: "meta" }] });
    await acceptName("s1", { ...offer, name: "meta" });
    expect(await save([cost()])).toMatchObject({ same: 1 }); expect(await save([cost(), day("2026-12-22")], { window: { from: "2026-12-21", to: "2026-12-22", source: "facebook", campaigns: ["120212345678900123"] } })).toMatchObject({ same: 1, added: 1, removed: 0 });
    expect((await stored()).map(row => row.source)).toEqual(["meta", "meta"]); expect((await differentNames("s1", { now: NOW })).offers).toEqual([]); expect(await joinedNames("s1")).toEqual([{ kind: "source", id: "source facebook", says: "facebook", name: "meta", kept: false }]);
    // And on to a third name, with everything that followed the second.
    await acceptName("s1", { kind: "source", says: "meta", name: "fb" }); await save([day("2026-12-23")]);
    expect((await stored()).map(row => row.source)).toEqual(["fb", "fb", "fb"]); expect((await joinedNames("s1")).map(({ says, name }) => [says, name])).toEqual([["facebook", "fb"], ["meta", "fb"]]);
    await partNames("s1", "source meta"); await partNames("s1", "source facebook"); await save([cost()]);
    expect(new Set((await stored()).map(row => row.source))).toEqual(new Set(["facebook", "meta"]));
    await expect(acceptName("s1", { kind: "source", says: "facebook", name: "jo@example.com" })).rejects.toThrow("Give the name that the visits have.");
  });
  it("asks no more after a no, and asks again when that is taken back", async () => {
    const bare = { source: "linkedin", campaign: "fleet-directors", campaignId: undefined }, asked = async () => (await differentNames("s1", { now: NOW })).offers.map(({ says }) => says);
    await visit({ utm_source: "meta", utm_campaign: "spring_launch" }); await visit({ utm_source: "linkedin", utm_campaign: "fleet_directors" }); await save([cost(), cost(bare)]);
    expect(await asked()).toEqual(["facebook", "spring-launch", "fleet-directors"]); const before = await stored();
    for (const [offer, left] of [[{ kind: "campaign", says: "spring-launch", source: "facebook" }, ["facebook", "fleet-directors"]], [{ kind: "campaign", says: "fleet-directors", source: "linkedin" }, ["facebook"]], [{ kind: "source", says: "facebook" }, []]] as const) { expect(await keepName("s1", offer)).toEqual({ sort: false }); expect(await asked()).toEqual(left); }
    // Nothing was joined and nothing written. By hand they can still be put together, and there is a way back.
    expect(await stored()).toEqual(before); expect((await differentNames("s1", { now: NOW })).costs).toEqual([{ source: "facebook", name: "spring-launch", amount: 610.2, kept: true }, { source: "linkedin", name: "fleet-directors", amount: 610.2, kept: true }]);
    const kept = await joinedNames("s1"); expect(kept.map(({ id, kept }) => [id, kept])).toEqual([["source facebook", true], ["title fleet-directors", true], ["120212345678900123", true]]);
    for (const { id } of kept) await partNames("s1", id); expect(await asked()).toEqual(["facebook", "spring-launch", "fleet-directors"]);
  });
  it("takes a source that was joined apart for good", async () => {
    await visit({ utm_source: "meta" }); await save([cost()]); await acceptName("s1", { kind: "source", says: "facebook", name: "meta" }); expect((await stored())[0].source).toBe("meta");
    await keepName("s1", { kind: "source", says: "facebook" }); await save([day("2026-12-22")]);
    expect((await stored()).map(row => row.source)).toEqual(["facebook", "facebook"]); expect((await differentNames("s1", { now: NOW })).offers).toEqual([]);
  });
});
