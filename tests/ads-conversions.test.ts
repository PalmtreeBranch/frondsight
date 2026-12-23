import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { CONVERSIONS_NONE, CONVERSIONS_OFF, conversionFile, countClickIds, dropClickIds, type ConversionAsk } from "../lib/ads/conversions.ts";
import { siteById, type Site } from "../lib/core/sites.ts";

const NOW = new Date("2026-12-23T12:00:00Z"), HEAD = "Parameters:TimeZone=+0000\r\nGoogle Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency\r\n";
let site: Site;
// Only for speed, see the report of this part.
beforeAll(async () => { await sql("create index if not exists sessions_clicks on frondsight.sessions (site_id, started_at) where click_ids is not null"); });
beforeEach(async () => { await reset(); site = await makeSite("s1", { currency: "SEK", keep_click_ids: true }); });
afterAll(stop);

const G = (n: string | number) => `EAIaIQobChMI-made_up-${n}`;
/** A visit with ids of clicks, by somebody who agreed to be recognised. */
const visit = (at: string, ids: object | null, who: Record<string, unknown> = {}) => insert("sessions", { id: randomUUID(), site_id: "s1", visitor_id: `p${randomUUID()}`, started_at: at, last_at: at, click_ids: ids, account_id: "acme", ...who });
const account = (id = "acme", at: string | null = "2026-12-20T09:15:30Z", over: Record<string, unknown> = {}) => insert("accounts", { site_id: "s1", id, created_at: at, ...over });
const pays = (at: string, revenue: number, over: Record<string, unknown> = {}) => insert("events", { site_id: "s1", ts: at, name: "payment", source: "stripe", account_id: "acme", revenue, currency: "SEK", ...over });
const ask = (over: Partial<ConversionAsk> = {}, on = site) => conversionFile(on, { platform: "google", from: "2026-12-01", to: "2026-12-23", now: NOW, ...over });
const rows = async (over: Partial<ConversionAsk> = {}) => (await ask(over)).text.split("\r\n").slice(2, -1);

