import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { parseCost, type Cost, type CostSite } from "../lib/ads/costs.ts";
import { saveCosts } from "../lib/ads/save.ts";
import { fillScript, SCRIPTS, type ScriptSettings } from "../lib/ads/scripts.ts";
import { POST } from "../app/api/v1/spend/route.ts";
import { createKey } from "../lib/auth/keys.ts";

/**
 * The two scripts run at Google and at Microsoft, on objects that are only there. So here they run against stand-ins for these
 * objects, built after the reference of both. No script has run in a real account.
 */
const HERE = "https://analytics.example.com", read = (platform: keyof typeof SCRIPTS) => readFileSync(new URL(`../public${SCRIPTS[platform]}`, import.meta.url), "utf8");
const code = { google: read("google"), microsoft: read("microsoft") }, day = (n: number) => new Date(Date.UTC(2026, 11, 23 - n)).toISOString().slice(0, 10);

interface Call { url: string; method: string; type: string; key: string; bytes: number; body: { source: string; rows: any[] } }
interface Reply { status: number; text: string; headers?: Record<string, string> }
/** Stands in for `POST /api/v1/spend`, with the rules for a row that FrondSight has. `sites` are the sites by their keys. */
class FrondSight {
  calls: Call[] = []; /** Comes first, one for each call. */ before: (Reply | Error)[] = []; sites: Record<string, CostSite & { id: string }>;
  constructor(sites: Record<string, string> = { fs_write_a: "SEK" }) { this.sites = Object.fromEntries(Object.entries(sites).map(([key, currency], i) => [key, { id: `s${i + 1}`, currency, channel_rules: [] }])); }
  answer(url: string, { method, contentType, headers, payload }: any): Reply {
    const key = /^Bearer (.+)$/.exec(headers.Authorization)?.[1] ?? "", body = JSON.parse(payload), say = (status: number, body: object) => ({ status, text: JSON.stringify(body) });
    this.calls.push({ url, method: String(method).toUpperCase(), type: contentType, key, bytes: Buffer.byteLength(payload), body });
    const next = this.before.shift();
    if (next instanceof Error) throw next;
    if (next) return next;
    if (url !== `${HERE}/api/v1/spend`) return { status: 404, text: "<!doctype html>Not found" };
    const site = this.sites[key];
    if (!site) return say(401, { error: "This key cannot send ad spend. Make one in Settings, Ads." });
    if (Buffer.byteLength(payload) > 1_000_000) return say(413, { error: "The body is larger than 1 MB." });
    if (body.rows.length > 1_000) return say(400, { error: "Send up to 1,000 rows at a time." });
    const errors = body.rows.flatMap((row: unknown, index: number) => { try { parseCost(row, site); return []; } catch (error) { return [{ index, error: (error as Error).message }]; } });
    return say(errors.length && errors.length === body.rows.length ? 400 : 200, { saved: body.rows.length - errors.length, errors: errors.slice(0, 100) });
  }
  /** What the site behind a key would store of all calls. */
  rows(key = "fs_write_a"): Cost[] { return this.calls.filter(call => call.key === key).flatMap(call => call.body.rows.map(row => parseCost(row, this.sites[key]))); }
  sum(key?: string, on?: string) { return Math.round(this.rows(key).filter(row => !on || row.from === on).reduce((sum, row) => sum + row.amount, 0) * 100) / 100; }
}

const iterator = <T>(list: T[]) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++], *[Symbol.iterator]() { while (i < list.length) yield list[i++]; } }; };
const fixed = (now: string, tick = 0) => { let clock = Date.parse(now); return { Clock: class extends Date { constructor(...a: any[]) { super(...(a.length ? a : [clock]) as [number]); } static now() { return clock += tick; } }, passed: () => clock - Date.parse(now) }; };
type Ran = [id: string, name: string, date: string, cost: number, shown?: number, clicks?: number, type?: "C" | "S" | "P"];
type Accounts = Record<string, { name?: string; currency?: string; zone?: string; rows: Ran[] }>;
interface Run { accounts: Accounts; manager?: boolean; now?: string; set?: Partial<ScriptSettings>; zones?: boolean; slow?: number }
const run = (source: string, sandbox: object) => { try { vm.runInNewContext(`${source}\nmain();`, sandbox); return null; } catch (error) { return (error as Error).message; } };

