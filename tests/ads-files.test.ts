import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { alike, channelOf, parseCost, platformOf, PLATFORM, PLATFORMS, type CostSite } from "../lib/ads/costs.ts";
import { decode, LARGEST, platformIn, readCostFile, readCount, type CostDefaults } from "../lib/ads/files.ts";
import { columnsIn, dayIn, headOf, TOTAL } from "../lib/ads/words.ts";

const NOW = new Date("2026-12-23T12:00:00Z"), sek: CostSite = { currency: "SEK" };
const read = (file: string | Uint8Array, defaults: CostDefaults = {}, site = sek) => readCostFile(file, site, defaults, NOW);
/** As Excel likes it, and as Google and LinkedIn give it: UTF-16 with tabs. */
const wide = (text: string, big = false) => { const bytes = Buffer.from(`\ufeff${text}`, "utf16le"); return new Uint8Array(big ? bytes.swap16() : bytes); };
const latin = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
/** Day, campaign, number, amount, and what was shown and clicked. */
const brief = (file: ReturnType<typeof read>) => file.rows.map(row => [row.from, row.campaign, row.campaignId ?? null, row.amount, row.impressions, row.clicks]);

// The files as each platform gives them. Column names and lines around the table are real, and all values are made up.
const GOOGLE = `Campaign report
"December 21, 2026 - December 22, 2026"
Day,Campaign,Campaign ID,Currency code,Cost
2026-12-21,Brand Sweden,21345678901,SEK,398.00
2026-12-22,Brand Sweden,21345678901,SEK,412.35
2026-12-22,Våren – höst,21345678902,SEK,"1,087.11"
Total: Account,,,SEK,"1,897.46"
`;
const MICROSOFT = `"Report Name: Campaign performance"
"Report Time: 12/21/2026, 12/22/2026"
"Time Zone: (GMT+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna"
"Last Completed Available Day: 12/22/2026 11:59:00 PM (GMT)"
"Last Completed Available Hour: 12/22/2026 11:59:00 PM (GMT)"
"Report Aggregation: Daily"
"Report Filter: "
"Potential Incomplete Data: false"
"Rows: 3"

"Campaign","Campaign ID","Date","Currency","Spend"
"Brand","401234567","12/21/2026","SEK","31.40"
"Brand","401234567","12/22/2026","SEK","28.10"
"Vinter","401234568","12/22/2026","SEK","7.25"

"@2026 Microsoft Corporation. All rights reserved. "
`;
const META = `\ufeffCampaign name,Campaign ID,Day,Amount spent (SEK),Reporting starts,Reporting ends
,,,1250.4,2026-12-21,2026-12-22
Spring launch,120212345678900123,2026-12-21,610.2,2026-12-21,2026-12-21
Spring launch,120212345678900123,2026-12-22,540.2,2026-12-22,2026-12-22
"Retargeting, all",120212345678900456,2026-12-22,100,2026-12-22,2026-12-22
Paused,120212345678900789,2026-12-22,,2026-12-22,2026-12-22
`;
const LINKEDIN = `Acme
Campaign performance
December 21, 2026 - December 22, 2026

Start Date (in UTC)\tCampaign Name\tCampaign Group\tCampaign Type\tObjective\tImpressions\tClicks\tClick Through Rate\tAverage CPC\tAverage CPM\tTotal Spent\tLeads
12/21/2026\tFleet directors\tSpring launch\tSponsored content\tWebsite visits\t5579\t31\t0.56%\t12.64\t70.23\t391.84\t0
12/22/2026\tFleet directors\tSpring launch\tSponsored content\tWebsite visits\t5120\t27\t0.53%\t14.89\t78.54\t402.10\t0
12/22/2026\tFleet owners\tSpring launch\tSponsored content\tWebsite visits\t1861\t19\t1.02%\t7.63\t77.94\t145.04\t0
`;
const TIKTOK = `Campaign Name,Campaign ID,Day,Cost
Vinter,1801234567890123,2026-12-21,120.5
Vinter,1801234567890123,2026-12-22,99.5
`;
const X = `ID,Campaign,Campaign URL,Time,Campaign start date,Campaign end date,Spend,Impressions,Engagements,Billed engagements,Unfollows
8u94t,Launch,https://ads.x.com/campaign/18ce54d4x5t/8u94t,2026-12-21,2026-12-01,2026-12-31,15.25,9100,120,80,0
8u94t,Launch,https://ads.x.com/campaign/18ce54d4x5t/8u94t,2026-12-22,2026-12-01,2026-12-31,14.75,8800,101,77,0
`;
const TOTALS = "One line holds a total, so it was left out.", assumed = (currency: string) => `The file does not say which currency it is in, so the amounts were read as ${currency}. Choose another one if that is wrong.`;

