import { beforeEach, describe, expect, it } from "vitest";
import { AD_PLATFORMS } from "../lib/ads.ts";
import { applyRules, parseRules, saveRules } from "../lib/core/rules.ts";
import { sql } from "../lib/core/db.ts";
import { siteById } from "../lib/core/sites.ts";
import { toCsv } from "../lib/csv.ts";
import { withQuery } from "../lib/href.ts";
import { listCampaigns } from "../lib/ingest/campaign.ts";
import { classify, ruleFor } from "../lib/ingest/channel.ts";
import { recordBrowserHit, recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { PLACES, taggedUrl } from "../lib/links.ts";
import { moneyReport, sourceReport, spendIn } from "../lib/query/attribution.ts";
import { readFilters } from "../lib/query/filters.ts";
import { resolveRange } from "../lib/query/range.ts";
import { deleteSpend, listSpend, overlaps, parseSpend, readAmount, readDay, readSpend, readTable, renameCampaign, saveSpend, type Spend } from "../lib/spend.ts";
import { from, makeSite, reset } from "./helpers.ts";

const sek = { currency: "SEK" };

describe("ad spend", () => {
  it.each([["2026-12-22", "2026-12-22"], ["20261222", "2026-12-22"], ["22.12.2026", "2026-12-22"], ["1.2.2026", "2026-02-01"], ["22 Dec 2026", "2026-12-22"], ["Dec 22, 2026", "2026-12-22"], ["22 maj 2026", "2026-05-22"], ["2026-12-22 00:00:00", "2026-12-22"], ["2026-12-22 0:00", "2026-12-22"], ["2026-02-30", null], ["3/4/2026", null], ["soon", null], ["1999-01-01", null]])("reads the day %s", (text, day) => expect(readDay(text)).toBe(day));
  it("reads a day with slashes once the order is known", () => { expect(readDay("3/4/2026", "dmy")).toBe("2026-04-03"); expect(readDay("3/4/2026", "mdy")).toBe("2026-03-04"); });
  it.each([["1234.5", 1234.5], ["1,234.50", 1234.5], ["1.234,50", 1234.5], ["1 234,50 kr", 1234.5], ["SEK 1,234", 1234], ["12,5", 12.5], ["1.234.567", 1234567], ["-5", -5], ["0", 0], ["", null], ["--", null], ["n/a", null], ["5-3", null]])("reads the amount %s", (text, amount) => expect(readAmount(text)).toBe(amount));
  it("reads quotes, tabs and semicolons", () => {
    expect(readTable('a;b\n"x;1";"say ""hi"""\r\n\n')).toEqual([["a", "b"], ["x;1", 'say "hi"']]);
    expect(readTable("a\tb, c\n1\t2")).toEqual([["a", "b, c"], ["1", "2"]]);
    expect(readTable('a,b\n"two\nlines",2')).toEqual([["a", "b"], ["two\nlines", "2"]]);
  });

  it("reads an export from Google Ads: a title above, a total below, several ads per campaign", () => {
    const text = `Campaign report\n"December 1, 2026 - December 2, 2026"\nDay\tCampaign\tCurrency code\tCost\n2026-12-01\tBrand\tSEK\t"1,200.50"\n2026-12-01\tBrand\tSEK\t99.50\n2026-12-02\tBrand\tSEK\t0\nTotal: Account\t\tSEK\t"1,300.00"`;
    expect(readSpend(text, sek, { source: "google" })).toEqual({ problems: [], notes: ["One line holds a total, so it was left out."], rows: [{ from: "2026-12-01", to: "2026-12-01", channel: "Paid search", source: "google", campaign: "brand", amount: 1300 }] });
  });

  it("reads an export from Meta, with the currency in the heading", () => {
    const text = `Campaign name,Reporting starts,Reporting ends,Amount spent (SEK)\nLaunch,2026-12-01,2026-12-07,700\n`;
    expect(readSpend(text, sek, { channel: "Paid social" }).rows).toEqual([{ from: "2026-12-01", to: "2026-12-07", channel: "Paid social", source: null, campaign: "launch", amount: 700 }]);
    expect(readSpend(text, { currency: "EUR" }, { channel: "Paid social" })).toMatchObject({ rows: [], problems: [expect.stringMatching(/SEK.*EUR/)] });
  });

  it("says what is wrong, line by line", () => {
    expect(readSpend("a,b\n1,2", sek).problems[0]).toMatch(/no column with an amount/);
    const { rows, problems } = readSpend("date,source,amount\n2026-12-01,google,abc\nlater,google,5\n2026-12-01,podcast-x,5\n2026-12-01,google,-5\n2026-12-02,google,5", sek);
    expect(rows).toHaveLength(1);
    expect(problems).toEqual([expect.stringMatching(/^Line 2: "abc"/), expect.stringMatching(/^Line 3: "later"/), expect.stringMatching(/^Line 4: .*channel/), expect.stringMatching(/^Line 5: .*below zero/)]);
    expect(readSpend("source,amount\ngoogle,5", sek).problems[0]).toMatch(/no date/);
    expect(readSpend("source,amount\ngoogle,5", sek, { from: "2026-12-01", to: "2026-12-31" }).rows[0]).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("asks which day it is when a date can be read two ways, and only then", () => {
    const read = (dates: string[], slashes?: "dmy" | "mdy") => readSpend(`date,source,amount\n${dates.map(date => `${date},google,5`).join("\n")}`, sek, { slashes }), days = (...given: Parameters<typeof read>) => read(...given).rows.map(row => row.from);
    expect(read(["12/12/2026", "3/4/2026 0:00"])).toEqual({ rows: [], problems: [], ask: { text: "3/4/2026", dmy: "2026-04-03", mdy: "2026-03-04" } });
    expect(days(["3/4/2026", "3/5/2026"], "dmy")).toEqual(["2026-04-03", "2026-05-03"]); expect(days(["3/4/2026"], "mdy")).toEqual(["2026-03-04"]);
    // One date that fits only one way settles the others, whatever was answered. The 12th of December is the same both ways.
    expect(days(["13/4/2026", "3/4/2026"], "mdy")).toEqual(["2026-04-13", "2026-04-03"]); expect(days(["4/13/2026", "3/4/2026"])).toEqual(["2026-04-13", "2026-03-04"]); expect(days(["12/12/2026"])).toEqual(["2026-12-12"]);
  });

  it("reads the period of an export, from the lines above it or beside the day", () => {
    const above = (period: string) => readSpend(`Campaign report\n${period}\nCampaign,Campaign ID,Cost\nBrand,21837465910,40`, sek, { source: "google", from: "2020-01-01", to: "2020-01-01" }).rows;
    for (const period of ['"December 1, 2026 - December 22, 2026"', "December 1, 2026 - December 22, 2026", "1 december 2026 – 22 december 2026", "2026-12-01 - 2026-12-22"]) expect(above(period), period).toEqual([{ from: "2026-12-01", to: "2026-12-22", channel: "Paid search", source: "google", campaign: "brand", campaignId: "21837465910", amount: 40 }]);
    expect(above("All time")[0]).toMatchObject({ from: "2020-01-01", to: "2020-01-01" });
    // Meta names the whole period next to every day. Counting it would spread each day over the month.
    expect(readSpend("Campaign name,Campaign ID,Day,Amount spent (SEK),Reporting starts,Reporting ends\nLaunch,120218374659100042,2026-12-03,70,2026-12-01,2026-12-22", sek, { source: "facebook" }).rows).toEqual([{ from: "2026-12-03", to: "2026-12-03", channel: "Paid social", source: "facebook", campaign: "launch", campaignId: "120218374659100042", amount: 70 }]);
  });

  it("leaves a line with the sum of the others out, and nothing that only looks like one", () => {
    const read = (rows: string, head = "date,campaign,amount") => readSpend(`${head}\n${rows}`, sek, { source: "google" }), left = "One line holds a total, so it was left out.";
    expect(read("2026-12-01,,30\n2026-12-01,a,10\n2026-12-01,b,20")).toMatchObject({ rows: [{ campaign: "a" }, { campaign: "b" }], notes: [left] });
    expect(read("2026-12-01,,31\n2026-12-01,a,10\n2026-12-01,b,20").rows).toHaveLength(3); expect(read("2026-12-01,,30").rows).toHaveLength(1);
    // It says itself where it was spent, so it is a cost of its own.
    expect(read("2026-12-01,a,10,google\n2026-12-01,,10,podcast-x", "date,campaign,amount,source").problems[0]).toMatch(/channel/); expect(read("2026-12-01,a,10,google\n2026-12-01,,10,bing", "date,campaign,amount,source").rows).toHaveLength(2);
    expect(read("2026-12-01,Total body workout,10\n2026-12-01,Summary,5\nTotal,,15\nTotal: Account,,15")).toMatchObject({ rows: [{ campaign: "total-body-workout" }, { campaign: "summary" }], notes: ["2 lines hold totals, so they were left out."] });
  });

  it("knows a campaign by its number, however the export writes it", () => {
    const read = (...ids: string[]) => readSpend(`date,campaign,campaign id,amount\n${ids.map((id, i) => `2026-12-01,Name ${i},${id},10`).join("\n")}`, sek, { source: "google" });
    expect(read("21837465910", "c:21837465910", '"=""21837465910"""')).toEqual({ problems: [], rows: [{ from: "2026-12-01", to: "2026-12-01", channel: "Paid search", source: "google", campaign: "name-0", campaignId: "21837465910", amount: 30 }] });
    // A spreadsheet program has rounded these. As ids they would be wrong, and as one id the same.
    expect(read("1.20218E+17", '"1,20218E+17"')).toMatchObject({ rows: [{ campaign: "name-0" }, { campaign: "name-1" }], notes: [expect.stringMatching(/shortened/)] });
    expect(read("1.20218E+17").rows[0]).not.toHaveProperty("campaignId");
    expect(parseSpend({ date: "2026-12-01", source: "google", campaignId: 21837465910, amount: 1 }, sek)).toMatchObject({ campaign: null, campaignId: "21837465910" });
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
    for (const [row, message] of [[null, /object/], [{ amount: 5 }, /Give the day/], [{ date: "2026-12-01", amount: "x", source: "google" }, /number/], [{ date: "2026-12-01", amount: 5 }, /channel/], [{ date: "2026-12-01", amount: 5, source: "google", currency: "EUR" }, /SEK/], [{ from: "2026-12-05", to: "2026-12-01", amount: 5, source: "google" }, /before it begins/], [{ date: "2026-12-01", amount: Infinity, source: "google" }, /number/], [{ date: "2026-12-01", amount: 5, source: "facebook", campaignId: JSON.parse("120218374659100042") }, /quotes/]] as const) expect(() => parseSpend(row, sek)).toThrow(message);
  });
});

describe("with a database", () => {
  beforeEach(reset);
  const now = new Date("2026-12-22T12:00:00Z"), range = resolveRange({ from: "2026-12-01", to: "2026-12-10" }, "Europe/Stockholm", now);

  it("replaces the same day and campaign, and counts part of a longer period", async () => {
    const site = await makeSite();
    const day = (amount: number, campaign: string | null = "a") => ({ from: "2026-12-02", to: "2026-12-02", channel: "Paid search", source: "google", campaign, amount });
    expect(await saveSpend("s1", [day(100), day(150), day(30, null)])).toEqual({ saved: 2, sort: false });
    await saveSpend("s1", [day(200)]);
    await saveSpend("s1", [{ from: "2026-12-06", to: "2026-12-15", channel: "Paid social", source: null, campaign: null, amount: 100 }]);
    expect(Object.fromEntries((await spendIn(site, range, "channel"))!)).toEqual({ "Paid search": 230, "Paid social": 50 });
    expect(Object.fromEntries((await spendIn(site, range, "utm_campaign", { channel: "Paid search" }))!)).toEqual({ a: 200, "(none)": 30 });
    expect(await spendIn(site, range, "country")).toBe(null);
    expect(await spendIn(site, range, "channel", { device: "Mobile" })).toBe(null);
    const groups = await listSpend("s1");
    expect(groups).toEqual(expect.arrayContaining([{ channel: "Paid search", source: "google", campaign: null, title: null, from: "2026-12-02", to: "2026-12-02", amount: 30, rows: 1 }].map(group => expect.objectContaining(group))));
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

  it("counts a file once, also when a rule, a new name or a number came in between", async () => {
    const site = await makeSite("s1", { hostnames: ["x.se"] }), fresh = async () => (await siteById("s1", true))!;
    const file = (campaign = "Launch", id = "") => `Day,Campaign${id && ",Campaign ID"},Cost\n2026-12-02,${campaign}${id && `,${id}`},100\n2026-12-03,${campaign}${id && `,${id}`},50`;
    const bring = async (text: string) => saveSpend("s1", readSpend(text, await fresh(), { source: "acme-ads", channel: "Paid social" }).rows), saved = async () => (await listSpend("s1")).map(row => [row.channel, row.campaign, row.title, row.amount]);
    await bring(file()); await bring(file());
    expect(await saved()).toEqual([["Paid social", "launch", null, 150]]);
    // This rule changes the channel. The cost used to stand twice from here on, and to stay behind when the rule went.
    await saveRules("s1", parseRules([{ field: "utm_campaign", op: "is", value: "Launch", channel: "Launch week" }])); await applyRules("s1"); await bring(file());
    expect(await saved()).toEqual([["Launch week", "launch", null, 150]]);
    await saveRules("s1", []); await applyRules("s1");
    expect(await saved()).toEqual([["Paid social", "launch", null, 150]]);
    // The same campaign, first with its number and then renamed in the ad account.
    await bring(file("Launch", "21837465910")); expect(await saved()).toEqual([["Paid social", "launch", null, 150]]);
    await bring(file("Launch 2026", "21837465910")); expect(await saved()).toEqual([["Paid social", "launch-2026", null, 150]]);
    // Without the number, and under a name it never had, it is another campaign.
    await bring(file("Other")); expect((await saved()).map(row => row[3])).toEqual([150, 150]);
    // A row with an id of its own is only replaced by that id.
    const own = (id: string, amount: number) => saveSpend("s1", [parseSpend({ id, date: "2026-12-02", source: "acme-ads", channel: "Paid social", campaign: "Other", amount }, site)]);
    await own("1", 7); await own("1", 8); await own("2", 1); expect((await saved()).find(row => row[1] === "other")![3]).toBe(159);
  });

  it("calls a campaign that an ad knows only by its number what it is called elsewhere", async () => {
    const site = await makeSite("s1", { hostnames: ["x.se"] }), at = new Date("2026-12-02T10:00:00Z"); let n = 0;
    const visit = (tags: object) => recordBrowserHit(site, { s: "s1", n: "$pageview", u: "https://x.se/", ...tags } as any, from(`9.9.9.${++n}`), at), google = { ci: "gclid", ui: "21837465910" };
    const names = async () => (await sql("select utm_source as source, utm_campaign as name, channel from frondsight.sessions order by started_at, visitor_id")).map(row => `${row.source} ${row.name} ${row.channel}`).sort(), costs = async () => Object.fromEntries((await listSpend("s1")).map(row => [row.campaign, [row.title, row.amount]]));
    const bring = async (name: string, id = "21837465910") => saveSpend("s1", readSpend(`Day,Campaign,Campaign ID,Cost\n2026-12-02,${name},${id},100`, (await siteById("s1", true))!, { source: "google" }).rows), known = async () => (await listCampaigns("s1", new Date(0))).map(({ id, name, title, visitors, tagged }) => [id, name, title, visitors, tagged]);
    await visit({ ...google, aid: "org1" }); await visit({ uc: "120218374659100042_120218374659110042", us: "facebook", um: "cpc" }); await visit({ ui: "{campaignid}", us: "google", um: "cpc" });
    await recordIdentify(site, { accountId: "org1", accountCreatedAt: at.toISOString() }, at); await recordIdentify(site, { accountId: "org2", accountCreatedAt: at.toISOString(), attribution: { utm_source: "google", utm_medium: "cpc", utm_campaign: "21837465910" } }, at);
    expect(await names()).toEqual(["facebook 120218374659100042 Paid social", "google 21837465910 Paid search", "google null Paid search"]);
    expect(await known()).toEqual([["120218374659100042", null, null, 1, false], ["21837465910", null, null, 1, false]]);

    // The export says the name, for visits and customers from before and for the next one.
    await bring("Search SE"); await visit(google);
    expect(await names()).toEqual(["facebook 120218374659100042 Paid social", "google null Paid search", "google search-se Paid search", "google search-se Paid search"]);
    expect((await sql("select utm_campaign from frondsight.accounts order by id")).map(row => row.utm_campaign)).toEqual(["search-se", "search-se"]);
    expect((await sourceReport(site, range, { by: "utm_campaign" })).rows.find(row => row.value === "search-se")).toMatchObject({ visitors: 2, cost: 100 });

    // A name on the links wins, because somebody chose it, and the cost goes with it.
    await visit({ ...google, us: "google", um: "cpc", uc: "Brand" }); await bring("Search SE");
    expect((await names()).filter(name => name.includes(" brand "))).toHaveLength(3); expect(await costs()).toEqual({ brand: ["search-se", 100] });
    expect((await known())[1]).toEqual(["21837465910", "brand", "search-se", 3, true]);
    // An export without the numbers still finds it by the name in the ad account.
    await saveSpend("s1", readSpend("Day,Campaign,Cost\n2026-12-03,Search SE,7", site, { source: "google" }).rows); expect(await costs()).toEqual({ brand: ["search-se", 107] });

    // By hand, before any export, and a rule about the name follows.
    await saveRules("s1", parseRules([{ field: "utm_campaign", op: "is", value: "Winter", channel: "Season" }]));
    expect(await renameCampaign("s1", "120218374659100042", "winter")).toEqual({ sort: true }); await applyRules("s1");
    expect(await names()).toContain("facebook winter Season");
    await bring("Meta launch", "120218374659100042"); expect(await costs()).toEqual({ brand: ["search-se", 107], winter: ["meta-launch", 100] });
    expect((await listSpend("s1")).find(row => row.campaign === "winter")!.channel).toBe("Season");
    await renameCampaign("s1", "120218374659100042", null); await applyRules("s1");
    expect(await names()).toContain("facebook meta-launch Paid social"); expect(Object.keys(await costs()).sort()).toEqual(["brand", "meta-launch"]);
  });

  it("warns before the same days are paid for twice", async () => {
    await makeSite(); const row = (first: string, last: string, extra: Partial<Spend> = {}): Spend => ({ from: first, to: last, channel: "Paid search", source: "google", campaign: null, amount: 10, ...extra });
    const month = row("2026-12-01", "2026-12-31", { amount: 300 }), found = async (...rows: Spend[]) => (await overlaps("s1", rows)).map(old => old.amount);
    await saveSpend("s1", [month]);
    expect(await found(row("2026-12-05", "2026-12-05", { campaign: "brand" }))).toEqual([300]); expect(await found(row("2026-12-05", "2026-12-05", { source: null }))).toEqual([300]);
    // The same row is replaced, and other days, another channel or another campaign are other costs.
    for (const other of [month, row("2027-01-01", "2027-01-01"), row("2026-12-05", "2026-12-05", { channel: "Paid social", source: "facebook" }), row("2026-12-05", "2026-12-05", { source: "bing" })]) expect(await found(other)).toEqual([]);
    await saveSpend("s1", [row("2026-11-01", "2026-11-30", { campaign: "brand", campaignId: "21837465910", amount: 40 })]);
    expect(await found(row("2026-11-02", "2026-11-02", { campaign: "other" }))).toEqual([]); expect(await found(row("2026-11-02", "2026-11-02", { campaign: "brand-2", campaignId: "21837465911" }))).toEqual([]);
    expect(await found(row("2026-11-02", "2026-11-02", { campaign: "renamed", campaignId: "21837465910" }))).toEqual([40]); expect(await overlaps("s1", [])).toEqual([]);
    // Many days of one campaign are one line.
    await saveSpend("s1", [1, 2, 3].map(day => row(`2026-10-0${day}`, `2026-10-0${day}`, { campaign: "autumn", amount: .1 })));
    expect(await overlaps("s1", [row("2026-10-01", "2026-10-31", { campaign: "autumn" })])).toEqual([{ channel: "Paid search", source: "google", campaign: "autumn", from: "2026-10-01", to: "2026-10-03", amount: .3 }]);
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
  expect(PLACES.map(place => [place.value, channel(place.value)])).toEqual([["email", "Email"], ["linkedin", "Organic social"], ["instagram", "Organic social"], ["facebook", "Organic social"], ["tiktok", "Organic social"], ["x", "Organic social"], ["x_profile", "Organic social"], ["reddit", "Organic social"], ["youtube", "Organic social"], ["google_ad", "Paid search"], ["microsoft_ad", "Paid search"], ["meta_ad", "Paid social"], ["linkedin_ad", "Paid social"], ["tiktok_ad", "Paid social"], ["partner", "Partner"], ["podcast", "Other campaign"], ["print", "Other campaign"], ["other", "Other campaign"]]);
  expect(ruleFor([{ id: "1", field: "utm_source", op: "is", value: "acme", channel: "Podcast" }], { utm_source: "ACME" })).toBe("Podcast");
  expect(ruleFor([{ id: "1", field: "utm_campaign", op: "starts", value: "Spring Sale", channel: "Spring" }], { utm_campaign: "spring-sale-2" })).toBe("Spring");
  expect(parseRules([{ field: "utm_source", op: "is", value: "x", channel: "paid SEARCH" }, { field: "utm_source", op: "is", value: "y", channel: "Podcast" }]).map(rule => rule.channel)).toEqual(["Paid search", "Podcast"]);
});

it("offers a line for each ad platform whose visits land where its costs do", () => {
  for (const { value, line, source, channel, place } of AD_PLATFORMS) {
    const tags = new URLSearchParams(line), at = PLACES.find(item => item.value === place)!;
    expect(tags.get("utm_source"), value).toBe(source); expect(at.source, value).toBe(source); expect(tags.get("utm_id"), value).toMatch(/campaign[_.]?id/i);
    for (const medium of [tags.get("utm_medium"), at.medium]) expect(classify({ source, medium }), value).toBe(channel);
    // The words between the brackets are filled in by the platform, so they must come out of the address the way they went in.
    expect(new URL(`https://x.se/?${line}`).searchParams.get("utm_id")).toBe(/utm_id=([^&]+)/.exec(line)![1]);
  }
});

it("writes tables that a spreadsheet cannot run", () => {
  expect(toCsv(["a", "b"], [['=HYPERLINK("http://x")', -5], ["+1", null], ["plain, text", 1 / 3], [new Date(0), "@x"]])).toBe('\ufeffa,b\r\n"\'=HYPERLINK(""http://x"")",-5\r\n\'+1,\r\n"plain, text",0.33\r\n1970-01-01T00:00:00.000Z,\'@x\r\n');
  expect(withQuery("/s", { by: "x", range: "7d", empty: "", many: ["a", "b"], one: ["c", "d"] }, { by: null, one: null, channel: "Paid search" })).toBe("/s?range=7d&many=a&many=b&channel=Paid+search");
});
