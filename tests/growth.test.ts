import { beforeEach, describe, expect, it } from "vitest";
import { migrations } from "../lib/core/migrations.ts";
import { applyRules, parseRules, saveRules } from "../lib/core/rules.ts";
import { sql } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { toCsv } from "../lib/csv.ts";
import { withQuery } from "../lib/href.ts";
import { classify, ruleFor } from "../lib/ingest/channel.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { PLACES, taggedUrl } from "../lib/links.ts";
import { moneyReport, sourceReport, spendIn } from "../lib/query/attribution.ts";
import { readFilters } from "../lib/query/filters.ts";
import { resolveRange } from "../lib/query/range.ts";
import { deleteSpend, listSpend, parseSpend, readAmount, readDay, readSpend, readTable, saveSpend } from "../lib/spend.ts";
import { from, makeSite, reset } from "./helpers.ts";

const sek = { currency: "SEK" };

describe("ad spend", () => {
  it.each([["2026-12-22", "2026-12-22"], ["20261222", "2026-12-22"], ["22.12.2026", "2026-12-22"], ["1.2.2026", "2026-02-01"], ["22 Dec 2026", "2026-12-22"], ["Dec 22, 2026", "2026-12-22"], ["22 maj 2026", "2026-05-22"], ["2026-12-22 00:00:00", "2026-12-22"], ["2026-02-30", null], ["3/4/2026", null], ["soon", null], ["1999-01-01", null]])("reads the day %s", (text, day) => expect(readDay(text)).toBe(day));
  it("reads a day with slashes once the order is known", () => { expect(readDay("3/4/2026", "dmy")).toBe("2026-04-03"); expect(readDay("3/4/2026", "mdy")).toBe("2026-03-04"); });
  it.each([["1234.5", 1234.5], ["1,234.50", 1234.5], ["1.234,50", 1234.5], ["1 234,50 kr", 1234.5], ["SEK 1,234", 1234], ["12,5", 12.5], ["1.234.567", 1234567], ["-5", -5], ["0", 0], ["", null], ["--", null], ["n/a", null], ["5-3", null]])("reads the amount %s", (text, amount) => expect(readAmount(text)).toBe(amount));
  it("reads quotes, tabs and semicolons", () => {
    expect(readTable('a;b\n"x;1";"say ""hi"""\r\n\n')).toEqual([["a", "b"], ["x;1", 'say "hi"']]);
    expect(readTable("a\tb, c\n1\t2")).toEqual([["a", "b, c"], ["1", "2"]]);
    expect(readTable('a,b\n"two\nlines",2')).toEqual([["a", "b"], ["two\nlines", "2"]]);
  });

  it("reads an export from Google Ads: a title above, a total below, several ads per campaign", () => {
    const text = `Campaign report\n"December 1, 2026 - December 2, 2026"\nDay\tCampaign\tCurrency code\tCost\n2026-12-01\tBrand\tSEK\t"1,200.50"\n2026-12-01\tBrand\tSEK\t99.50\n2026-12-02\tBrand\tSEK\t0\nTotal: Account\t\tSEK\t"1,300.00"`;
    expect(readSpend(text, sek, { source: "google" })).toEqual({ problems: [], rows: [{ from: "2026-12-01", to: "2026-12-01", channel: "Paid search", source: "google", campaign: "brand", amount: 1300 }] });
  });

  it("reads an export from Meta, with the currency in the heading", () => {
    const text = `Campaign name,Reporting starts,Reporting ends,Amount spent (SEK)\nLaunch,2026-12-01,2026-12-07,700\n`;
    expect(readSpend(text, sek, { channel: "Paid social" }).rows).toEqual([{ from: "2026-12-01", to: "2026-12-07", channel: "Paid social", source: null, campaign: "launch", amount: 700 }]);
    expect(readSpend(text, { currency: "EUR" }, { channel: "Paid social" })).toMatchObject({ rows: [], problems: [expect.stringMatching(/SEK.*EUR/)] });
  });

  it("says what is wrong, line by line", () => {
    expect(readSpend("a,b\n1,2", sek).problems[0]).toMatch(/no column with an amount/);
    expect(readSpend("date,source,amount\n3/4/2026,google,5", sek).problems[0]).toMatch(/two ways/);
    expect(readSpend("date,source,amount\n13/4/2026,google,5\n3/4/2026,google,6", sek).rows.map(row => row.from)).toEqual(["2026-04-13", "2026-04-03"]);
    const { rows, problems } = readSpend("date,source,amount\n2026-12-01,google,abc\nlater,google,5\n2026-12-01,podcast-x,5\n2026-12-01,google,-5\n2026-12-02,google,5", sek);
    expect(rows).toHaveLength(1);
    expect(problems).toEqual([expect.stringMatching(/^Line 2: "abc"/), expect.stringMatching(/^Line 3: "later"/), expect.stringMatching(/^Line 4: .*channel/), expect.stringMatching(/^Line 5: .*below zero/)]);
    expect(readSpend("source,amount\ngoogle,5", sek).problems[0]).toMatch(/no date/);
    expect(readSpend("source,amount\ngoogle,5", sek, { from: "2026-12-01", to: "2026-12-31" }).rows[0]).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("lets the source of a row win over the channel given for the rest", () => {
    const { rows } = readSpend("date,source,amount\n2026-12-01,google,5\n2026-12-01,partnerize,6\n2026-12-01,,7", sek, { channel: "Partner" });
    expect(rows.map(row => [row.source, row.channel])).toEqual([["google", "Paid search"], ["partnerize", "Partner"], [null, "Partner"]]);
  });

  it("stays fast on hostile input", () => {
    const start = performance.now();
    readSpend(`amount\n${'"'.repeat(200_000)}`, sek); readSpend(`amount,date\n${"9".repeat(300_000)},${" ".repeat(300_000)}x`, sek); readSpend(",".repeat(800_000), sek); readSpend(`amount\n${"1,".repeat(400_000)}`, sek);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("checks a row from the API", () => {
    expect(parseSpend({ date: "2026-12-01", source: "google", amount: 12.345 }, sek)).toEqual({ from: "2026-12-01", to: "2026-12-01", channel: "Paid search", source: "google", campaign: null, amount: 12.35 });
    for (const [row, message] of [[null, /object/], [{ amount: 5 }, /Give the day/], [{ date: "2026-12-01", amount: "x", source: "google" }, /number/], [{ date: "2026-12-01", amount: 5 }, /channel/], [{ date: "2026-12-01", amount: 5, source: "google", currency: "EUR" }, /SEK/], [{ from: "2026-12-05", to: "2026-12-01", amount: 5, source: "google" }, /before it begins/], [{ date: "2026-12-01", amount: Infinity, source: "google" }, /number/]] as const) expect(() => parseSpend(row, sek)).toThrow(message);
  });
});

describe("with a database", () => {
  beforeEach(reset);
  const now = new Date("2026-12-22T12:00:00Z"), range = resolveRange({ from: "2026-12-01", to: "2026-12-10" }, "Europe/Stockholm", now);

  it("replaces the same day and campaign, and counts part of a longer period", async () => {
    const site = await makeSite();
    const day = (amount: number, campaign: string | null = "a") => ({ from: "2026-12-02", to: "2026-12-02", channel: "Paid search", source: "google", campaign, amount });
    expect(await saveSpend("s1", [day(100), day(150), day(30, null)])).toBe(2);
    await saveSpend("s1", [day(200)]);
    await saveSpend("s1", [{ from: "2026-12-06", to: "2026-12-15", channel: "Paid social", source: null, campaign: null, amount: 100 }]);
    expect(Object.fromEntries((await spendIn(site, range, "channel"))!)).toEqual({ "Paid search": 230, "Paid social": 50 });
    expect(Object.fromEntries((await spendIn(site, range, "utm_campaign", { channel: "Paid search" }))!)).toEqual({ a: 200, "(none)": 30 });
    expect(await spendIn(site, range, "country")).toBe(null);
    expect(await spendIn(site, range, "channel", { device: "Mobile" })).toBe(null);
    const groups = await listSpend("s1");
    expect(groups).toEqual(expect.arrayContaining([{ channel: "Paid search", source: "google", campaign: null, from: "2026-12-02", to: "2026-12-02", amount: 30, rows: 1 }]));
    await deleteSpend("s1", { channel: "Paid search", source: "google", campaign: null });
    expect(await listSpend("s1")).toHaveLength(2);
    expect((await sourceReport(site, range)).ads).toEqual({ spent: 250, earned: 0 });
    expect((await sourceReport(site, range, { by: "country" })).ads!.spent).toBe(250);
    expect((await moneyReport(site, range)).rows.find(row => row.value === "Paid search")).toMatchObject({ revenue: 0, cost: 200 });
  });

  it("puts the cost and the customers of a campaign on one line, however its name was written", async () => {
    const site = await makeSite("s1", { hostnames: ["x.se"] }), at = new Date("2026-12-02T10:00:00Z");
    await recordBrowserHit(site, { s: "s1", n: "$pageview", u: "https://x.se/", us: "Google", um: "cpc", uc: "Spring Sale", aid: "org1" } as any, from(), at);
    await recordBrowserHit(site, { s: "s1", n: "$pageview", u: "https://x.se/", us: "google", um: "CPC", uc: "spring-sale" } as any, from("5.6.7.8"), at);
    await recordIdentify(site, { accountId: "org2", accountCreatedAt: "2026-12-03T10:00:00Z", attribution: { utm_source: "GOOGLE", utm_medium: "cpc", utm_campaign: " spring  sale " } }, new Date("2026-12-04T10:00:00Z"));
    await recordServerEvents(site, [{ event: "paid", accountId: "org1", revenue: 300, timestamp: "2026-12-04T10:00:00Z" }, { event: "paid", accountId: "org2", revenue: 200, timestamp: "2026-12-04T10:00:00Z" }], new Date("2026-12-05T10:00:00Z"));
    const file = "Day,Campaign,Cost\n2026-12-02,Spring Sale,100";
    for (const text of [file, file.replace("Spring Sale", "SPRING sale")]) await saveSpend("s1", readSpend(text, site, { source: "Google" }).rows);
    await saveSpend("s1", [parseSpend({ date: "2026-12-03", source: "google", campaign: "Spring Sale", channel: "paid SEARCH", amount: 50 }, site)]);
    const { rows } = await sourceReport(site, range, { by: "utm_campaign" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ value: "spring-sale", visitors: 2, customers: 2, revenue: 500, cost: 150 });
    expect((await sourceReport(site, range, { by: "utm_source", filters: readFilters({ utm_campaign: "Spring Sale" }) })).rows).toMatchObject([{ value: "google", visitors: 2, cost: 150 }]);
    expect((await listSpend("s1")).map(row => row.channel)).toEqual(["Paid search"]);
  });

  it("tidies names from before, and still knows a file that was imported then", async () => {
    const site = await makeSite(), tidy = migrations.find(item => item.id === "006_tidy_tags")!.sql;
    const add = (id: string, campaign: string, amount: number) => sql("insert into frondsight.spend (site_id, first_day, last_day, channel, utm_source, utm_campaign, amount, external_id) values ('s1', '2026-12-02', '2026-12-02', 'Paid search', 'Google', $1, $2, $3)", [campaign, amount, id]);
    await add("a".repeat(32), "Spring Sale", 60); await add("b".repeat(32), "spring  SALE", 40); await add("api:7", "Spring Sale", 5); await add("c".repeat(32), 'Åre "vår" \\ 50%', 7);
    await sql("insert into frondsight.accounts (site_id, id, utm_source, utm_campaign) values ('s1', 'a', 'Google', 'Spring Sale'), ('s1', 'b', 'google', null)");
    await sql("insert into frondsight.sessions (id, site_id, visitor_id, started_at, last_at, entry_path, exit_path, channel, utm_medium, utm_term) values (gen_random_uuid(), 's1', 'v', now(), now(), '/', '/', 'Paid search', 'CPC', ' Dog  food ')");
    await sql(tidy);
    expect(await sql("select id, utm_source, utm_campaign from frondsight.accounts order by id")).toEqual([{ id: "a", utm_source: "google", utm_campaign: "spring-sale" }, { id: "b", utm_source: "google", utm_campaign: null }]);
    expect(await sql("select utm_medium, utm_term from frondsight.sessions")).toEqual([{ utm_medium: "cpc", utm_term: "dog-food" }]);
    const spent = async () => Object.fromEntries((await spendIn(site, range, "utm_campaign"))!);
    expect(await spent()).toEqual({ "spring-sale": 105, 'åre-"vår"-\\-50%': 7 });
    await saveSpend("s1", readSpend('Day\tCampaign\tCost\n2026-12-02\tSpring Sale\t110\n2026-12-02\tÅre "vår" \\ 50%\t8', site, { source: "google" }).rows);
    expect(await spent()).toEqual({ "spring-sale": 115, 'åre-"vår"-\\-50%': 8 });
    await sql(tidy);
    expect(await spent()).toEqual({ "spring-sale": 115, 'åre-"vår"-\\-50%': 8 });
  });

  it("sorts earlier visits, their events and accounts again when a rule changes, and back when it goes", async () => {
    const site = await makeSite("s1", { hostnames: ["x.se"] });
    const visit = (url: string, tags: object) => recordBrowserHit(site, { s: "s1", n: "$pageview", u: url, ...tags } as any, from(`9.9.9.${url.length}${url.charCodeAt(url.length - 1) % 10}`));
    await visit("https://x.se/a", { us: "podcast-x" }); await visit("https://x.se/b", { us: "google", um: "cpc" }); await visit("https://x.se/c", {});
    await saveSpend("s1", [{ from: "2026-12-02", to: "2026-12-02", channel: "Other campaign", source: "podcast-x", campaign: null, amount: 10 }]);
    await sql("insert into frondsight.accounts (site_id, id, channel, auto_channel, utm_source, attributed_by) values ('s1', 'org', 'Other campaign', 'Other campaign', 'podcast-x', 'visit'), ('s1', 'none', null, null, null, null)");
    const channels = async () => (await sql("select entry_path, channel from frondsight.sessions order by entry_path")).map(row => row.channel);
    expect(await channels()).toEqual(["Other campaign", "Paid search", "Direct"]);
    await saveRules("s1", parseRules([{ field: "utm_source", op: "starts", value: "Podcast", channel: " Podcast " }, { field: "landing_path", op: "is", value: "/c", channel: "Flyer" }]));
    expect(await applyRules("s1")).toBe(2);
    expect(await channels()).toEqual(["Podcast", "Paid search", "Flyer"]);
    expect((await sql("select distinct channel from frondsight.events order by 1")).map(row => row.channel)).toEqual(["Flyer", "Paid search", "Podcast"]);
    expect(await sql("select id, channel from frondsight.accounts order by id")).toEqual([{ id: "none", channel: null }, { id: "org", channel: "Podcast" }]);
    expect((await listSpend("s1")).map(row => row.channel)).toEqual(["Podcast"]);
    expect(readSpend("date,source,amount\n2026-12-03,podcast-x,5", (await siteById("s1"))!).rows[0].channel).toBe("Podcast");
    expect((await siteById("s1"))!.channel_rules.map(rule => rule.channel)).toEqual(["Podcast", "Flyer"]);
    await saveRules("s1", []);
    await applyRules("s1");
    expect(await channels()).toEqual(["Other campaign", "Paid search", "Direct"]);
    expect((await sql("select channel from frondsight.accounts where id = 'org'"))[0].channel).toBe("Other campaign");
  });
});

it("refuses rules that are not complete, and takes the host from a pasted address", () => {
  expect(parseRules([{ field: "referrer_host", op: "is", value: "https://www.Partner.se/page?x", channel: "Partner" }])[0].value).toBe("partner.se");
  for (const rules of [null, [{}], [{ field: "utm_source", op: "is", value: "", channel: "x" }], [{ field: "utm_source", op: "is", value: "x", channel: " " }], [{ field: "channel; drop table", op: "is", value: "x", channel: "x" }], [{ field: "utm_source", op: "__proto__", value: "x", channel: "x" }], Array.from({ length: 51 }, () => ({ field: "utm_source", op: "is", value: "x", channel: "x" }))]) expect(() => parseRules(rules)).toThrow();
});

it("writes campaign links that land in the channel they are for", () => {
  expect(taggedUrl("example.com/pricing?a=1&utm_source=old#top", { utm_source: " Spring Mail ", utm_medium: "Email" })).toBe("https://example.com/pricing?a=1&utm_source=spring-mail&utm_medium=email#top");
  expect(taggedUrl("http://localhost:3000/x", { utm_source: "a" })).toBe("http://localhost:3000/x?utm_source=a");
  for (const address of ["", "javascript:alert(1)", "mailto:x", "nothing", "ftp://x.se"]) expect(() => taggedUrl(address, { utm_source: "a" })).toThrow(/full address/);
  const channel = (value: string) => { const place = PLACES.find(item => item.value === value)!; return classify({ source: place.source || "acme", medium: place.medium }); };
  expect(PLACES.map(place => [place.value, channel(place.value)])).toEqual([["email", "Email"], ["linkedin", "Organic social"], ["instagram", "Organic social"], ["facebook", "Organic social"], ["tiktok", "Organic social"], ["x", "Organic social"], ["youtube", "Organic social"], ["google_ad", "Paid search"], ["meta_ad", "Paid social"], ["linkedin_ad", "Paid social"], ["tiktok_ad", "Paid social"], ["partner", "Partner"], ["podcast", "Other campaign"], ["print", "Other campaign"], ["other", "Other campaign"]]);
  expect(ruleFor([{ id: "1", field: "utm_source", op: "is", value: "acme", channel: "Podcast" }], { utm_source: "ACME" })).toBe("Podcast");
  expect(ruleFor([{ id: "1", field: "utm_campaign", op: "starts", value: "Spring Sale", channel: "Spring" }], { utm_campaign: "spring-sale-2" })).toBe("Spring");
  expect(parseRules([{ field: "utm_source", op: "is", value: "x", channel: "paid SEARCH" }, { field: "utm_source", op: "is", value: "y", channel: "Podcast" }]).map(rule => rule.channel)).toEqual(["Paid search", "Podcast"]);
});

it("writes tables that a spreadsheet cannot run", () => {
  expect(toCsv(["a", "b"], [['=HYPERLINK("http://x")', -5], ["+1", null], ["plain, text", 1 / 3], [new Date(0), "@x"]])).toBe('\ufeffa,b\r\n"\'=HYPERLINK(""http://x"")",-5\r\n\'+1,\r\n"plain, text",0.33\r\n1970-01-01T00:00:00.000Z,\'@x\r\n');
  expect(withQuery("/s", { by: "x", range: "7d", empty: "", many: ["a"] }, { by: null, channel: "Paid search" })).toBe("/s?range=7d&channel=Paid+search");
});