describe("files from the ad platforms", () => {
  it("reads the file of Google, as .csv and as Excel wants it", () => {
    const found = read(GOOGLE);
    expect(found).toMatchObject({ platform: "google", problems: [], notes: [TOTALS], assumed: null, ask: null, from: "2026-12-21", to: "2026-12-22", columns: { day: 0, campaign: 1, id: 2, currency: 3, amount: 4 } });
    expect(found.rows[2]).toEqual({ from: "2026-12-22", to: "2026-12-22", channel: "Paid search", source: "google", campaign: "våren-–-höst", campaignId: "21345678902", amount: 1087.11, currency: "SEK", impressions: null, clicks: null });
    expect(brief(found).map(([day, , , amount]) => [day, amount])).toEqual([["2026-12-21", 398], ["2026-12-22", 412.35], ["2026-12-22", 1087.11]]);
    const tabs = GOOGLE.replace('"1,087.11"', "1087.11").replace('"1,897.46"', "1897.46").split("\n").map((line, i) => (i > 1 ? line.replaceAll(",", "\t") : line.replaceAll('"', ""))).join("\n");
    for (const big of [false, true]) expect(read(wide(tabs, big)).rows).toEqual(found.rows);
  });
  it("reads the file of Microsoft without taking its last line for a mistake", () => {
    const found = read(MICROSOFT);
    expect(found).toMatchObject({ platform: "microsoft", problems: [], notes: [] }); expect(found.rows[0]).toMatchObject({ source: "bing", channel: "Paid search" });
    expect(brief(found)).toEqual([["2026-12-21", "brand", "401234567", 31.4, null, null], ["2026-12-22", "brand", "401234567", 28.1, null, null], ["2026-12-22", "vinter", "401234568", 7.25, null, null]]);
  });
  it("reads the file of Meta, with its nameless total and its empty days", () => {
    const found = read(META);
    expect(found).toMatchObject({ platform: "meta", problems: [], notes: [TOTALS] }); expect(found.rows[0]).toMatchObject({ source: "facebook", channel: "Paid social", currency: "SEK" });
    expect(brief(found)).toEqual([["2026-12-21", "spring-launch", "120212345678900123", 610.2, null, null], ["2026-12-22", "spring-launch", "120212345678900123", 540.2, null, null], ["2026-12-22", "retargeting,-all", "120212345678900456", 100, null, null]]);
  });
  it("takes LinkedIn's group for the campaign, because that is what it was called before", () => {
    const found = read(wide(LINKEDIN));
    expect(found).toMatchObject({ platform: "linkedin", problems: [], assumed: "SEK", notes: [expect.stringContaining("campaign group"), assumed("SEK")] });
    expect(brief(found)).toEqual([["2026-12-21", "spring-launch", null, 391.84, 5579, 31], ["2026-12-22", "spring-launch", null, 547.14, 6981, 46]]);
    // Since October 2025 the campaign is called a campaign, and its parts are ad sets.
    const now = read(LINKEDIN.replace("Campaign Name\tCampaign Group", "Ad Set Name\tCampaign Name"));
    expect(brief(now)).toEqual(brief(found)); expect(now.notes).toEqual([assumed("SEK")]);
    const sets = read(LINKEDIN.replace("Campaign Name\tCampaign Group", "Ad Set Name\tStatus"));
    expect(sets.platform).toBe("linkedin"); expect(brief(sets)).toEqual([["2026-12-21", null, null, 391.84, 5579, 31], ["2026-12-22", null, null, 547.14, 6981, 46]]); expect(sets.notes[0]).toMatch(/names ad sets and no campaigns/);
  });
  it("reads the files of TikTok and X, and says which currency it took", () => {
    const tiktok = read(TIKTOK), x = read(X, {}, { currency: "USD" });
    expect(tiktok).toMatchObject({ platform: "tiktok", problems: [], assumed: "SEK", notes: [assumed("SEK")] }); expect(brief(tiktok)).toEqual([["2026-12-21", "vinter", "1801234567890123", 120.5, null, null], ["2026-12-22", "vinter", "1801234567890123", 99.5, null, null]]);
    expect(x).toMatchObject({ platform: "x", problems: [], assumed: "USD" }); expect(x.rows[0]).toMatchObject({ source: "x", channel: "Paid social" });
    expect(brief(x)).toEqual([["2026-12-21", "launch", "8u94t", 15.25, 9100, null], ["2026-12-22", "launch", "8u94t", 14.75, 8800, null]]);
  });
  it("reads a file of Reddit once somebody says that it is one", () => {
    const text = "Date,Campaign Name,Campaign ID,Amount Spent,Impressions,Clicks\n2026-12-21,Launch,t9_1,10.5,900,7\n";
    expect(read(text)).toMatchObject({ platform: null, rows: [], problems: ["This file does not say where the ads ran. Choose the platform above."] });
    const found = read(text, { platform: "reddit" });
    expect(found).toMatchObject({ platform: "reddit", problems: [] }); expect(found.rows[0]).toMatchObject({ source: "reddit", channel: "Paid social", campaign: "launch", campaignId: "t9_1", amount: 10.5, impressions: 900, clicks: 7 });
  });
  it("lets somebody say that another platform was meant", () => {
    const text = "Campaign name,Day,Cost\nLaunch,2026-12-21,10";
    expect(read(text).rows[0]).toMatchObject({ source: "tiktok" }); expect(read(text, { platform: "reddit" }).rows[0]).toMatchObject({ source: "reddit" });
    expect(read(text, { platform: "google", source: "adwords" }).rows[0]).toMatchObject({ source: "adwords", channel: "Paid search" });
  });
  it("knows every platform by two of its names, and no table of somebody's own", () => {
    const heads = (text: string) => platformIn(text.split(/[,;\t]/));
    for (const [text, platform] of [["Day,Campaign,Cost", "google"], ["DATE,CAMPAIGN,SPEND", "microsoft"], ["Campaign name,Day,Amount spent (EUR)", "meta"], ["Campaign Name,Total Spent", "linkedin"], ["Campaign Name,Cost", "tiktok"], ["Campaign,Campaign URL,Spend", "x"],
      ["Tag;Kampagne;Kosten", "google"], ["Dag;Kampanj;Kostnad", "google"], ["Jour,Campagne,Coût", "google"], ["Nom de la campagne,Jour,Montant dépensé (EUR)", "meta"], ["Kampanjens namn,Dag,Spenderat belopp (SEK)", "meta"], ["Kampagnenname,Kosten", "tiktok"]] as const) expect(heads(text), text).toBe(platform);
    for (const text of ["date,source,campaign,amount", "date,source,campaign,cost", "date,channel,campaign,spend", "date,campaign,amount", "date,campaign_name,amount_spent", "a,b", ""]) expect(heads(text), text).toBeNull();
  });
});

