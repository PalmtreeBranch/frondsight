import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cleanId, cleanProps, looksLikePhone, scrubPath } from "../lib/ingest/privacy.ts";
import { classify } from "../lib/ingest/channel.ts";
import { isBot, parseUa } from "../lib/ingest/client.ts";
import { countryOfZone } from "../lib/places/names.ts";
import { fromMinor } from "../lib/stripe/amounts.ts";
import { verifyStripe } from "../lib/stripe/record.ts";
import { walk, type FunnelRow } from "../lib/query/funnel-math.ts";
import { before, beside, byTheClock, chartPeriod, farther, localMidnight, namesPeriod, RANGE_OPTIONS, resolveRange, slotsOf, wholeDays, wholeHours } from "../lib/query/range.ts";
import { narrow } from "../lib/narrow.ts";
import { UNKNOWN } from "../lib/query/attribution.ts";
import { grantSql, parseMapping } from "../lib/sync/mapping.ts";
import { validSlackWebhook, renderSlack } from "../lib/alerts/notify.ts";
import { decrypt, encrypt, hashPassword, verifyPassword } from "../lib/core/secret.ts";

describe("privacy", () => {
  it("removes ids, tokens, queries and addresses from paths and keeps slugs", () => {
    expect(scrubPath("https://x.se/app/3f2b8c1e-1111-4222-8333-abcdefabcdef/calls?token=1#a")).toBe("/app/:id/calls");
    expect(scrubPath("/invite/eyJhbGciOiJIUzI1NiJ9.abc")).toBe("/invite/:id");
    expect(scrubPath("/b/Ab3dEf6hIj9kLmN0pQ")).toBe("/b/:id");
    expect(scrubPath("/orders/123456/")).toBe("/orders/:id");
    expect(scrubPath("/u/anna%40example.com")).toBe("/u/:redacted");
    expect(scrubPath("/blogg/hur-du-valjer-en-telefonsvarare-2026")).toBe("/blogg/hur-du-valjer-en-telefonsvarare-2026");
    expect(scrubPath("/")).toBe("/");
    expect(scrubPath("/r/sk_live4f8a9b2c1d")).toBe("/r/:id");
  });
  it("tells phone numbers from dates, prices and counts", () => {
    for (const value of ["+46701234567", "070-123 45 67", "0701234567", "19850101-1234"]) expect(looksLikePhone(value), value).toBe(true);
    for (const value of ["2026-12-22", "2026-12-22 10:00:00", "12345", "1499.00", "3", "pro"]) expect(looksLikePhone(value), value).toBe(false);
  });
  it("drops personal properties and keeps the rest", () => {
    const { props, dropped } = cleanProps({ plan: "pro", email: "a@b.se", note: "call anna@example.com", memo: "ring 070-123 45 67", when: "2026-01-01 10:00:00", seats: 3, nested: { a: 1 }, ok: true, empty: null });
    expect(props).toEqual({ plan: "pro", seats: 3, ok: true, when: "2026-01-01 10:00:00" });
    expect(dropped.sort()).toEqual(["email", "memo", "nested", "note"]);
    expect(cleanId("anna@example.com").rejected).toBe(true);
    expect(cleanId("org_123").id).toBe("org_123");
  });
  it("lets versions, dates, prices, times and your own numbers through, as a property and as an id", () => {
    const fine = ["1.24.3", "10.0.19045.3803", "2026.12.22", "2026-01-01 - 2026-03-31", "2026-0042", "3f2b8c1e-1111-4222-8333-abcdefabcdef", "1 499 kr", "1 499 000", "1200x800", "INV-2026-000123", "A-100-200-300", "00012345", "0-7645-2641-3", "12:30-14:00", "2026-12-22T10:00:00+01:00", "1797955835000", "v2.0.0-rc.1", "1,234,567.89", "50.1109, 8.6821", "Q1 2026", "cus_Nx1234567890ab", "ord 1234-5678"];
    for (const value of fine) { expect(cleanProps({ value }).props.value, value).toBe(value); expect(cleanId(value).id, value).toBe(value); }
  });
  it("stops what says who somebody is, wherever it stands", () => {
    const personal = ["anna@example.com", "+46 70 123 45 67", "0701234567", "08-123 456 78", "(555) 123-4567", "+1 (555) 123-4567", "19850101-1234", "850101-1234", "192.168.1.14", "0046701234567", "call 070-123 45 67 now", "mail anna@example.com today", "01.23.45.67.89"];
    for (const value of personal) { expect(cleanProps({ value }).dropped, value).toEqual(["value"]); expect(cleanId(value).rejected, value).toBe(true); }
    const mixed = { plan_name: "Pro", step_name: "x", template_name: "x", messages: 14, tokens: 1200, notes: 3, phone_verified: true, utm_content: "x", content_type: "json" };
    expect(cleanProps(mixed)).toEqual({ props: mixed, dropped: [] });
    for (const key of ["customer_name", "companyName", "guest-name", "Kundens namn", "contactEmail", "mejladress", "telefonnummer", "mobilnr", "personnummer", "gatuadress", "ip_address", "username", "access_token", "api key", "card_number", "message", "kommentar", "transcript"]) expect(cleanProps({ [key]: "x" }).dropped, key).toEqual([key]);
    expect(cleanProps({ phone: 46701234567, telefonnummer: 701234567 }).dropped).toEqual(["phone", "telefonnummer"]);
  });
  it("leaves long texts out instead of keeping their beginning", () => {
    expect(cleanProps({ reason: "a".repeat(200), story: "a".repeat(201) })).toEqual({ props: { reason: "a".repeat(200) }, dropped: ["story"] });
    expect(cleanProps({ reason: `${"a".repeat(150)}${"😀".repeat(50)}`, story: "😀".repeat(201) }).dropped).toEqual(["story"]);
    expect(cleanProps({ story: "a".repeat(201) }, false).props.story).toHaveLength(200);
  });
});