function google(frond: FrondSight, { accounts, manager = false, now = "2026-12-23T04:00:00Z", set = {}, slow = 0 }: Run) {
  let current = manager ? "" : Object.keys(accounts)[0]; const log: string[] = [], slept: number[] = [], queries: string[] = [], { Clock } = fixed(now, slow);
  const wrap = (id: string) => ({ getCustomerId: () => id, getName: () => accounts[id].name ?? null, getCurrencyCode: () => accounts[id].currency ?? "SEK", getTimeZone: () => accounts[id].zone ?? "Europe/Stockholm" });
  const selector = (ids: string[]): any => ({ withLimit: (n: number) => selector(ids.slice(0, n)), withIds: (want: string[]) => selector(ids.filter(id => want.some(one => one.replace(/-/g, "") === id.replace(/-/g, "")))), get: () => iterator(ids.map(wrap)) });
  const error = run(fillScript(code.google, { address: HERE, key: "fs_write_a", ...set }), {
    Date: Clock, console: { log: (...a: unknown[]) => log.push(a.join(" ")) },
    // Google leaves out what is nothing in every number that was asked for, and gives whole numbers as text.
    AdsApp: { currentAccount: () => wrap(current), search: (query: string) => { queries.push(query); const [, a, b] = /BETWEEN '(.+?)' AND '(.+?)'/.exec(query)!; return iterator(accounts[current].rows.filter(([, , date, cost, shown, clicks]) => date >= a && date <= b && (cost || shown || clicks)).map(([id, name, date, cost, shown = 0, clicks = 0]) => ({ campaign: { resourceName: `customers/1/campaigns/${id}`, id, name }, segments: { date }, metrics: { costMicros: String(Math.round(cost * 1e6)), ...(shown ? { impressions: String(shown) } : {}), ...(clicks ? { clicks: String(clicks) } : {}) } }))); } },
    UrlFetchApp: { fetch: (url: string, options: any) => { expect(options).toMatchObject({ muteHttpExceptions: true, followRedirects: false }); const { status, text, headers = {} } = frond.answer(url, options); return { getResponseCode: () => status, getContentText: () => text, getHeaders: () => headers }; } },
    Utilities: { sleep: (ms: number) => slept.push(ms), formatDate: (date: Date, zone: string, form: string) => { expect(form).toBe("yyyy-MM-dd"); return new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date); } },
    ...(manager ? { AdsManagerApp: { accounts: () => selector(Object.keys(accounts)), select: (account: any) => { current = account.getCustomerId(); } } } : {}),
  });
  return { error, log, slept, queries };
}
/** Type S is in the list of campaigns and in that of shopping campaigns, P only in that of Performance Max. */
function microsoft(frond: FrondSight, { accounts, manager = false, now = "2026-12-23T04:00:00Z", set = {}, zones = true, slow = 5 }: Run) {
  let current = manager ? "" : Object.keys(accounts)[0], asked = 0; const log: string[] = [], { Clock, passed } = fixed(now, slow);
  const wrap = (id: string) => id && ({ getAccountId: () => id, getAccountNumber: () => `F1${id}`, getName: () => accounts[id].name ?? "", getCurrencyCode: () => accounts[id].currency ?? "SEK", getTimeZone: () => accounts[id].zone ?? "Europe/Berlin" });
  const selector = (types: string[]) => { let range: string[] = [], only = false; const it: any = { forDateRange: (a: string, b: string) => { expect([a, b].join()).toMatch(/^\d{8},\d{8}$/); range = [a, b]; return it; }, withCondition: (text: string) => { expect(text).toBe("Cost > 0"); only = true; return it; },
    get: () => { asked++; expect(only && range.length).toBe(2); return iterator(accounts[current].rows.filter(([, , date, cost, , , type = "C"]) => types.includes(type) && date.replace(/-/g, "") >= range[0] && date.replace(/-/g, "") <= range[1] && cost > 0).map(([id, name, , cost, shown = 0, clicks = 0]) => ({ getId: () => id, getName: () => name, getStats: () => ({ getCost: () => cost, getImpressions: () => shown, getClicks: () => clicks }) }))); } }; return it; };
  class Zoned extends Clock { toLocaleDateString(...a: any[]) { return zones ? super.toLocaleDateString(...a) : "12/23/2026"; } }
  const error = run(fillScript(code.microsoft, { address: HERE, key: "fs_write_a", ...set }), {
    Date: Zoned, Logger: { log: (text: string) => log.push(text) }, AdsApp: { currentAccount: () => wrap(current), campaigns: () => selector(["C", "S"]), shoppingCampaigns: () => selector(["S"]), performanceMaxCampaigns: () => selector(["P"]) },
    UrlFetchApp: { fetch: (url: string, options: any) => { expect(options).not.toHaveProperty("followRedirects"); const { status, text } = frond.answer(url, options); return { getResponseCode: () => status, getContentText: () => text }; } },
    ...(manager ? { AccountsApp: { accounts: () => ({ get: () => iterator(Object.keys(accounts).map(wrap)) }), select: (account: any) => { current = account.getAccountId(); } } } : {}),
  });
  return { error, log, asked, waited: Math.round(passed() / 1000) };
}
const both = [["google", google], ["microsoft", microsoft]] as const;
const acme: Accounts = { "123-456-7890": { name: "Acme", rows: [["21345678901", "Brand Sweden", day(1), 412.35, 9_000, 120], ["21345678901", "Brand Sweden", day(2), 398, 8_100, 90], ["21345678902", "Våren – höst \u{1F332}", day(1), 87.105, 700, 3], ["21345678901", "Brand Sweden", day(0), 9], ["21345678901", "Brand Sweden", day(40), 1, 5]] } };