describe("languages, separators and signs", () => {
  it("reads a day, a campaign, an amount and what was shown in each language", () => {
    const files: [string, string][] = [
      ["sv", "Dag;Kampanj;Kampanj-ID;Valutakod;Kostnad;Visn.;Klick\n2026-12-21;Vår;21345678901;SEK;1 087,11;5 579;31\nTotalt: konto;;;SEK;1 087,11;5 579;31"],
      ["de", "Tag;Kampagne;Kampagnen-ID;Währungscode;Kosten;Impr.;Klicks\n21.12.2026;Vår;21345678901;SEK;1.087,11;5.579;31\nGesamt: Konto;;;SEK;1.087,11;5.579;31"],
      ["fr", "Jour;Campagne;ID de campagne;Code de devise;Coût;Impressions;Clics\n21/12/2026;Vår;21345678901;SEK;1\u202f087,11;5\u202f579;31\nTotal : compte;;;SEK;1\u202f087,11;5\u202f579;31"],
      ["es", "Día;Campaña;ID de campaña;Código de moneda;Coste;Impresiones;Clics\n21/12/2026;Vår;21345678901;SEK;1.087,11;5.579;31\nTotal: cuenta;;;SEK;1.087,11;5.579;31"],
      ["nl", "Dag;Campagne;Campagne-ID;Valutacode;Kosten;Vert.;Klikken\n21-12-2026;Vår;21345678901;SEK;1.087,11;5.579;31\nTotaal: account;;;SEK;1.087,11;5.579;31"],
      ["it", "Giorno;Campagna;ID campagna;Codice valuta;Costo;Impressioni;Clic\n21/12/2026;Vår;21345678901;SEK;1.087,11;5.579;31\nTotale: account;;;SEK;1.087,11;5.579;31"],
      ["pt", "Dia;Campanha;ID da campanha;Código da moeda;Custo;Impressões;Cliques\n21/12/2026;Vår;21345678901;SEK;1.087,11;5.579;31\nTotal: conta;;;SEK;1.087,11;5.579;31"],
      ["da", "Dato;Kampagne;Kampagne-id;Valutakode;Omkostninger;Eksp.;Klik\n21.12.2026;Vår;21345678901;SEK;1.087,11;5.579;31\nI alt: konto;;;SEK;1.087,11;5.579;31"],
      ["no", "Dag;Kampanje;Kampanje-ID;Valutakode;Kostnad;Visninger;Klikk\n21.12.2026;Vår;21345678901;SEK;1 087,11;5 579;31\nTotalt: konto;;;SEK;1 087,11;5 579;31"],
      ["fi", "Päivä;Kampanja;Kampanjan tunnus;Valuuttakoodi;Kustannus;Näyttök.;Klikkaukset\n21.12.2026;Vår;21345678901;SEK;1 087,11;5 579;31\nYhteensä: tili;;;SEK;1 087,11;5 579;31"],
      ["pl", "Dzień;Kampania;Identyfikator kampanii;Kod waluty;Koszt;Wyśw.;Kliknięcia\n21.12.2026;Vår;21345678901;SEK;1 087,11;5 579;31\nŁącznie: konto;;;SEK;1 087,11;5 579;31"],
    ];
    for (const [language, text] of files) {
      const found = read(text);
      expect({ language, platform: found.platform, problems: found.problems, notes: found.notes, rows: brief(found) }).toEqual({ language, platform: "google", problems: [], notes: [TOTALS], rows: [["2026-12-21", "vår", "21345678901", 1087.11, 5579, 31]] });
      expect(read(text.replaceAll(";", "\t")).rows, language).toEqual(found.rows);
    }
  });
  it("reads letters that Excel wrote its own way", () => {
    const text = "Dag;Kampanj;Kostnad\n2026-12-21;Vår & höst;5,50 kr";
    expect(read(latin(text)).rows[0]).toMatchObject({ campaign: "vår-&-höst", amount: 5.5 }); expect(read(new TextEncoder().encode(text)).rows).toEqual(read(latin(text)).rows);
    expect(decode(new Uint8Array(Buffer.from("Dag\tKampanj", "utf16le")))).toBe("Dag\tKampanj");
  });
  it("takes link clicks before all clicks, wherever they stand", () => {
    const found = read("Campaign name,Day,Amount spent (SEK),Clicks (all),Link clicks,Impressions\nLaunch,2026-12-21,10,90,12,\"1,861\"");
    expect(brief(found)).toEqual([["2026-12-21", "launch", null, 10, 1861, 12]]);
  });
  it("knows the names of the months", () => {
    for (const [text, day] of [["21 december 2026", "2026-12-21"], ["21. Dezember 2026", "2026-12-21"], ["21 déc. 2026", "2026-12-21"], ["21 de diciembre de 2026", "2026-12-21"], ["2 marraskuuta 2026", "2026-11-02"], ["2 mars 2026", "2026-03-02"], ["1 maj 2026", "2026-05-01"], ["5 juillet 2026", "2026-07-05"], ["5 juin 2026", "2026-06-05"], ["21 grudnia 2026", "2026-12-21"], ["21 brumaire 2026", null], ["31 februari 2026", null]] as const) expect(dayIn(text), text).toBe(day);
  });
  it("sees a currency in the name of the column, in a column and beside the amount", () => {
    expect(headOf("Amount spent (SEK)")).toEqual({ name: "amount spent", currency: "SEK" }); expect(headOf("Cost all")).toEqual({ name: "cost all", currency: null }); expect(headOf("Campaign_Name")).toEqual({ name: "campaign name", currency: null });
    for (const amount of ["USD 12.50", "$12.50", "12.50 USD", "US$12.50"]) expect(read(`Day,Campaign,Cost\n2026-12-21,Launch,${amount}`).problems, amount).toEqual(["One line could not be read: the amount is in USD, and this site counts in SEK. Change it to SEK first, or let this site count other currencies as well, in its settings."]);
    for (const [amount, currency] of [["$12.50", "CAD"], ["12,50 kr", "NOK"], ["12,50 €", "EUR"], ["¥1,250", "JPY"]] as const) expect(read(`Day;Campaign;Cost\n2026-12-21;Launch;${amount}`, {}, { currency })).toMatchObject({ problems: [], assumed: null, rows: [{ currency }] });
  });
});