describe("channels", () => {
  it.each([
    [{}, "Direct"], [{ referrerHost: "google.se" }, "Organic search"], [{ referrerHost: "gemini.google.com" }, "AI assistants"], [{ referrerHost: "chatgpt.com" }, "AI assistants"], [{ source: "chatgpt.com" }, "AI assistants"],
    [{ clickId: "gclid", referrerHost: "google.com" }, "Paid search"], [{ clickId: "fbclid", referrerHost: "l.facebook.com" }, "Organic social"], [{ source: "facebook", medium: "cpc" }, "Paid social"], [{ source: "google", medium: "cpc" }, "Paid search"],
    [{ medium: "email", source: "loops" }, "Email"], [{ referrerHost: "blog.example.se" }, "Referral"], [{ source: "podcast" }, "Other campaign"], [{ referrerHost: "mail.google.com" }, "Email"], [{ referrerHost: "notgoogle.com" }, "Referral"],
    // Google leaves gclid out on iPhones, and an app says no referrer.
    [{ clickId: "gbraid", referrerHost: "google.com" }, "Paid search"], [{ clickId: "wbraid" }, "Paid search"], [{ clickId: "gad_source", source: "google" }, "Paid search"], [{ clickId: "msclkid", referrerHost: "bing.com" }, "Paid search"],
    [{ clickId: "ttclid", referrerHost: "tiktok.com" }, "Paid social"], [{ clickId: "li_fat_id", source: "linkedin", medium: "social" }, "Paid social"], [{ clickId: "fbclid", source: "facebook", medium: "paid" }, "Paid social"], [{ clickId: "epik" }, "Organic social"],
    // Written as part of the name.
    [{ source: "facebook_ads" }, "Paid social"], [{ source: "googleads", medium: "x" }, "Paid search"], [{ source: "adwords" }, "Paid search"], [{ source: "podcast-x", medium: "paid" }, "Other campaign"], [{ source: "leads", medium: "email" }, "Email"], [{ source: "downloads" }, "Other campaign"],
    // A source is a name or a site.
    [{ source: "facebook.com" }, "Organic social"], [{ source: "l.facebook.com", medium: "cpc" }, "Paid social"], [{ source: "google.com" }, "Organic search"], [{ source: "chatgpt" }, "AI assistants"], [{ source: "perplexity" }, "AI assistants"], [{ source: "google", medium: "organic" }, "Organic search"],
  ])("%o is %s", (touch, channel) => { expect(classify(touch)).toBe(channel); });
  it("knows every way people write that something was paid for", () => {
    for (const medium of ["cpc", "paid_search", "paid-search", "ppc", "cpa", "google_cpc", "banner", "display", "remarketing", "ads"]) expect(classify({ source: "google", medium }), medium).toBe("Paid search");
    for (const medium of ["paid", "paid_media", "paid-social", "sponsored", "cpm"]) expect(classify({ source: "meta", medium }), medium).toBe("Paid social");
    for (const medium of ["email", "story", "mcp", "audio", "roads", "cp"]) expect(classify({ source: "acme", medium }), medium).not.toMatch(/Paid/);
  });
});

describe("client", () => {
  it("reads device, browser and country, and spots bots", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    expect(parseUa(iphone)).toEqual({ os: "iOS", browser: "Safari", device: "Mobile" });
    expect(isBot("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)")).toBe(true);
    expect(isBot(iphone)).toBe(false);
    expect(countryOfZone("Europe/Stockholm")).toBe("SE");
    expect(countryOfZone("Asia/Tokyo")).toBe("JP");
    expect(countryOfZone("Nowhere/None")).toBe(null);
  });
});