describe("the script for Google Ads", () => {
  it("sends the last thirty days up to yesterday, with a 0 for a day without a cost, and letters intact", () => {
    const frond = new FrondSight(), { error, log, queries } = google(frond, { accounts: acme });
    expect(error).toBeNull(); expect(queries).toEqual([expect.stringContaining("BETWEEN '2026-11-23' AND '2026-12-22'")]); expect(log).toEqual(["123-456-7890: 2026-11-23 to 2026-12-22, 2 campaigns, 897.46 SEK"]);
    expect(frond.calls).toMatchObject([{ url: `${HERE}/api/v1/spend`, method: "POST", type: "application/json", key: "fs_write_a", body: { source: "google" } }]);
    const { rows } = frond.calls[0].body; expect(rows).toHaveLength(60); expect(frond.sum()).toBe(897.46);
    expect(rows.find(row => row.campaignId === "21345678902" && row.date === day(1))).toEqual({ date: day(1), source: "google", campaign: "Våren – höst \u{1F332}", campaignId: "21345678902", amount: 87.11, impressions: 700, clicks: 3, currency: "SEK" });
    expect(rows.find(row => row.campaignId === "21345678902" && row.date === day(5))).toMatchObject({ amount: 0, impressions: 0, clicks: 0 });
  });
  it("brings older days once, without the empty ones, and knows no other form of a day", () => {
    const frond = new FrondSight(); expect(google(frond, { accounts: acme, set: { firstDay: "2026-11-01" } }).error).toBeNull(); expect(frond.sum(undefined, day(40))).toBe(1); expect(frond.rows()).toHaveLength(61);
    const text = code.google.replace("const FIRST_DAY = ''", "const FIRST_DAY = '1/11/2026'"); expect(run(text, {})).toBe('"1/11/2026" is not a day. Write FIRST_DAY as 2026-01-01.');
  });
  it("takes yesterday from the clock of the ad account", () => {
    const at = (zone: string, now?: string) => google(new FrondSight(), { accounts: { "1": { zone, rows: [["1", "A", day(1), 1]] } }, now }).queries[0];
    expect(at("America/Los_Angeles")).toContain("AND '2026-12-21'"); expect(at("Pacific/Auckland", "2026-12-22T14:00:00Z")).toContain("AND '2026-12-22'");
  });
  it("names the accounts of a manager first, sends each to its own site, and goes on when one fails", () => {
    const accounts: Accounts = { "111-111-1111": { name: "Acme", rows: [["1", "Brand", day(1), 10]] }, "222-222-2222": { name: "Acme Norway", currency: "NOK", rows: [["2", "Merke", day(1), 20]] }, "333-333-3333": { name: "Other", rows: [["3", "Else", day(1), 30]] } };
    const frond = new FrondSight({ fs_write_a: "SEK", fs_write_b: "NOK" });
    expect(google(frond, { accounts, manager: true }).error).toBe("This is a manager account. Write the accounts to send in ACCOUNTS. Each of them goes to the site of its key:\n  '111-111-1111': '', // Acme\n  '222-222-2222': '', // Acme Norway\n  '333-333-3333': '', // Other"); expect(frond.calls).toEqual([]);
    expect(google(frond, { accounts, manager: true, set: { accounts: { "111-111-1111": "", "2222222222": "fs_write_b" } } }).error).toBeNull(); expect([frond.sum("fs_write_a"), frond.sum("fs_write_b")]).toEqual([10, 20]);
    frond.calls = [];
    expect(google(frond, { accounts, manager: true, set: { accounts: { "222-222-2222": "fs_write_a", "333-333-3333": "", "444-444-4444": "" } } }).error).toBe("222-222-2222: FrondSight refused 30 of 30 rows. The first one, because: The amount is in NOK, and this site counts in SEK. Change it to SEK first, or let this site count other currencies as well, in its settings. Or write a rate in RATES, in this script.\n444-444-4444: not found under this manager account, or closed.");
    expect(frond.calls.map(call => call.body.rows.reduce((sum, row) => sum + row.amount, 0))).toEqual([20, 30]);
    // Google stops a script after half an hour, so it stops by itself before that and says what is missing.
    expect(google(new FrondSight(), { accounts, manager: true, slow: 26 * 60_000, set: { accounts: { "111-111-1111": "" } } }).error).toBe("111-111-1111: not sent, because the time was up. Move half of the accounts to a second script.");
  });
  it("says where a redirect leads, instead of losing the key on the way", () => {
    const frond = new FrondSight(); frond.before = [{ status: 308, text: "", headers: { Location: "https://www.example.com/api/v1/spend" } }];
    expect(google(frond, { accounts: acme }).error).toBe(`${HERE} leads to https://www.example.com/api/v1/spend. Put the address it leads to in this script.`);
  });
});