describe("what goes wrong in a file", () => {
  it("says what to do about a file that is no text, or too large", () => {
    const start = (...bytes: number[]) => new Uint8Array([...bytes, ...new Array(40).fill(0)]);
    expect(read(start(0x50, 0x4b, 3, 4)).problems[0]).toMatch(/\.xlsx or a \.zip.*Export a \.csv instead/); expect(read(new Uint8Array(gzipSync("a"))).problems[0]).toMatch(/Export a \.csv/);
    expect(read(start(0x25, 0x50, 0x44, 0x46)).problems[0]).toMatch(/no table/);
    const began = performance.now();
    expect(read(new Uint8Array(100_000_000)).problems).toEqual([`This file is larger than ${LARGEST / 1_000_000} MB. Export a shorter period, or campaigns instead of ads.`]); expect(performance.now() - began).toBeLessThan(1_000);
    expect(read("")).toMatchObject({ rows: [], problems: ["This file is empty."] }); expect(read(new Uint8Array())).toMatchObject({ problems: ["This file is empty."] }); expect(read("\n\n , ,\n")).toMatchObject({ rows: [], problems: [expect.any(String)] });
    expect(read(`Day,Campaign,Cost\n${"2026-12-21,Launch,1\n".repeat(20_001)}`).problems).toEqual(["This file has more than 20,000 lines. Bring in a shorter period, or campaigns instead of ads."]);
    expect(read(`Day,Campaign,Cost\n${"2026-12-21,Launch,1\n".repeat(20_000)}`)).toMatchObject({ problems: [], rows: [{ amount: 20_000 }] });
  });
  it("is not held up by a file that was made for it", () => {
    const head = "Day,Campaign,Campaign ID,Cost,Impr.\n", full = (piece: string, before = "") => before + piece.repeat(Math.floor((LARGEST / 4 - before.length) / piece.length)), started = process.cpuUsage();
    for (const piece of ["a;", "\n", "a\n", '"a",', '"', "ab ", "1."]) expect(read(Buffer.from(full(piece))), piece).toMatchObject({ rows: [], problems: [expect.any(String)] });
    const days = (text: string) => read(text).rows.map(({ from, campaign, amount }) => [from, campaign, amount]);
    expect(days(full("1.", `${head}2026-12-21,Launch,1,5,`))).toEqual([["2026-12-21", "launch", 5]]); expect(read(full("ab ", `${head}2026-12-21,`)).problems).toHaveLength(1);
    // What a spreadsheet writes when a whole sheet was marked, and a quote that nobody closed.
    expect(days(full(",,,,\n", `${head}2026-12-21,Launch,,5,1\n`))).toEqual([["2026-12-21", "launch", 5]]);
    expect(days(`${head}2026-12-21,"Launch,,5,1\n${"2026-12-22,Sale,,1,1\n".repeat(2_000)}2026-12-23,"Late, ""very""",,7,1`).map(row => row[2])).toEqual([5, 2_000, 7]);
    // Half a second of work. It was six when a file could hold it up. The clock would also count the turns of others on a busy machine.
    expect(process.cpuUsage(started).user / 1_000).toBeLessThan(3_000);
  });
  it("says which column is missing", () => {
    expect(read("Day,Campaign\n2026-12-21,Launch").problems[0]).toMatch(/no column with an amount/); expect(read("Campaign,Cost\nLaunch,5").problems[0]).toMatch(/no date in this file/);
    expect(read("<!doctype html><title>Sign in</title>").problems[0]).toMatch(/no column with an amount/);
    expect(read("Campaign,Cost\nLaunch,5", { from: "2026-12-01", to: "2026-12-31" })).toMatchObject({ problems: [], rows: [{ from: "2026-12-01", to: "2026-12-31", amount: 5 }] });
    expect(read("Day,Campaign,Cost\n2026-12-21,Launch,").problems).toEqual(["There is no amount in any line of this file."]);
  });
  it("takes the period from the lines above when the days are missing", () => {
    expect(read("Campaign report\n1 december 2026 – 22 december 2026\nCampaign,Cost\nLaunch,5").rows[0]).toMatchObject({ from: "2026-12-01", to: "2026-12-22" });
    expect(read('"Report Time: 12/01/2026, 12/22/2026"\nCampaign,Spend,Currency\nLaunch,5,SEK').rows[0]).toMatchObject({ from: "2026-12-01", to: "2026-12-22" });
  });
  it("names the line for each mistake, with its number in the file, and not all of a hundred", () => {
    const found = read('Report\n\nDay,Campaign,Cost\n2026-12-21,"Two\nlines",5\n2026-12-21,Launch,abc\nsoon,Launch,5\n2026-12-21,Launch,-5\n2026-12-22,Launch,999999999\n2026-12-22,Launch,1');
    expect(found.problems).toEqual(['Line 6: "abc" is not an amount.', 'Line 7: "soon" is not a date. Write it as 2026-12-31.', "Line 8: the amount is below zero.", "Line 9: the amount is too large."]);
    expect(brief(found).map(row => row.slice(0, 4))).toEqual([["2026-12-21", "two-lines", null, 5], ["2026-12-22", "launch", null, 1]]);
    const many = read(`Day,Campaign,Cost\n${"2026-12-21,Launch,x\n".repeat(120)}`);
    expect(many.problems).toHaveLength(21); expect(many.problems[20]).toBe("100 more lines could not be read.");
    expect(read(`Day,Campaign,Currency,Cost\n${"2026-12-21,Launch,USD,1\n".repeat(1_200)}`).problems).toEqual([expect.stringMatching(/^1,200 lines could not be read: the amount is in USD/)]);
  });
  it("asks when a date can mean two days, and not when the file or the calendar says it", () => {
    const dates = (...days: string[]) => `Day,Campaign,Cost\n${days.map(day => `${day},Launch,1`).join("\n")}`;
    expect(read(dates("03/04/2026"))).toMatchObject({ rows: [], ask: { text: "03/04/2026", dmy: "2026-04-03", mdy: "2026-03-04" } });
    expect(read(dates("03/04/2026"), { slashes: "mdy" }).rows[0].from).toBe("2026-03-04"); expect(read(dates("03/04/2026", "03/14/2026")).rows[0].from).toBe("2026-03-04"); expect(read(dates("03/04/2026", "14/04/2026")).rows[0].from).toBe("2026-04-03");
    // Nobody has paid for a day that is still to come.
    expect(readCostFile(dates("04/03/2026"), sek, {}, new Date("2026-03-20T12:00:00Z")).rows[0].from).toBe("2026-03-04"); expect(read(dates("05/05/2026")).rows[0].from).toBe("2026-05-05");
  });
  it("leaves out totals and keeps a campaign that sounds like one", () => {
    const found = read("Day,Campaign,Cost\n2026-12-21,Total makeover,5\n2026-12-21,Summer sale,6\nGesamt,,11\n,Totalt,11");
    expect(brief(found).map(row => row[1])).toEqual(["total-makeover", "summer-sale"]); expect(found.notes[0]).toBe("2 lines hold totals, so they were left out.");
    expect(["Total", "Total: Account", "Subtotal", "I alt: konto", "Summa"].every(text => TOTAL.test(text))).toBe(true); expect(["Totally", "Summary", "Sumo", "Total makeover"].some(text => TOTAL.test(text))).toBe(false);
  });
  it("adds up the parts of a campaign, and keeps a zero, because it takes away what was there", () => {
    const found = read("Day,Campaign,Campaign ID,Cost,Impressions,Clicks\n2026-12-21,Launch,21345678901,5.1,100,3\n2026-12-21,Launch,21345678901,0.2,--,--\n2026-12-22,Launch,21345678901,0,0,0\n2026-12-22,Rest,21345678902,0,40,0\n2026-12-22,Empty,21345678903,--,--,--");
    expect(brief(found)).toEqual([["2026-12-21", "launch", "21345678901", 5.3, 100, 3], ["2026-12-22", "launch", "21345678901", 0, 0, 0], ["2026-12-22", "rest", "21345678902", 0, 40, 0]]);
  });
  it("says that a spreadsheet program has cut the numbers of the campaigns", () => {
    const found = read("Day;Campaign;Campaign ID;Cost\n2026-12-21;Launch;2,13457E+10;5\n2026-12-21;Other;=\"21345678902\";5\n2026-12-21;Third;c:21345678903;5");
    expect(brief(found).map(row => row[2])).toEqual([null, "21345678902", "21345678903"]); expect(found.notes[0]).toMatch(/shortened the campaign ids/);
  });
  it("lets somebody say which column is which, and which currency it is", () => {
    const text = "wann,was,wieviel\n2026-12-21,Launch,5\n2026-12-22,Launch,7";
    expect(read(text)).toMatchObject({ rows: [], heads: ["wann", "was", "wieviel"], problems: [expect.stringMatching(/no column with an amount/)] });
    const found = read(text, { columns: { day: 0, campaign: 1, amount: 2 }, platform: "google", currency: "eur" }, { currency: "SEK", convert: true });
    expect(found).toMatchObject({ problems: [], assumed: "EUR", columns: { day: 0, campaign: 1, amount: 2 } }); expect(found.rows.map(({ amount, currency }) => [amount, currency])).toEqual([[5, "EUR"], [7, "EUR"]]);
    // A column that was recognised and is wrong can be taken away.
    expect(read("Day,Campaign,Cost,Clicks\n2026-12-21,Launch,5,3", { columns: { clicks: -1 } }).rows[0].clicks).toBeNull();
  });
  it("survives what no platform would send", () => {
    const began = performance.now();
    read(`amount\n${'"'.repeat(300_000)}`); read(`amount,date\n${"9".repeat(300_000)},${" ".repeat(300_000)}x`); read(",".repeat(300_000)); read(`Day,Campaign,Cost\n2026-12-21,"${"x".repeat(500_000)}`); read(`Day,Campaign,Cost\n${'2026-12-21,"a,1\n'.repeat(5_000)}`); read("\ufeff\ufeff,\0,\n\0");
    expect(performance.now() - began).toBeLessThan(5_000);
    // A quote that nobody closes is only a sign, and does not swallow what follows.
    expect(read('Day,Campaign,Cost\n2026-12-21,"Open quote,5\n2026-12-22,Launch,6').rows.map(row => [row.campaign, row.amount])).toEqual([['"open-quote', 5], ["launch", 6]]); expect(read('Day,Campaign,Cost\n2026-12-21,Say "yes",5').rows[0].campaign).toBe('say-"yes"');
    const personal = read("Day,Campaign,Cost,Source\n2026-12-21,jo@example.com,5,google\n2026-12-21,Launch,5,+46 70 123 45 67");
    expect(personal.rows[0]).toMatchObject({ campaign: null }); expect(JSON.stringify(personal)).not.toMatch(/jo@example|123 45 67/);
  });
  it("reads whole numbers however they are grouped", () => {
    for (const [text, number] of [["1,861", 1861], ["1.861", 1861], ["1 861", 1861], ["1\u00a0861\u202f000", 1861000], ["12", 12], ["12.00", 12], ["1,234,567", 1234567], ["", null], ["--", null], ["12.5%", null], ["-3", null]] as const) expect(readCount(text), text).toBe(number);
    expect(columnsIn(["Clicks (all)", "Clicks"])).toEqual({ clicks: 1 });
  });
});

