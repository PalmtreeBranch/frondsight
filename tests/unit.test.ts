import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOTS } from "../lib/bots/data.ts";
import { cleanId, cleanProps, looksLikePhone, scrubPath } from "../lib/ingest/privacy.ts";
import { classify } from "../lib/ingest/channel.ts";
import { isBot, parseUa } from "../lib/ingest/client.ts";
import { countryOfZone } from "../lib/places/names.ts";
import { fromMinor } from "../lib/stripe/amounts.ts";
import { verifyStripe } from "../lib/stripe/record.ts";
import { walk, type FunnelRow } from "../lib/query/funnel-math.ts";
import { before, beside, byTheClock, chartPeriod, farther, isoDate, localMidnight, namesPeriod, RANGE_OPTIONS, resolveRange, slotsOf, wholeDays, wholeHours } from "../lib/query/range.ts";
import { narrow } from "../lib/narrow.ts";
import { accountName } from "../lib/names.ts";
import { UNKNOWN } from "../lib/query/attribution.ts";
import { grantSql, parseMapping } from "../lib/sync/mapping.ts";
import { decrypt, encrypt, hashPassword, verifyPassword } from "../lib/core/secret.ts";

describe("privacy", () => {
  it("removes ids, tokens, queries and addresses from paths and keeps slugs", () => {
    expect(scrubPath("https://x.se/app/3f2b8c1e-1111-4222-8333-abcdefabcdef/calls?token=1#a")).toBe("/app/:id/calls");
    expect(scrubPath("/invite/eyJhbGciOiJIUzI1NiJ9.abc")).toBe("/invite/:id");
    expect(scrubPath("/b/Ab3dEf6hIj9kLmN0pQ")).toBe("/b/:id");
    expect(scrubPath("/app/frondsight_id_s1_49232860897379240012899640373301210841_my0jp97y")).toBe("/app/:id");
    expect(scrubPath("/orders/123456/")).toBe("/orders/:id");
    expect(scrubPath("/u/anna%40example.com")).toBe("/u/:redacted");
    expect(scrubPath("/blogg/hur-du-valjer-en-telefonsvarare-2026")).toBe("/blogg/hur-du-valjer-en-telefonsvarare-2026");
    expect(scrubPath("/")).toBe("/");
    expect(scrubPath("/r/sk_live4f8a9b2c1d")).toBe("/r/:id");
  });
  it("cuts out a code with a time tied to it, and leaves the words beside a code", () => {
    const code = "9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d";
    // Django's link for a new password, with and without its page, and Shopify's link to a new account.
    for (const path of [`/reset/MQ/c5f3ab-${code}`, `/accounts/password/reset/key/1a-c5f3ab-${code}/`]) expect(scrubPath(path), path).toMatch(/^\/(reset\/MQ|accounts\/password\/reset\/key)\/:id$/);
    expect(scrubPath(`/account/activate/7601314889798/${code}-1735040000`)).toBe("/account/activate/:id/:id"); expect(scrubPath(`/verify/${code}_${code}`)).toBe("/verify/:id");
    expect(scrubPath("/product/blue-rope-507f1f77bcf86cd799439011")).toBe("/product/blue-rope-:id"); expect(scrubPath(`/f/report.${code}.${code}.pdf`)).toBe("/f/report.:id.:id.pdf"); expect(scrubPath(`/blogg/över-en-${code}`)).toBe("/blogg/över-en-:id");
    for (const path of ["/colour/facade-decade-effaced", "/blog/2026-12-24-news", "/v/1.2.3", "/a/deadbeef-cafe"]) expect(scrubPath(path)).toBe(path);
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
    const fine = ["1.24.3", "10.0.19045.3803", "2026.12.22", "2026-01-01 - 2026-03-31", "2026-0042", "3f2b8c1e-1111-4222-8333-abcdefabcdef", "1 499 kr", "1 499 000", "1200x800", "INV-2026-000123", "A-100-200-300", "00012345", "0-7645-2641-3", "12:30-14:00", "2026-12-22T10:00:00+01:00", "1797955835000", "v2.0.0-rc.1", "1,234,567.89", "50.1109, 8.6821", "Q1 2026", "cus_Nx1234567890ab", "ord 1234-5678", "12::34", "23ab::12", "fd12::34", "2026:12:31", "12:34:56:78:9a:bc"];
    for (const value of fine) { expect(cleanProps({ value }).props.value, value).toBe(value); expect(cleanId(value).id, value).toBe(value); }
  });
  it("stops what says who somebody is, wherever it stands", () => {
    const personal = ["anna@example.com", "+46 70 123 45 67", "0701234567", "08-123 456 78", "(555) 123-4567", "+1 (555) 123-4567", "19850101-1234", "850101-1234", "192.168.1.14", "0046701234567", "call 070-123 45 67 now", "mail anna@example.com today", "01.23.45.67.89", "2a00:1450:4001:82a::200e", "2001:0db8:85a3:0000:0000:8a2e:0370:7334", "2001:db8::7", "::ffff:203.0.113.9", "fd12:3456:789a:1::1", "fe80::1ff:fe23:4567:890a%eth0"];
    for (const value of personal) { expect(cleanProps({ value }).dropped, value).toEqual(["value"]); expect(cleanId(value).rejected, value).toBe(true); }
    // As short as a version: a property can be one, an id cannot.
    for (const value of ["1.2.3.4", "192.0.2.9", "10.0.0.5"]) { expect(cleanProps({ value }).props.value, value).toBe(value); expect(cleanId(value).rejected, value).toBe(true); expect(cleanId(value, false).id, value).toBe(value); }
    const mixed = { plan_name: "Pro", company_name: "Acme", organization_name: "Acme", org_name: "Acme", companyName: "Acme", step_name: "x", template_name: "x", messages: 14, tokens: 1200, notes: 3, phone_verified: true, utm_content: "x", content_type: "json" };
    expect(cleanProps(mixed)).toEqual({ props: mixed, dropped: [] });
    for (const key of ["customer_name", "account_name", "guest-name", "Kundens namn", "contactEmail", "mejladress", "telefonnummer", "mobilnr", "personnummer", "gatuadress", "ip_address", "username", "access_token", "api key", "card_number", "message", "kommentar", "transcript"]) expect(cleanProps({ [key]: "x" }).dropped, key).toEqual([key]);
    expect(cleanProps({ phone: 46701234567, telefonnummer: 701234567 }).dropped).toEqual(["phone", "telefonnummer"]);
  });
  it("leaves long texts out instead of keeping their beginning", () => {
    expect(cleanProps({ reason: "a".repeat(255), story: "a".repeat(256) })).toMatchObject({ props: { reason: "a".repeat(255) }, dropped: ["story"] });
    // Counted the way people count, and kept whole.
    const smiles = `${"a".repeat(155)}${"😀".repeat(100)}`;
    expect(cleanProps({ reason: smiles, story: "😀".repeat(256) })).toMatchObject({ props: { reason: smiles }, dropped: ["story"] });
    expect(cleanProps({ story: "a".repeat(256) }, false).props.story).toHaveLength(255); expect(cleanProps({ story: "😀".repeat(300) }, false).props.story).toBe("😀".repeat(255));
  });
  it("says why it left something out", () => {
    const { props, why } = cleanProps({ email: "x", note_to_self: "jo@example.com", story: "a".repeat(256), list: [1], "jo@example.com": 1, nothing: undefined, plan: "pro", ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p${i}`, i])) });
    expect([...why!]).toEqual([["email", "personal"], ["note_to_self", "personal"], ["story", "long"], ["list", "kind"], ["(a personal key)", "personal"], ["p29", "many"]]); expect(Object.keys(props)).toHaveLength(30);
    expect(cleanProps({ plan: "pro" }).why).toBeUndefined();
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
    for (const medium of ["cpc", "paid_search", "paid-search", "ppc", "cpa", "google_cpc", "cpm", "remarketing", "ads"]) expect(classify({ source: "google", medium }), medium).toBe("Paid search");
    for (const medium of ["paid", "paid_media", "paid-social", "sponsored", "cpm", "display", "banner"]) expect(classify({ source: "meta", medium }), medium).toBe("Paid social");
    for (const medium of ["email", "story", "mcp", "audio", "roads", "cp"]) expect(classify({ source: "acme", medium }), medium).not.toMatch(/Paid/);
  });
  it("puts banners into a channel of their own, unless a social network shows them", () => {
    for (const touch of [{ source: "acme", medium: "display" }, { source: "google", medium: "Display" }, { medium: "banner", referrerHost: "news.example" }, { source: "taboola", medium: "cpm" }, { source: "acme", medium: "native-cpm" }, { source: "google-ads", medium: "banner" }]) expect(classify(touch), JSON.stringify(touch)).toBe("Display");
    for (const [touch, channel] of [[{ source: "facebook", medium: "display" }, "Paid social"], [{ medium: "banner", referrerHost: "instagram.com" }, "Paid social"], [{ source: "bing.com", medium: "cpm" }, "Paid search"], [{ source: "google", medium: "display", clickId: "gclid" }, "Paid search"], [{ source: "acme", medium: "displays" }, "Other campaign"]] as const) expect(classify(touch), JSON.stringify(touch)).toBe(channel);
  });
});

describe("client", () => {
  it("reads device, browser and country, and spots bots", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    expect(parseUa(iphone)).toEqual({ os: "iOS", browser: "Safari", device: "Mobile" });
    expect(isBot("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)")).toBe(true);
    expect(isBot(iphone)).toBe(false); expect(isBot("")).toBe(true); expect(isBot("Mozilla/5.0")).toBe(true);
    expect(countryOfZone("Europe/Stockholm")).toBe("SE");
    expect(countryOfZone("Asia/Tokyo")).toBe("JP");
    expect(countryOfZone("Nowhere/None")).toBe(null);
  });
  it("knows every bot of the list that has a name, and takes no person and no app for one", () => {
    const people: string[] = JSON.parse(readFileSync(new URL("bots/people.json", import.meta.url), "utf8")); expect(people.length).toBeGreaterThan(50); expect(people.filter(isBot)).toEqual([]);
    expect(BOTS.filter(bot => bot.agent && bot.match.length && !isBot(bot.agent)).map(bot => bot.id)).toEqual([]);
    for (const [agent, os] of [["okhttp/4.12.0", "Android"], ["okhttp/5.0.0-alpha.14", "Android"], ["Dart/3.5 (dart:io)", "Other"], ["ktor-client", "Other"], ["Acme%20Shop/42 CFNetwork/3826.500.131 Darwin/25.0.0", "iOS"]]) { expect(isBot(agent), agent).toBe(false); expect(parseUa(agent), agent).toEqual({ os, browser: "App", device: "Mobile" }); }
    for (const agent of ["okhttpbot/1.0 (+https://example.com/bot)", "Dartmouth/1.0", "python-requests/2.32.0 okhttp"]) expect(isBot(agent), agent).toBe(true);
  });
});

describe("ranges", () => {
  it("finds local midnight across daylight saving changes", () => {
    expect(localMidnight(2026, 3, 29, "Europe/Stockholm").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(localMidnight(2026, 3, 30, "Europe/Stockholm").toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect(localMidnight(2026, 10, 26, "Europe/Stockholm").toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });
  it("begins a day with its first moment where the clocks change at midnight", () => {
    // Over midnight they jump from 0:00 to 1:00, and there is no midnight. An hour before it is still the evening of the day before.
    for (const [day, zone, begins] of [["2026-09-06", "America/Santiago", "2026-09-06T04:00"], ["2026-03-08", "America/Havana", "2026-03-08T05:00"], ["2026-03-29", "Atlantic/Azores", "2026-03-29T01:00"], ["2026-04-24", "Africa/Cairo", "2026-04-23T22:00"], ["2026-03-29", "Asia/Beirut", "2026-03-28T22:00"],
      // They go back from 1:00 to 0:00, and there are two. Or from 0:00 to 23:00, and the day before is the longer one.
      ["2026-11-01", "America/Havana", "2026-11-01T04:00"], ["2021-10-29", "Asia/Amman", "2021-10-28T21:00"], ["2026-04-05", "America/Santiago", "2026-04-05T04:00"], ["2026-10-25", "Asia/Beirut", "2026-10-24T22:00"]] as const) {
      const [year, month, date] = day.split("-").map(Number), start = localMidnight(year, month, date, zone);
      expect([start.toISOString().slice(0, 16), isoDate(start, zone), isoDate(new Date(start.getTime() - 1), zone) < day], `${day} in ${zone}`).toEqual([begins, day, true]);
    }
    const chile = resolveRange({ from: "2026-09-04", to: "2026-09-07" }, "America/Santiago", new Date("2026-12-23T09:00:00Z"));
    expect(slotsOf({ ...chile, bucket: "day" }, "America/Santiago").map(slot => slot.at)).toEqual(["2026-09-04T00:00", "2026-09-05T00:00", "2026-09-06T01:00", "2026-09-07T00:00"]);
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
  it("names the days that a period is held against, and the time of day where one of them does not count whole", () => {
    const now = new Date("2026-12-24T11:47:10Z"), against = (input: object, place = zone) => chartPeriod(resolveRange(input, place, now), place).against;
    expect(against({ range: "30d" })).toBe("26 Oct to 24 Nov 2026, until 12:47"); expect(against({ range: "30d", versus: "year" })).toBe("25 Nov to 24 Dec 2025, until 12:47"); expect(against({ range: "today" })).toBe("23 Dec 2026, until 12:47"); expect(against({ range: "yesterday" })).toBe("22 Dec 2026");
    expect(against({ from: "2026-12-01", to: "2026-12-10" })).toBe("21 Nov to 30 Nov 2026"); expect(against({ from: "2026-02-01", to: "2026-02-28" })).toBe("1 Jan to 31 Jan 2026"); expect(against({ from: "2026-01-05", to: "2026-01-14" })).toBe("26 Dec 2025 to 4 Jan 2026"); expect(against({ from: "2026-12-05", to: "2026-12-05" })).toBe("4 Dec 2026");
    expect(against({ range: "24h" })).toBe("22 Dec, 13:00 to 23 Dec 2026, 12:47"); expect(against({ range: "30m" })).toBe("24 Dec 2026, 11:48 to 12:17"); expect(against({ from: "2026-12-10T22:00Z", to: "2026-12-10T23:00Z" })).toBe("10 Dec 2026, 22:00 to 23:00"); expect(against({ from: "2026-12-11T00:00+01:00", to: "2026-12-11T06:00+01:00" })).toBe("10 Dec 2026, 18:00 to 24:00");
    for (const input of [{ range: "all" }, { range: "7d", versus: "none" }]) expect(against(input)).toBeNull();
    // Where the clocks jump over midnight, a day that begins at one o'clock is a whole one.
    expect(against({ from: "2026-09-07", to: "2026-09-07" }, "America/Santiago")).toBe("6 Sept 2026");
  });
  it("accepts custom dates and ignores nonsense", () => {
    expect(resolveRange({ from: "2026-11-01", to: "2026-11-30" }, "UTC", new Date("2026-12-22T09:00:00Z")).to.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(resolveRange({ from: "2026-12-01", to: "2026-11-30" }, "UTC").key).toBe("30d");
    expect(resolveRange({ range: "drop table" }, "UTC").key).toBe("30d");
    expect(resolveRange({ from: "2026-11-01", to: "2026-11-30" }, "UTC", new Date("2026-12-22T09:00:00Z")).label).toBe("November 2026");
    expect(resolveRange({ from: "2025-01-01", to: "2025-12-31" }, "UTC", new Date("2026-12-22T09:00:00Z")).label).toBe("2025");
    expect(resolveRange({ from: "2025-02-01", to: "2026-01-31" }, "UTC", new Date("2026-12-22T09:00:00Z")).label).toBe("2025-02-01 to 2026-01-31");
  });
  it("does not take a day that the calendar does not have for another one", () => {
    // A computer makes 3 March of 2026-02-31. Whoever ends every month on the 31st would count three days of March into February.
    const now = new Date("2027-02-22T09:00:00Z"), label = (from: string, to: string) => resolveRange({ from, to }, zone, now).label;
    for (const day of ["2026-02-31", "2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "2026-12-00", "2026-02-31T09:00Z", "2026-02-30T09:00:00+01:00"]) {
      expect([label("2025-01-01", day), label(day, "2027-01-10")], day).toEqual(["Last 30 days", "Last 30 days"]);
      // Then the address says nothing about time, and what somebody chose the last time holds.
      expect([namesPeriod({ from: "2025-01-01", to: day }), namesPeriod({ from: day, to: "2027-01-10" })], day).toEqual([false, false]);
    }
    expect([label("2024-02-01", "2024-02-29"), label("2026-02-01", "2026-02-28"), label("2026-12-31", "2026-12-31")]).toEqual(["February 2024", "February 2026", "2026-12-31"]);
    expect(namesPeriod({ from: "2024-02-29", to: "2024-02-29T10:00Z" })).toBe(true);
    // An address can say it twice, and a program can send a number.
    for (const odd of [["2026-12-01", "2026-12-02"], ["2026-12-01"], 20261201, {}, true, ""]) expect([label(odd as string, "2026-12-10"), label("2026-12-01", odd as string), namesPeriod({ from: odd, to: "2026-12-10" })], JSON.stringify(odd)).toEqual(["Last 30 days", "Last 30 days", false]);
  });
  it("takes a year that nobody can have meant for the first one that counts, and an end that lies years ahead for today", () => {
    const now = new Date("2026-12-23T09:00:00Z"), at = (from: string, to: string) => resolveRange({ from, to }, zone, now), days = (range: ReturnType<typeof at>) => [range.from, range.to, range.previousFrom, range.previousTo].map(local);
    // A digit too few, and what a program writes for "everything". Every day of it has a point of its own in the chart, up to now.
    for (const from of ["0202-01-01", "0001-01-01", "1900-01-01", "0202-01-01T00:00Z"]) {
      const range = at(from, "2026-12-23"), slots = slotsOf(range, zone);
      expect([local(range.from), range.label, slots[0].at, slots.at(-1)!.at], from).toEqual(["1970-01-01 00:00", "1970-01-01 to 2026-12-23", "1970-01-01T00:00", "2026-12-01T00:00"]);
    }
    // "From this day on" is held against the stretch right before, and not against the last century.
    for (const to of ["9999-12-31", "2099-12-31", "2027-12-24", "9999-12-31T23:59Z"]) expect([at("2026-12-01", to).label, ...days(at("2026-12-01", to))], to).toEqual(["2026-12-01 to 2026-12-23", "2026-12-01 00:00", "2026-12-23 10:00", "2026-11-08 00:00", "2026-11-30 10:00"]);
    // The year that goes on, and the one from the first of October, keep their end.
    expect([at("2026-01-01", "2026-12-31").label, at("2026-10-01", "2027-09-30").label]).toEqual(["2026", "2026-10-01 to 2027-09-30"]);
    // Nothing has happened yet in a year to come. Nobody can ask for more of them than a chart has room for.
    for (const [from, to] of [["2030-01-01", "9999-12-31"], ["2030-01-01T00:00Z", "9999-12-31T23:59Z"]]) for (const end of days(at(from, to))) expect(end, `${from} ${to}`).toMatch(/^(19|20|21)\d\d-/);
    expect(slotsOf(at("2030-01-01", "9999-12-31"), zone).length).toBeLessThan(1_000); expect(at("9998-01-01", "9999-12-31").key).toBe("30d");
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

describe("the name of an account", () => {
  const name = (id: string, label: string | null = null) => accountName({ account_label_prop: label && "org" }, id, { org: label });
  it("keeps the part of a long id that tells one from the next", () => {
    expect(["acme", "org_12345", "3f2b8c1e-1111-4222-8333-abcdefabcdef"].map(id => name(id))).toEqual(["acme", "org_12345", "3f2b8c1e"]); expect(name("3f2b8c1e-1111-4222-8333-abcdefabcdef", "Acme")).toBe("Acme (3f2b8c1e)");
    expect(["cus_NffrFeUfNV2Hib", "user_2abcdEFGHijklMNOP", "polar:3f2b8c1e-1111-4222-8333-abcdefabcdef", "paddle:ctm_01h8abcdefghijkl", "dodo:cus_AbCdEfGhIjKlMn", "creem:cust_1a2b3c4d5e6f"].map(id => name(id))).toEqual(["cus_NffrFeUf", "user_2abcdEFG", "polar:3f2b8c1e", "paddle:ctm_01h8abcd", "dodo:cus_AbCdEfGh", "creem:cust_1a2b3c4d"]);
    // Two who bought on the same day at the same shop.
    expect(["shopify_7654321098765", "shopify_7654321098799", "wc_order_12345678"].map(id => name(id))).toEqual(["shopify_7654321098765", "shopify_7654321098799", "wc_order_12345678"]);
    expect(name("acme_industries_international")).toBe("acme_industri"); expect(name("x".repeat(200))).toBe("xxxxxxxx"); expect(name(`${"a:".repeat(50)}b`)).toHaveLength(8);
  });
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
});