describe("the script for Microsoft Advertising", () => {
  const one: Accounts = { "180012345": { name: "Acme", rows: [["401", "Brand", day(1), 31.4, 500, 20], ["401", "Brand", day(3), 12], ["402", "Våren", day(1), 7.25, 80, 1, "S"], ["403", "Max", day(1), 100, 900, 9, "P"], ["401", "Brand", day(40), 5]] } };
  it("counts a campaign once that stands in two lists, and sends every day of each", () => {
    const frond = new FrondSight(), { error, log, asked } = microsoft(frond, { accounts: one });
    expect(error).toBeNull(); expect(asked).toBe(90); expect(frond.rows()).toHaveLength(90); expect(frond.sum()).toBe(150.65); expect(log).toEqual(["F1180012345: 2026-11-23 to 2026-12-22, 3 campaigns, 150.65 SEK"]);
    expect(frond.rows().every(row => row.source === "bing" && row.channel === "Paid search")).toBe(true); expect(frond.rows().find(row => row.campaignId === "401" && row.from === day(1))).toMatchObject({ amount: 31.4, impressions: 500, clicks: 20 });
  });
  it("brings older days once, and knows no other form of a day", () => {
    const frond = new FrondSight(); expect(microsoft(frond, { accounts: one, set: { firstDay: "2026-11-01" } }).error).toBeNull(); expect(frond.sum(undefined, day(40))).toBe(5); expect(frond.rows()).toHaveLength(91);
    expect(run(code.microsoft.replace("var FIRST_DAY = ''", "var FIRST_DAY = '1 November'"), {})).toBe('"1 November" is not a day. Write FIRST_DAY as 2026-10-01.');
  });
  it("takes yesterday from the clock of the ad account, or in UTC where the scripts know no zones", () => {
    const last = (options: Partial<Run>) => microsoft(new FrondSight(), { accounts: { "1": { zone: "America/Los_Angeles", rows: [["1", "A", day(1), 10], ["1", "A", day(2), 20]] } }, ...options }).log[0];
    expect(last({})).toMatch(/to 2026-12-21, 1 campaigns, 20\.00 SEK/); expect(last({ zones: false })).toMatch(/to 2026-12-22, 1 campaigns, 30\.00 SEK/);
    expect(last({ accounts: { "1": { zone: "Not/AZone", rows: [] } } })).toMatch(/to 2026-12-22, 0 campaigns/);
  });
  it("names several accounts first, and sends each to its own site", () => {
    const accounts: Accounts = { "111": { name: "Acme", rows: [["1", "A", day(1), 10]] }, "222": { name: "Acme Norway", currency: "NOK", rows: [["2", "B", day(1), 20]] } }, frond = new FrondSight({ fs_write_a: "SEK", fs_write_b: "NOK" });
    expect(microsoft(frond, { accounts, manager: true }).error).toBe("This script can see several accounts. Write the ones to send in ACCOUNTS. Each of them goes to the site of its key:\n  '111': '', // F1111 Acme\n  '222': '', // F1222 Acme Norway"); expect(frond.calls).toEqual([]);
    expect(microsoft(frond, { accounts, manager: true, set: { accounts: { "111": "", "222": "fs_write_b", "444": "" } } }).error).toBe("444: not found among the accounts you manage."); expect([frond.sum("fs_write_a"), frond.sum("fs_write_b")]).toEqual([10, 20]);
  });
});