describe("the file of conversions", () => {
  it("has a row for a new account and one for its first payment, each with the last click before it", async () => {
    await account(); await visit("2026-12-01T08:00:00Z", { gclid: G("first") }); await visit("2026-12-18T08:00:00Z", { gclid: G("second") }); await visit("2026-12-21T08:00:00Z", { gclid: G("third") }); await visit("2026-12-22T20:00:00Z", { gclid: G("late") });
    await pays("2026-12-22T14:03:11Z", 249.5); await pays("2026-12-23T08:00:00Z", 99);
    expect(await ask()).toEqual({ name: "google-conversions-2026-12-01-to-2026-12-23.csv", type: "text/csv; charset=utf-8", signups: 1, purchases: 1, notes: [], text: `${HEAD}${G("second")},Signup,2026-12-20 09:15:30+0000,,\r\n${G("third")},Purchase,2026-12-22 14:03:11+0000,249.5,SEK\r\n` });
  });
  it("is made for Microsoft with its own ids and its own column", async () => {
    await account(); await visit("2026-12-01T08:00:00Z", { msclkid: "0123456789abcdef0123456789abcdef", gclid: G(1) }); await visit("2026-12-19T08:00:00Z", { gclid: G(2) });
    expect((await ask({ platform: "microsoft", names: { signup: "New account" } })).text).toBe("Parameters:TimeZone=+0000\r\nMicrosoft Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency\r\n0123456789abcdef0123456789abcdef,New account,2026-12-20 09:15:30+0000,,\r\n");
    expect(await ask({ platform: "microsoft" })).toMatchObject({ name: "microsoft-conversions-2026-12-01-to-2026-12-23.csv", signups: 1, purchases: 0, notes: [] });
  });
  it("leaves out whoever did not agree, and clicks that are older than ninety days", async () => {
    await account(); await account("other"); await account("old"); await account("edge");
    await visit("2026-12-18T08:00:00Z", { gclid: G("day") }, { visitor_id: `d${randomUUID()}` }); await visit("2026-12-18T08:00:00Z", null, { account_id: "other" });
    await visit("2026-09-21T09:15:29Z", { gclid: G("old") }, { account_id: "old" }); await visit("2026-09-21T09:15:30Z", { gclid: G("edge") }, { account_id: "edge" });
    expect(await rows()).toEqual([`${G("edge")},Signup,2026-12-20 09:15:30+0000,,`]);
    await sql("delete from frondsight.sessions where account_id = 'edge'"); expect(await ask()).toMatchObject({ signups: 0, purchases: 0, notes: [CONVERSIONS_NONE], text: HEAD });
  });
  it("gives a payment as it was paid, also when it was converted or cannot be counted", async () => {
    for (const [i, over] of [{ revenue: 1_147.5, was: 100, was_currency: "EUR" }, { revenue: 20.005, currency: "USD" }, { revenue: 1_200_000 }].entries()) { await account(`a${i}`, null); await visit("2026-12-02T08:00:00Z", { gclid: G(i) }, { account_id: `a${i}` }); await pays(`2026-12-1${i}T10:00:00Z`, 0, { account_id: `a${i}`, ...over }); }
    expect((await rows()).map(row => row.split(",").slice(3).join(" "))).toEqual(["100 EUR", "20.005 USD", "1200000 SEK"]);
  });
  it("leaves out what was paid back, and says so", async () => {
    for (const [id, back] of [["whole", -100], ["part", -40], ["more", -101]] as const) { await account(id, null); await visit("2026-12-02T08:00:00Z", { gclid: G(id) }, { account_id: id }); await pays("2026-12-10T10:00:00Z", 100, { account_id: id }); await pays("2026-12-12T10:00:00Z", back, { account_id: id }); }
    expect(await ask()).toMatchObject({ purchases: 1, notes: ["2 purchases were paid back and are left out."], text: `${HEAD}${G("part")},Purchase,2026-12-10 10:00:00+0000,100,SEK\r\n` });
    // A refund in one currency takes nothing away from a payment in another.
    await sql("delete from frondsight.accounts where id <> 'whole'"); await sql("update frondsight.events set currency = 'NOK' where revenue < 0"); expect((await ask()).notes).toEqual([]);
  });
  it("counts somebody as a customer once, wherever the first payment lies", async () => {
    await account("early", "2026-10-01T00:00:00Z"); await visit("2026-11-20T08:00:00Z", { gclid: G("early") }, { account_id: "early" }); await pays("2026-11-25T10:00:00Z", 50, { account_id: "early" }); await pays("2026-12-10T10:00:00Z", 50, { account_id: "early" });
    expect((await ask()).notes).toEqual([CONVERSIONS_NONE]); expect(await rows({ from: "2026-11-01" })).toEqual([`${G("early")},Purchase,2026-11-25 10:00:00+0000,50,SEK`]);
  });
  it("knows people without an account, and leaves out accounts that do not count", async () => {
    await visit("2026-12-02T08:00:00Z", { gclid: G("user") }, { account_id: null, user_id: "u1" }); await pays("2026-12-10T10:00:00Z", 10, { account_id: null, user_id: "u1" });
    await account("staff", undefined, { excluded: true }); await visit("2026-12-02T08:00:00Z", { gclid: G("staff") }, { account_id: "staff" }); await pays("2026-12-10T10:00:00Z", 10, { account_id: "staff" });
    expect(await rows()).toEqual([`${G("user")},Purchase,2026-12-10 10:00:00+0000,10,SEK`]);
  });
  it("counts the days in the time zone of the site, and only what has happened", async () => {
    await account("a", "2026-12-20T22:59:59Z"); await account("b", "2026-12-20T23:00:00Z"); await account("c", "2026-12-21T22:59:59Z"); await account("d", "2026-12-21T23:00:00Z"); await account("e", "2026-12-23T12:00:00Z");
    for (const id of "abcde") await visit("2026-12-02T08:00:00Z", { gclid: G(`of-${id}`) }, { account_id: id });
    const who = async (from: string, to: string) => (await rows({ from, to })).map(row => /of-(.)/.exec(row)![1]).join("");
    expect(await who("2026-12-21", "2026-12-21")).toBe("bc"); expect(await who("2026-12-20", "2026-12-23")).toBe("abcd"); expect(await who("2026-09-24", "2027-01-31")).toBe("abcd");
  });
  it("says how many clicks it has no column for, and never writes something that is no id", async () => {
    for (const [id, ids] of Object.entries({ app: { wbraid: "CjwKmade-up-1234" }, web: { gbraid: "0AAAAmade-up-1234" }, formula: { gclid: "=HYPERLINK(\"https://example.com\")" }, short: { gclid: "x" }, both: { gclid: G("both"), gbraid: "0AAAAmade-up-1234" } })) { await account(id); await visit("2026-12-02T08:00:00Z", ids, { account_id: id }); }
    expect(await ask()).toMatchObject({ signups: 1, notes: ["2 conversions came from clicks that Google Ads names in a way this file has no column for (gbraid or wbraid)."] }); expect(await rows()).toEqual([`${G("both")},Signup,2026-12-20 09:15:30+0000,,`]);
    // An older click that has one is better than a later one without.
    await visit("2026-12-01T08:00:00Z", { gclid: G("app") }, { account_id: "app" }); expect((await rows())[0]).toContain(G("app"));
  });
  it("uses the names of the ad account, one of them or both", async () => {
    await account(); await visit("2026-12-02T08:00:00Z", { gclid: G(1) }); await pays("2026-12-21T10:00:00Z", 10);
    const names = async (signup: string | null, purchase: string | null) => (await rows({ names: { signup, purchase } })).map(row => row.replace(/^[^,]+,|,2026.*$/g, ""));
    expect(await names(" Köp, \"första\" ", null)).toEqual(["\"Köp, \"\"första\"\"\""]); expect(await names("", "Paid")).toEqual(["Paid"]); await expect(names(null, " ")).rejects.toThrow("Say what a signup or a purchase is called");
    for (const bad of ["=1+1", "+1", "-1", "@x", "a\nb", "x".repeat(101)]) await expect(names(bad, null)).rejects.toThrow("Give the conversion the name that it has in the ad account");
  });
  it("says that people agreed only when somebody said so, and only to Google", async () => {
    await account(); await visit("2026-12-02T08:00:00Z", { gclid: G(1), msclkid: "0123456789abcdef0123456789abcdef" });
    expect((await ask({ consent: true })).text.split("\r\n").slice(1, 3)).toEqual(["Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency,Ad User Data,Ad Personalization", `${G(1)},Signup,2026-12-20 09:15:30+0000,,,Granted,Granted`]);
    expect((await ask({ consent: true, platform: "microsoft" })).text).not.toContain("Granted");
  });
  it("refuses what cannot be", async () => {
    await expect(ask({ from: "2026-09-23" })).rejects.toThrow("Click ids are kept for 90 days, so the first day can be 2026-09-24 at the earliest."); await expect(ask({ from: "2026-12-10", to: "2026-12-09" })).rejects.toThrow("The first day has to come before the last one"); await expect(ask({ from: "2026-12-24", to: "2026-12-24" })).rejects.toThrow("before today is over");
    for (const bad of ["2026-13-01", "1 December", "2026-02-31x"]) await expect(ask({ from: bad })).rejects.toThrow("Give the days as 2026-12-31.");
    await sql("update frondsight.sites set keep_click_ids = false"); await account(); await visit("2026-12-02T08:00:00Z", { gclid: G(1) }); await expect(ask({}, (await siteById("s1", true))!)).rejects.toThrow(CONVERSIONS_OFF);
  });
  it("holds nothing of another site", async () => {
    await makeSite("s2", { currency: "SEK", keep_click_ids: true }); await account(); await visit("2026-12-02T08:00:00Z", { gclid: G("theirs") }, { site_id: "s2" }); await insert("accounts", { site_id: "s2", id: "acme", created_at: "2026-12-20T09:15:30Z" }); await insert("events", { site_id: "s2", ts: "2026-12-21T00:00:00Z", name: "payment", source: "stripe", account_id: "acme", revenue: 5, currency: "SEK" });
    expect((await ask()).notes).toEqual([CONVERSIONS_NONE]); expect(await ask({}, (await siteById("s2", true))!)).toMatchObject({ signups: 1, purchases: 1 });
  });
});

describe("the ids of clicks", () => {
  const many = (n: number, site: string, days: number) => sql(`insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, click_ids) select gen_random_uuid(), $2, 'p' || i, now() - make_interval(days => $3), now(), '{"gclid": "made-up-id-of-a-click"}' from generate_series(1, $1::int) i`, [n, site, days]);
  it("go in steps, all of them or the old ones, and never those of another site", async () => {
    await makeSite("s2"); await many(6_000, "s1", 100); await many(3, "s1", 10); await many(2, "s2", 100); await visit("2026-01-01T00:00:00Z", null);
    expect(await dropClickIds("s1", { forMs: 0 })).toEqual({ gone: 5_000, left: true }); expect(await countClickIds("s1")).toBe(1_003);
    expect(await dropClickIds("s1", { before: new Date(Date.now() - 90 * 86_400_000) })).toEqual({ gone: 1_000, left: false }); expect(await countClickIds("s1")).toBe(3);
    expect(await dropClickIds("s1")).toEqual({ gone: 3, left: false }); expect(await dropClickIds("s1")).toEqual({ gone: 0, left: false }); expect(await countClickIds("s2")).toBe(2); expect(await sql("select 1 from frondsight.sessions where site_id = 's1'")).toHaveLength(6_004);
  });
});