describe("one cost", () => {
  it("knows the same platform by all of its names", () => {
    for (const [source, platform] of [["facebook", "meta"], ["FB", "meta"], ["meta-ads", "meta"], ["ig", "meta"], ["facebook.com", "meta"], ["l.facebook.com", "meta"], ["adwords", "google"], ["google_ads", "google"], ["bing", "microsoft"], ["bing-ads", "microsoft"], ["microsoft", "microsoft"], ["twitter", "x"], ["t.co", "x"], ["linkedin.com", "linkedin"], ["tt", "tiktok"], ["newsletter", null], ["", null], [null, null]] as const) expect(platformOf(source), String(source)).toBe(platform);
    expect(alike("facebook", "meta")).toBe(true); expect(alike("facebook", "google")).toBe(false); expect(alike("acme", "acme")).toBe(true); expect(alike("acme", null)).toBe(false);
    for (const platform of PLATFORMS) expect(channelOf(sek, PLATFORM[platform].source, null)).toEqual({ channel: PLATFORM[platform].channel });
  });
  it("reads a row from somebody's program, with what was shown and clicked", () => {
    expect(parseCost({ date: "2026-12-21", source: "google", campaign: "Launch", campaignId: "21345678901", amount: 12.5, impressions: 900, clicks: "7" }, sek)).toEqual({ from: "2026-12-21", to: "2026-12-21", channel: "Paid search", source: "google", campaign: "launch", campaignId: "21345678901", amount: 12.5, currency: "SEK", impressions: 900, clicks: 7 });
    expect(parseCost({ date: "2026-12-21", source: "google", amount: 0 }, sek)).toMatchObject({ amount: 0, impressions: null, clicks: null });
    for (const [row, message] of [[null, /must be an object/], [[], /must be an object/], [{ date: "2026-12-21", source: "google", amount: 1, clicks: 1.5 }, /Give clicks as a whole number/], [{ date: "2026-12-21", source: "google", amount: 1, impressions: -1 }, /Give impressions as a whole number/], [{ date: "2026-12-21", source: "google", amount: 1, currency: "USD" }, /^The amount is in USD, and this site counts in SEK/], [{ date: "2026-12-21", source: "google", amount: 1, currency: "kronor" }, /three letters/], [{ source: "google", amount: 1 }, /Give the day/]] as const) expect(() => parseCost(row, sek), JSON.stringify(row)).toThrow(message);
    expect(parseCost({ date: "2026-12-21", source: "google", amount: 1, currency: "usd" }, { currency: "SEK", convert: true })).toMatchObject({ amount: 1, currency: "USD" });
  });
});