describe.each(both)("what both scripts do, at %s", (platform, script) => {
  const spent = (rows: Ran[], currency?: string): Accounts => ({ "180012345": { currency, rows } });
  it("tries again after a pause when FrondSight is busy or away, and says when it gives up", () => {
    const frond = new FrondSight(); frond.before = [{ status: 429, text: '{"error":"Too many requests."}' }, { status: 502, text: "Bad gateway" }, new Error("DNS error")];
    const { error, ...went } = script(frond, { accounts: spent([["1", "A", day(1), 10]]) }); expect(error).toBeNull(); expect(frond.calls).toHaveLength(4);
    if ("slept" in went) expect(went.slept).toEqual([10_000, 20_000, 30_000]); else expect(went.waited).toBeGreaterThanOrEqual(60);
    const away = new FrondSight(); away.before = Array(9).fill(new Error("no such host")); expect(script(away, { accounts: spent([["1", "A", day(1), 10]]) }).error).toBe(`FrondSight could not be reached at ${HERE}. no such host`); expect(away.calls.length).toBeLessThanOrEqual(5);
  });
  it("stops at once with the sentence when FrondSight says no", () => {
    for (const [status, error] of [[400, "There is room for 500 campaigns with a name."], [402, "This workspace has no plan yet."], [401, "This key cannot send ad spend."]] as const) {
      const frond = new FrondSight(); frond.before = [{ status, text: JSON.stringify({ error }) }]; expect(script(frond, { accounts: spent([["1", "A", day(1), 10]]) }).error).toBe(error); expect(frond.calls).toHaveLength(1);
    }
  });
  it("takes nothing but an answer of FrondSight for one", () => {
    const said = (reply: Reply) => { const frond = new FrondSight(); frond.before = Array(9).fill(reply); return script(frond, { accounts: spent([["1", "A", day(1), 10]]) }).error; };
    for (const text of ["<html>Just a moment", '{"message":"Not Found"}', "null", '{"error":{"code":404}}', "[]", ""]) expect(said({ status: 404, text })).toMatch(/^https:\/\/analytics\.example\.com answered with status 404, and not as FrondSight does\. Check the address/);
    expect(said({ status: 200, text: '{"ok":true}' })).toMatch(/status 200, and not as FrondSight does/); expect(said({ status: 500, text: "" })).toMatch(/status 500, also after some waiting\. The next run tries again\.$/);
  });
  it("turns another currency into that of the site with a rate", () => {
    const usd = spent([["1", "A", day(1), 100]], "USD"), frond = new FrondSight(); expect(script(frond, { accounts: usd }).error).toMatch(/^FrondSight refused 30 of 30 rows\..* Or write a rate in RATES, in this script\.$/);
    const other = new FrondSight(); expect(script(other, { accounts: usd, set: { rates: { USD: 9.42 } } }).error).toBeNull(); expect(other.sum()).toBe(942); expect(other.calls[0].body.rows[0]).not.toHaveProperty("currency");
  });
  it("says that it still runs when there is nothing to send", () => {
    const frond = new FrondSight(); expect(script(frond, { accounts: spent([]) }).error).toBeNull(); expect(frond.calls.map(call => call.body)).toEqual([{ source: platform === "google" ? "google" : "bing", rows: [] }]);
  });
  it("stays under the limits of a call with many campaigns and with the longest names", () => {
    const many = (name: (n: number) => string, campaigns: number) => { const rows: Ran[] = []; for (let c = 0; c < campaigns; c++) for (let d = 1; d <= 30; d++) rows.push([String(22_000_000_000 + c), name(c), day(d), 1.23]); const frond = new FrondSight(); expect(script(frond, { accounts: spent(rows) }).error).toBeNull(); return frond; };
    const plain = many(n => `Campaign ${n}`, 500); expect(plain.calls.map(call => call.body.rows.length)).toEqual(Array(15).fill(1_000)); expect(plain.sum()).toBe(18_450);
    const long = many(n => "\u{1F332}".repeat(250) + n, 40); expect(Math.max(...long.calls.map(call => call.bytes))).toBeLessThan(1_000_000); expect(long.calls.flatMap(call => call.body.rows)).toHaveLength(1_200); expect(new Set(long.calls.flatMap(call => call.body.rows.map(row => row.campaign.length)))).toEqual(new Set([501, 502]));
  });
  it("does nothing before somebody has filled it in", () => { const sent = run(code[platform], { AdsApp: { currentAccount: () => ({ getCurrencyCode: () => "SEK", getTimeZone: () => "UTC", getCustomerId: () => "1", getAccountNumber: () => "1" }), search: () => [], ...Object.fromEntries(["campaigns", "shoppingCampaigns", "performanceMaxCampaigns"].map(name => [name, () => ({ forDateRange: () => ({ withCondition: () => ({ get: () => iterator([]) }) }) })])) }, Utilities: { formatDate: () => "2026-12-23" }, UrlFetchApp: { fetch: () => { throw new Error("Nothing may be sent."); } } }); expect(sent).toBe("There is no key in this script yet. Copy the script from Settings in FrondSight, which fills it in."); });
});