describe("ranges", () => {
  it("finds local midnight across daylight saving changes", () => {
    expect(localMidnight(2026, 3, 29, "Europe/Stockholm").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(localMidnight(2026, 3, 30, "Europe/Stockholm").toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(localMidnight(2026, 10, 26, "Europe/Stockholm").toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });
  it("compares a running period with the same stretch before it", () => {
    const range = resolveRange({ range: "7d" }, "Europe/Stockholm", new Date("2026-12-22T09:00:00Z"));
    expect(range.from.toISOString()).toBe("2026-12-15T23:00:00.000Z");
    expect(range.previousFrom.toISOString()).toBe("2026-12-08T23:00:00.000Z");
    expect(range.previousTo.toISOString()).toBe("2026-12-15T09:00:00.000Z");
  });
  // What a period is, in the local time of its site, so that the tests below can be read.
  const zone = "Europe/Stockholm", local = (at: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" }).format(at);
  const spans = (input: Parameters<typeof resolveRange>[0], now: string, since: string | null = null) => { const range = resolveRange(input, zone, new Date(now), since ? new Date(since) : null); return [[range.from, range.to], [range.previousFrom, range.previousTo]].map(pair => pair.map(local).join(" > ")); };
  it("begins this week on a Monday, and this month and this year on their first day", () => {
    expect(spans({ range: "week" }, "2026-12-23T09:00:00Z")).toEqual(["2026-12-21 00:00 > 2026-12-23 10:00", "2026-12-14 00:00 > 2026-12-16 10:00"]);
    expect(spans({ range: "week" }, "2026-12-27T22:00:00Z")).toEqual(["2026-12-21 00:00 > 2026-12-27 23:00", "2026-12-14 00:00 > 2026-12-20 23:00"]);
    expect(spans({ range: "week" }, "2026-12-27T23:30:00Z")).toEqual(["2026-12-28 00:00 > 2026-12-28 00:30", "2026-12-21 00:00 > 2026-12-21 00:30"]);
    expect(spans({ range: "month" }, "2026-12-23T09:00:00Z")).toEqual(["2026-12-01 00:00 > 2026-12-23 10:00", "2026-11-01 00:00 > 2026-11-23 10:00"]);
    expect(spans({ range: "year" }, "2026-02-10T09:00:00Z")).toEqual(["2026-01-01 00:00 > 2026-02-10 10:00", "2025-01-01 00:00 > 2025-02-10 10:00"]);
    expect(spans({ range: "24h" }, "2026-12-23T09:40:00Z")).toEqual(["2026-12-22 11:00 > 2026-12-23 10:40", "2026-12-21 11:00 > 2026-12-22 10:40"]);
  });
  it("holds a whole month against a whole month, however long that was", () => {
    expect(spans({ from: "2026-03-01", to: "2026-03-31" }, "2026-12-23T09:00:00Z")).toEqual(["2026-03-01 00:00 > 2026-04-01 00:00", "2026-02-01 00:00 > 2026-03-01 00:00"]);
    expect(spans({ from: "2026-02-01", to: "2026-02-28" }, "2026-12-23T09:00:00Z")).toEqual(["2026-02-01 00:00 > 2026-03-01 00:00", "2026-01-01 00:00 > 2026-02-01 00:00"]);
    expect(spans({ from: "2025-01-01", to: "2025-12-31" }, "2026-12-23T09:00:00Z")).toEqual(["2025-01-01 00:00 > 2026-01-01 00:00", "2024-01-01 00:00 > 2025-01-01 00:00"]);
    // March 30 has no day in February to be held against, so it is held against all of February.
    expect(spans({ range: "month" }, "2026-03-30T09:00:00Z")).toEqual(["2026-03-01 00:00 > 2026-03-30 11:00", "2026-02-01 00:00 > 2026-03-01 00:00"]);
    expect(spans({ range: "12m" }, "2026-12-23T09:00:00Z")).toEqual(["2026-01-01 00:00 > 2026-12-23 10:00", "2025-01-01 00:00 > 2025-12-23 10:00"]);
    // From the first to a day in the middle is not a whole month.
    expect(spans({ from: "2026-03-01", to: "2026-03-30" }, "2026-12-23T09:00:00Z")[1]).toBe("2026-01-30 00:00 > 2026-03-01 00:00");
  });
  it("holds a period against the same days a year earlier, or against nothing", () => {
    expect(spans({ range: "7d", versus: "year" }, "2026-12-23T09:00:00Z")).toEqual(["2026-12-17 00:00 > 2026-12-23 10:00", "2025-12-17 00:00 > 2025-12-23 10:00"]);
    expect(spans({ from: "2028-02-01", to: "2028-02-29", versus: "year" }, "2028-12-23T09:00:00Z")[1]).toBe("2027-02-01 00:00 > 2027-03-01 00:00");
    expect(spans({ from: "2028-02-29", to: "2028-02-29", versus: "year" }, "2028-12-23T09:00:00Z")[1]).toBe("2027-03-01 00:00 > 2027-03-02 00:00");
    expect(spans({ from: "2025-01-01", to: "2026-11-30", versus: "year" }, "2026-12-23T09:00:00Z")[1]).toBe("2024-01-01 00:00 > 2025-12-01 00:00");
    const alone = resolveRange({ range: "7d", versus: "none" }, zone, new Date("2026-12-23T09:00:00Z"));
    expect([alone.versus, alone.previousFrom, alone.previousTo]).toEqual(["none", alone.from, alone.from]);
    expect(resolveRange({ range: "7d", versus: "sideways" }, zone).versus).toBe("before");
  });
  it("counts days and not hours where the clocks change", () => {
    // October 25 has 25 hours, March 29 has 23.
    expect(spans({ from: "2026-10-20", to: "2026-10-26" }, "2026-12-23T09:00:00Z")).toEqual(["2026-10-20 00:00 > 2026-10-27 00:00", "2026-10-13 00:00 > 2026-10-20 00:00"]);
    expect(spans({ range: "today" }, "2026-10-25T22:30:00Z")).toEqual(["2026-10-25 00:00 > 2026-10-25 23:30", "2026-10-24 00:00 > 2026-10-25 00:30"]);
    expect(spans({ range: "30d" }, "2026-04-10T09:00:00Z")[1]).toBe("2026-02-10 00:00 > 2026-03-11 11:00");
    const day = resolveRange({ from: "2026-10-25", to: "2026-10-25" }, zone, new Date("2026-12-23T09:00:00Z"));
    expect([slotsOf(day, zone).length, slotsOf(before(day), zone).length]).toEqual([25, 24]);
  });
  it("lets all time begin with the first thing that happened, and compares it with nothing", () => {
    const all = resolveRange({ range: "all", versus: "year" }, zone, new Date("2026-12-23T09:00:00Z"), new Date("2024-05-06T21:00:00Z"));
    expect([local(all.from), all.versus, all.bucket, all.buckets]).toEqual(["2024-05-06 00:00", "none", "month", ["week", "month"]]);
    expect(local(resolveRange({ range: "all" }, zone, new Date("2026-12-23T09:00:00Z")).from)).toBe("2026-12-23 00:00");
  });
  it("cuts a chart as it was asked to where that gives neither too many points nor too few", () => {
    const at = new Date("2026-12-23T09:00:00Z"), cut = (input: object) => { const { bucket, buckets } = resolveRange(input, zone, at); return [bucket, ...buckets]; };
    expect(cut({ range: "24h" })).toEqual(["hour", "hour"]);
    expect(cut({ range: "7d" })).toEqual(["day", "hour", "day"]);
    expect(cut({ range: "7d", per: "hour" })).toEqual(["hour", "hour", "day"]);
    expect(cut({ range: "30d", per: "week" })).toEqual(["week", "day", "week"]);
    expect(cut({ range: "30d", per: "hour" })).toEqual(["day", "day", "week"]);
    expect(cut({ range: "12m" })).toEqual(["month", "day", "week", "month"]);
    expect(cut({ range: "12m", per: "day" })[0]).toBe("day");
    expect(cut({ from: "2026-05-01", to: "2026-05-01", per: "month" })).toEqual(["hour", "hour"]);
    // No period and no cut makes more points than a chart can show.
    for (const key of ["24h", "7d", "30d", "90d", "12m", "week", "month", "year", "all"]) for (const per of ["hour", "day", "week", "month"]) {
      const range = resolveRange({ range: key, per }, zone, at, new Date("2009-01-01T00:00:00Z"));
      expect(slotsOf(range, zone).length, `${key} ${per}`).toBeLessThanOrEqual(410);
    }
  });
  it("leads to the period before and back again", () => {
    const now = new Date("2026-12-23T09:00:00Z"), go = (input: { range?: string | null; from?: string | null; to?: string | null }, ...way: (-1 | 1)[]) => { let at: ReturnType<typeof beside> = { range: null, from: null, to: null, ...input }; for (const direction of way) at = at && beside(resolveRange(at, zone, now), direction, zone, now); return at; };
    expect(go({ range: "month" }, -1)).toEqual({ range: "custom", from: "2026-11-01", to: "2026-11-30" });
    expect(go({ range: "month" }, -1, -1)).toEqual({ range: "custom", from: "2026-10-01", to: "2026-10-31" });
    expect(go({ range: "month" }, -1, -1, 1, 1)).toEqual({ range: "month", from: null, to: null });
    expect(go({ range: "week" }, -1)).toEqual({ range: "custom", from: "2026-12-14", to: "2026-12-20" });
    expect(go({ range: "week" }, -1, 1)).toEqual({ range: "week", from: null, to: null });
    expect(go({ range: "year" }, -1)).toEqual({ range: "custom", from: "2025-01-01", to: "2025-12-31" });
    expect(go({ range: "today" }, -1)).toEqual({ range: "yesterday", from: null, to: null });
    expect(go({ range: "today" }, -1, -1, 1, 1)).toEqual({ range: "today", from: null, to: null });
    expect(go({ range: "24h" }, -1)).toEqual({ range: "yesterday", from: null, to: null });
    expect(go({}, -1)).toEqual({ range: "custom", from: "2026-10-25", to: "2026-11-23" });
    // The address names the usual period too, or the one that was chosen the last time would come (remember.ts).
    expect(go({}, -1, 1)).toEqual({ range: "30d", from: null, to: null });
    for (const range of ["today", "24h", "week", "month", "year", "7d", "30d", "12m"]) expect(go({ range }, 1), range).toBeNull();
    expect([go({ range: "all" }, -1), go({ range: "all" }, 1)]).toEqual([null, null]);
  });
  it("shows the last 30 minutes minute by minute, and months from the first of one", () => {
    const now = "2026-12-23T09:00:40Z", half = resolveRange({ range: "30m" }, zone, new Date(now)), slots = slotsOf(half, zone);
    expect(spans({ range: "30m" }, now)).toEqual(["2026-12-23 09:31 > 2026-12-23 10:00", "2026-12-23 09:01 > 2026-12-23 09:30"]);
    expect([half.bucket, half.buckets, slots.length, slots[0].at, slots.at(-1)!.at, byTheClock(half)]).toEqual(["minute", ["minute"], 30, "2026-12-23T09:31", "2026-12-23T10:00", true]);
    expect(spans({ range: "30m", versus: "year" }, now)[1]).toBe("2025-12-23 09:31 > 2025-12-23 10:00");
    expect(spans({ range: "3m" }, now)).toEqual(["2026-10-01 00:00 > 2026-12-23 10:00", "2026-07-01 00:00 > 2026-09-22 11:00"]);
    expect(spans({ range: "6m" }, now)).toEqual(["2026-07-01 00:00 > 2026-12-23 10:00", "2026-01-01 00:00 > 2026-06-25 12:00"]);
    expect(RANGE_OPTIONS.filter(({ key }) => byTheClock(resolveRange({ range: key }, zone, new Date(now)))).map(({ key }) => key)).toEqual(["30m"]);
  });
  it("opens a stretch by the clock, up to three hours of it by the minute", () => {
    const now = "2026-12-23T09:00:00Z", at = (from: string, to: string, more = {}) => resolveRange({ from, to, ...more }, zone, new Date(now));
    expect(spans({ from: "2026-12-10T13:00:00Z", to: "2026-12-10T14:00:00Z" }, now)).toEqual(["2026-12-10 14:00 > 2026-12-10 15:00", "2026-12-10 13:00 > 2026-12-10 14:00"]);
    expect(spans({ from: "2026-12-10T13:00:00Z", to: "2026-12-10T14:00:00Z", versus: "year" }, now)[1]).toBe("2025-12-10 14:00 > 2025-12-10 15:00");
    // From one hour to the same hour is held against the days before, also where the clocks change in between.
    expect(spans({ from: "2026-10-25T09:00:00+01:00", to: "2026-10-26T09:00:00+01:00" }, now)).toEqual(["2026-10-25 09:00 > 2026-10-26 09:00", "2026-10-24 09:00 > 2026-10-25 09:00"]);
    // One that goes on is held against as much of the hour before.
    expect(spans({ from: "2026-12-23T09:40:00+01:00", to: "2026-12-23T10:40:00+01:00" }, now)).toEqual(["2026-12-23 09:40 > 2026-12-23 10:00", "2026-12-23 08:40 > 2026-12-23 09:00"]);
    expect([at("2026-12-10T13:00Z", "2026-12-10T16:00Z"), at("2026-12-10T13:00Z", "2026-12-10T16:00Z", { per: "hour" }), at("2026-12-10T13:00Z", "2026-12-10T16:01Z"), at("2026-12-10T13:00Z", "2026-12-10T16:01Z", { per: "minute" }), at("2026-12-10", "2026-12-10", { per: "minute" })].map(range => range.bucket)).toEqual(["minute", "hour", "hour", "hour", "hour"]);
    expect([at("2026-12-10T13:00Z", "2026-12-10T14:30Z").label, at("2026-12-10T21:00Z", "2026-12-11T02:00Z").label]).toEqual(["2026-12-10, 14:00 to 15:30", "2026-12-10, 22:00 to 2026-12-11, 03:00"]);
    // Whole days are whole days, however they are written, and a plus sign that became a space still is one.
    expect([at("2026-12-09T23:00Z", "2026-12-10T23:00Z").label, at("2026-11-01T00:00:00 01:00", "2026-12-01T00:00:00 01:00").label, byTheClock(at("2026-12-09T23:00Z", "2026-12-10T23:00Z"))]).toEqual(["2026-12-10", "November 2026", false]);
    // A time without a zone could mean two moments, and one that ends before it begins none.
    for (const [from, to] of [["2026-12-10T13:00", "2026-12-10T14:00"], ["2026-12-10T14:00Z", "2026-12-10T13:00Z"], ["2026-13-10T14:00Z", "2026-13-10T15:00Z"], ["2026-12-10T14:00Z", ""], ["2026-12-10T14:00Z; drop", "2026-12-10T15:00Z"]]) expect(at(from, to).key, from).toBe("30d");
    expect([["2026-12-10T13:00Z", "2026-12-10"], ["2026-12-10T13:00", "2026-12-10"]].map(([from, to]) => namesPeriod({ from, to }))).toEqual([true, false]);
  });
  it("goes from one stretch of the clock to the next, and back to the last 30 minutes", () => {
    const now = new Date("2026-12-23T09:00:40Z"), step = (input: object, direction: -1 | 1) => beside(resolveRange(input, zone, now), direction, zone, now);
    expect(step({ range: "30m" }, -1)).toEqual({ range: "custom", from: "2026-12-23T08:01Z", to: "2026-12-23T08:31Z" }); expect(step({ range: "30m" }, 1)).toBeNull();
    expect(step({ from: "2026-12-23T08:01Z", to: "2026-12-23T08:31Z" }, 1)).toEqual({ range: "30m", from: null, to: null });
    // Two minutes later that is still the way back.
    expect(beside(resolveRange({ from: "2026-12-23T08:01Z", to: "2026-12-23T08:31Z" }, zone, new Date("2026-12-23T09:03:10Z")), 1, zone, new Date("2026-12-23T09:03:10Z"))).toMatchObject({ range: "30m" });
    expect(step({ from: "2026-12-10T13:00Z", to: "2026-12-10T14:00Z" }, -1)).toEqual({ range: "custom", from: "2026-12-10T12:00Z", to: "2026-12-10T13:00Z" });
    expect(step({ from: "2026-12-23T08:00Z", to: "2026-12-23T09:00Z" }, 1)).toEqual({ range: "custom", from: "2026-12-23T09:00Z", to: "2026-12-23T10:00Z" });
    expect(step({ from: "2026-12-23T09:00Z", to: "2026-12-23T10:00Z" }, 1)).toBeNull();
    // From nine to nine stays from nine to nine when the clocks change.
    expect(step({ from: "2026-10-24T09:00:00+02:00", to: "2026-10-25T09:00:00+01:00" }, -1)).toEqual({ range: "custom", from: "2026-10-23T07:00Z", to: "2026-10-24T07:00Z" });
  });
  it("widens a stretch for what is counted by the hour or by the day, and leaves days alone", () => {
    const now = new Date("2026-12-23T09:10:40Z"), at = (input: object) => resolveRange(input, zone, now), hours = (input: object) => { const range = wholeHours(at(input), zone, now); return `${local(range.from)} > ${local(range.to)} ${range.bucket}`; };
    expect(hours({ range: "30m" })).toBe("2026-12-23 09:00 > 2026-12-23 10:10 hour"); expect(hours({ from: "2026-12-10T13:20Z", to: "2026-12-10T14:00Z" })).toBe("2026-12-10 14:00 > 2026-12-10 15:00 hour");
    expect(wholeDays(at({ range: "30m", versus: "none" }), zone, now)).toMatchObject({ label: "2026-12-23", versus: "none" }); expect(wholeDays(at({ from: "2026-12-10T21:00Z", to: "2026-12-11T02:00Z" }), zone, now).label).toBe("2026-12-10 to 2026-12-11");
    for (const input of [{ range: "7d" }, { range: "24h" }, { from: "2026-12-01", to: "2026-12-05" }]) { const range = at(input); expect(wholeHours(range, zone, now)).toBe(range); expect(wholeDays(range, zone, now)).toBe(range); }
    const whole = at({ from: "2026-12-10T13:00Z", to: "2026-12-10T15:00Z" }); expect(wholeHours(whole, zone, now)).toBe(whole);
    // Nobody who only has a link gets as close as a minute.
    expect([farther({ range: "30m" }), farther({ range: "custom", from: "2026-12-10T13:20Z", to: "2026-12-10T13:25Z", per: "minute" }), farther({ range: "7d", per: "hour" })]).toEqual([{ range: "24h" }, { range: "custom", from: "2026-12-10", to: "2026-12-10", per: null }, { range: "7d", per: "hour" }]);
  });
  it("tells a chart where its first point begins when that can be opened", () => {
    const now = new Date("2026-12-23T09:10:40Z"), start = (input: object) => { const { start, renews } = chartPeriod(resolveRange(input, zone, now), zone); return [start && new Date(start).toISOString(), renews]; };
    expect(start({ range: "today" })).toEqual(["2026-12-22T23:00:00.000Z", undefined]); expect(start({ range: "30m" })).toEqual(["2026-12-23T08:41:00.000Z", true]); expect(start({ range: "30d" })).toEqual([undefined, undefined]);
  });
  it("accepts custom dates and ignores nonsense", () => {
    expect(resolveRange({ from: "2026-11-01", to: "2026-11-30" }, "UTC", new Date("2026-12-22T09:00:00Z")).to.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(resolveRange({ from: "2026-12-01", to: "2026-11-30" }, "UTC").key).toBe("30d");
    expect(resolveRange({ range: "drop table" }, "UTC").key).toBe("30d");
    expect(resolveRange({ from: "2026-11-01", to: "2026-11-30" }, "UTC", new Date("2026-12-22T09:00:00Z")).label).toBe("November 2026");
    expect(resolveRange({ from: "2025-01-01", to: "2025-12-31" }, "UTC", new Date("2026-12-22T09:00:00Z")).label).toBe("2025");
    expect(resolveRange({ from: "2025-02-01", to: "2026-01-31" }, "UTC", new Date("2026-12-22T09:00:00Z")).label).toBe("2025-02-01 to 2026-01-31");
  });
});

/** The slow, obvious definition: try every way to pick events in order. */
function bruteForce(rows: FunnelRow[], steps: number, windowMs: number, from: number, to: number): number {
  let best = 0;
  const go = (index: number, step: number, start: number) => {
    best = Math.max(best, step);
    if (step === steps) return;
    for (let i = index; i < rows.length; i++) {
      if (!(rows[i].mask & (1 << step))) continue;
      if (step === 0 ? rows[i].at >= from && rows[i].at < to : rows[i].at - start <= windowMs) go(i + 1, step + 1, step === 0 ? rows[i].at : start);
    }
  };
  go(0, 0, 0);
  return best;
}

describe("funnels", () => {
  const row = (entity: string, at: number, ...steps: number[]): FunnelRow => ({ entity, at, mask: steps.reduce((sum, step) => sum | (1 << step), 0) });
  const all = { from: 0, to: 1000 };
  it("agrees with a brute force search on random data", () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let deep = 0;
    for (let round = 0; round < 3000; round++) {
      const steps = 2 + Math.floor(random() * 3), windowMs = 5 + Math.floor(random() * 40);
      const rows = Array.from({ length: 1 + Math.floor(random() * 9) }, () => row("a", Math.floor(random() * 60), ...Array.from({ length: steps }, (_, i) => i).filter(() => random() < .4))).filter(item => item.mask);
      rows.sort((a, b) => a.at - b.at || (a.mask & -a.mask) - (b.mask & -b.mask));
      const from = Math.floor(random() * 10), to = 40;
      const got = walk(rows, steps, windowMs, { from, to })[0]?.reached ?? 0, want = bruteForce(rows, steps, windowMs, from, to);
      expect(got, JSON.stringify({ rows, steps, windowMs, from })).toBe(want);
      if (want > 1) deep++;
    }
    expect(deep).toBeGreaterThan(500);
  });
  it("does not count one event for two steps, and accepts equal timestamps", () => {
    expect(walk([row("a", 1, 0, 1)], 2, 100, all)[0].reached).toBe(1);
    expect(walk([row("a", 1, 0, 1), row("a", 2, 0, 1)], 2, 100, all)[0].reached).toBe(2);
    expect(walk([row("a", 1, 0), row("a", 1, 1)], 2, 100, all)[0].reached).toBe(2);
  });
  it("measures from the first success and the latest failed attempt", () => {
    expect(walk([row("a", 1, 0), row("a", 5, 1), row("a", 50, 1)], 2, 100, all)[0].times).toEqual([1, 5]);
    expect(walk([row("a", 1, 0), row("a", 500, 0)], 2, 100, all)[0].entered).toBe(500);
  });
  it("supports milestones that arrive out of order", () => {
    const rows = [row("a", 5, 1), row("a", 10, 0), row("a", 12, 2)];
    expect(walk(rows, 3, 100, all, "any")[0].reached).toBe(3);
    expect(walk(rows, 3, 100, all)[0].reached).toBe(1);
  });
  it("keeps entities apart", () => { expect(walk([row("a", 1, 0), row("b", 2, 1), row("b", 3, 0)], 2, 100, all).map(item => [item.entity, item.reached])).toEqual([["a", 1], ["b", 1]]); });
});

describe("a click on a row", () => {
  const link = { id: "l1", utm_source: "newsletter", utm_medium: "email", utm_campaign: "spring", utm_content: null, utm_term: null }, none = { saved: [] };
  it("keeps to that row, and splits it by what is worth knowing next", () => {
    expect(narrow("channel", "Paid search", {}, none)).toEqual({ channel: "Paid search", by: "utm_source" });
    expect(narrow("channel", "Organic search", {}, none)).toMatchObject({ by: "referrer" });
    expect(narrow("channel", "Direct", {}, none)).toMatchObject({ by: "entry" });
    expect(narrow("utm_source", "google", {}, none)).toMatchObject({ utm_source: "google", by: "utm_campaign" });
    // The channel is what the page is split by when the address says nothing.
    expect(narrow("country", "SE", { entry: "/", country: "SE" } as any, none)).toEqual({ country: "SE", by: "channel" });
  });
  it("never splits by something that has one value left", () => {
    expect(narrow("channel", "Paid search", { utm_source: "google" } as any, none)).toMatchObject({ by: "utm_campaign" });
    expect(narrow("utm_term", "table", { entry: "/", channel: "Paid search", country: "SE", device: "mobile" } as any, none)).toEqual({ utm_term: "table", by: "utm_term" });
  });
  it("opens a saved link by its tags, and goes nowhere from what is not known", () => {
    expect(narrow("link", "l1", {}, { saved: [link] })).toEqual({ utm_source: "newsletter", utm_medium: "email", utm_campaign: "spring", utm_content: null, utm_term: null, by: "entry" });
    expect(narrow("link", "gone", {}, { saved: [link] })).toBeNull(); expect(narrow("channel", UNKNOWN, {}, none)).toBeNull();
  });
});

describe("stripe", () => {
  it("checks the signature and its age", () => {
    const body = '{"id":"evt_1"}', now = 1_790_000_000_000, t = now / 1000, sign = (time: number) => `t=${time},v1=${createHmac("sha256", "whsec_x").update(`${time}.${body}`).digest("hex")}`;
    expect(verifyStripe(body, sign(t), "whsec_x", now)).toBe(true);
    expect(verifyStripe(body + " ", sign(t), "whsec_x", now)).toBe(false);
    expect(verifyStripe(body, sign(t - 600), "whsec_x", now)).toBe(false);
    expect(verifyStripe(body, null, "whsec_x", now)).toBe(false);
  });
  it("knows currencies without decimals", () => { expect(fromMinor(149900, "SEK")).toBe(1499); expect(fromMinor(500, "JPY")).toBe(500); expect(fromMinor(1500, "KWD")).toBe(1.5); expect(fromMinor(500, "UGX")).toBe(5); expect(fromMinor(500, "ISK")).toBe(5); });
});

describe("mapping", () => {
  const good = { events: [{ name: "calls", table: "calls", id: "id", cursor: "created_at", event: "call", time: "created_at", account: "org_id" }] };
  it("points at the exact mistake", () => {
    expect(() => parseMapping({ events: [{ ...good.events[0], sql: "drop" }] })).toThrow(/events\[0\]\.sql: is not a known setting/);
    expect(() => parseMapping({ events: [{ ...good.events[0], account: undefined }] })).toThrow(/needs "account"/);
    expect(() => parseMapping({ events: [good.events[0], good.events[0]] })).toThrow(/used twice/);
    expect(() => parseMapping({})).toThrow(/no streams/);
  });
  it("grants only the listed columns and quotes every name", () => {
    const text = grantSql(parseMapping({ events: [{ ...good.events[0], table: 'public.we"ird', props: { x: "co;l" } }] }), { rls: true });
    expect(text).toContain('grant select ("id", "created_at", "org_id", "co;l") on "public"."we""ird" to "frondsight_reader";');
    expect(text).toContain("for select to");
  });
});

describe("secrets and messages", () => {
  it("round-trips and fails closed", async () => {
    expect(decrypt(encrypt("https://hooks.slack.com/x"))).toBe("https://hooks.slack.com/x");
    expect(decrypt("bm9wZQ==")).toBe(null);
    const hash = await hashPassword("correct horse");
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong", hash)).toBe(false);
  });
  it("only posts to Slack and escapes its markup", () => {
    expect(validSlackWebhook("https://hooks.slack.com/services/T/B/x")).toBe(true);
    for (const url of ["http://hooks.slack.com/services/T/B/x", "https://hooks.slack.com.evil.io/services/x", "https://hooks.slack.com@evil.io/services/x", "http://169.254.169.254/"]) expect(validSlackWebhook(url)).toBe(false);
    expect(renderSlack({ subject: "<!channel>", intro: "", lines: [] }).text).toContain("&lt;!channel&gt;");
  });
});