describe("what the scripts send, in the database", () => {
  beforeEach(reset); afterAll(stop);
  const total = async () => (await sql("select count(*)::int as rows, sum(amount)::float8 as amount, sum(clicks)::int as clicks, count(*) filter (where amount = 0)::int as empty from frondsight.spend"))[0];
  it("writes each night only what changed since the last one", async () => {
    await makeSite("s1", { currency: "SEK" });
    const night = async (accounts: Accounts) => { const frond = new FrondSight(); expect(google(frond, { accounts }).error).toBeNull(); return saveCosts("s1", frond.rows()); };
    expect(await night(acme)).toMatchObject({ added: 3, changed: 0, removed: 0, same: 0 }); expect(await total()).toEqual({ rows: 3, amount: 897.46, clicks: 213, empty: 0 });
    expect(await night(acme)).toMatchObject({ added: 0, changed: 0, removed: 0, same: 3 });
    // Google took back what somebody clicked for fun, and one day costs nothing any more.
    const later = structuredClone(acme); later["123-456-7890"].rows = later["123-456-7890"].rows.filter(([, , date]) => date !== day(2)); later["123-456-7890"].rows[0][3] = 400;
    expect(await night(later)).toMatchObject({ added: 0, changed: 1, removed: 1, same: 1 }); expect(await total()).toMatchObject({ rows: 2, amount: 487.11 });
  });
  it("is what the endpoint takes, with the same answer", async () => {
    await makeSite("s1", { currency: "SEK" }); const key = await createKey("s1", "Google Ads script", "write"), frond = new FrondSight({ [key]: "SEK" }); expect(google(frond, { accounts: acme, set: { key } }).error).toBeNull();
    // The other 57 rows say that nothing was spent on that day, so there is nothing to save for them.
    for (const { url, body, key } of frond.calls) { const answer = await POST(new Request(url, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) })); expect(answer.status).toBe(200); expect(await answer.json()).toMatchObject({ saved: 3, errors: [] }); }
    expect(await total()).toMatchObject({ amount: 897.46 });
  });
});

describe("filling a script in", () => {
  it("writes the settings, and leaves the rest as it is", () => {
    const set: ScriptSettings = { address: "https://analytics.example.com/", key: "fs_write_abc", firstDay: "2026-01-01", accounts: { "123-456-7890": "fs_write_b" }, rates: { USD: 9.42 } };
    for (const platform of ["google", "microsoft"] as const) {
      const word = platform === "google" ? "const" : "var", text = fillScript(code[platform], set), names = ["FRONDSIGHT", "WRITE_KEY", "FIRST_DAY", "ACCOUNTS", "RATES"], rest = (text: string) => names.reduce((text, name) => text.replace(new RegExp(`^${word} ${name} = [^;]*;`, "m"), ""), text);
      const values = vm.runInNewContext(`${text}\n;({ FRONDSIGHT, WRITE_KEY, FIRST_DAY, ACCOUNTS, RATES, DAYS })`); expect({ ...values, ACCOUNTS: { ...values.ACCOUNTS }, RATES: { ...values.RATES } }).toEqual({ FRONDSIGHT: HERE, WRITE_KEY: "fs_write_abc", FIRST_DAY: "2026-01-01", ACCOUNTS: { "123-456-7890": "fs_write_b" }, RATES: { USD: 9.42 }, DAYS: 30 });
      expect(rest(text)).toBe(rest(code[platform])); expect(fillScript(code[platform], { address: HERE })).toBe(code[platform].replace(`'${HERE}'`, `"${HERE}"`));
    }
  });
  it("takes no setting that would break the script or lead it elsewhere", () => {
    const bad = (over: Partial<ScriptSettings>) => () => fillScript(code.google, { address: HERE, key: "fs_write_abc", ...over });
    expect(bad({ address: "" })).toThrow("Set the public address of FrondSight first."); expect(bad({ address: "javascript:alert(1)" })).toThrow(/public address/); expect(bad({ key: "x'; steal();" })).toThrow("That does not look like a key.");
    expect(bad({ firstDay: "2026-13-40" })).toThrow("Give the first day as 2026-01-01."); expect(bad({ accounts: { "x: 1": "" } })).toThrow(/is not the number of an account/); expect(bad({ rates: { USD: 0 } })).toThrow(/USD and 9.42/); expect(bad({ rates: { usd: 1 } })).toThrow(/USD and 9.42/);
    // Whatever stands in a value stays inside of it.
    expect(vm.runInNewContext(`${fillScript(code.google, { address: "https://analytics.example.com/$&';\"</script>", key: "fs_write_abc" })}\n;FRONDSIGHT`)).toBe("https://analytics.example.com/$&';%22%3C/script%3E"); expect(() => fillScript("var x = 1;", { address: HERE })).toThrow("There is no FRONDSIGHT in the script.");
  });
});
