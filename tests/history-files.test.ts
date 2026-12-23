import { describe, expect, it } from "vitest";
import { placeOf, rowFor, tidy } from "../lib/history/clean.ts";
import { rowsIn, rowsOf, rowText } from "../lib/history/csv.ts";
import { linesOf, openFiles, type Chosen, type Opened } from "../lib/history/files.ts";
import { gather, largestOf, lookThrough } from "../lib/history/look.ts";
import { fold, linesIn, piecesOf } from "../lib/history/pieces.ts";
import { cameIn, customersIn, CUSTOMERS_TEMPLATE, originFrom } from "../lib/history/origins.ts";
import { daysText, planOf, planText, type There } from "../lib/history/plan.ts";
import { COLUMNS, COUNTS, each, howMany, isDay, joined, shared, shares, without, type Counts, type Days, type Line } from "../lib/history/rows.ts";
import { COLUMN_NOTES, TEMPLATE } from "../lib/history/template.ts";
import { hostAllowed } from "../lib/ingest/origin.ts";
import type { Site } from "../lib/core/sites.ts";
import { FILES, ROWS, SOURCES } from "./history-example.ts";
import { zipOf } from "./zip.ts";

/** As Plausible writes it, and as somebody packs it again on a Mac. */
const export_ = zipOf(FILES, { streamed: true, comment: "Created by Zstream" });
const again = zipOf({ "example/": "", ...Object.fromEntries(Object.entries(FILES).reverse().map(([name, text]) => [`example/${name}`, text])), "__MACOSX/example/._imported_visitors_20261101_20261105.csv": "no", "example/.DS_Store": "no" }, { packed: true });
const open = (blob: Blob, name = "export.zip") => openFiles([{ name, blob }]);
const text = (content: string, name = "history.csv"): Chosen => ({ name, blob: new Blob([content]) });
const all = async (opened: Opened) => { const lines: Line[] = []; let bad = 0, problems: string[] = []; for await (const step of linesOf(opened)) { lines.push(...step.lines); ({ bad, problems } = step); } return { lines, bad, problems }; };
const { own } = placeOf({ hostnames: ["example.com"] });
const rowsFrom = async (opened: Opened) => { const rows = []; for await (const { groups } of gather(linesOf(opened))) for (const { lines } of groups) rows.push(...lines.map(line => rowFor(line, { own }))); return rows; };
const counts = (row: Counts) => COUNTS.map(name => row[name]), sorted = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).sort();
const refuses = (work: Promise<unknown>, words: string) => expect(work).rejects.toThrow(words);

describe("a zip", () => {
  it("gives what is in it, whether it was packed or only put together", async () => {
    for (const zip of [export_, again]) {
      const opened = await open(zip), rows = (await rowsFrom(opened)).filter(row => row.day < "2026-11-04");
      expect(opened).toMatchObject({ form: "plausible", size: 6222, left: [expect.stringContaining("imported_custom_props")] });
      // The country that Plausible did not know is worked out when everything has arrived.
      expect(sorted(rows.filter(row => row.kind !== "source").map(row => [row.day, row.kind, row.value, ...counts(row)]))).toEqual(sorted(ROWS.slice(0, -1)));
      expect(sorted(rows.filter(row => row.kind === "source").map(row => [row.day, row.channel, row.referrer_host, row.utm_source, row.utm_medium, row.utm_campaign, row.utm_content, row.utm_term, ...counts(row)]))).toEqual(sorted(SOURCES));
    }
  });
  it("is refused with a sentence when it is cut, spoilt or made to do harm", async () => {
    await refuses(open(export_.slice(0, -1)), "not a zip file, or a part of it is missing");
    await refuses(open(zipOf(FILES, { method: 12 })), "unusual way");
    await refuses(openFiles([{ name: "export.zip", blob: again }], 1_000), "too large");
    await refuses(open(zipOf(FILES, { lie: () => ({ at: 0xfffffff0 }) })), "damaged");
    await refuses(open(zipOf({ ...FILES, "x.csv": "" }).slice(0, 0)), "cannot be read");
    // What the directory says about a file is wrong, which is found out while it is read.
    for (const lie of [{ size: 10 }, { size: 10_000 }, { crc: 1 }, { at: 1 }]) for (const packed of [true, false]) await refuses(open(zipOf(FILES, { packed, lie: entry => (entry.at ? {} : lie) })).then(all), "damaged");
    // A small archive that unpacks to more than it says would otherwise fill the memory.
    await refuses(open(zipOf({ "imported_visitors.csv": "date,visitors\n".padEnd(5_000_000, "x") }, { packed: true, lie: () => ({ size: 1_000 }) })).then(all), "damaged");
  });
  it("needs the totals, and each list once", async () => {
    await refuses(open(zipOf({ "imported_pages_20261101_20261105.csv": "date,page,visitors\n" })), "The file of visitors is missing");
    await refuses(open(zipOf({ "imported_visitors_20261101_20261105.csv": "date,visitors\n", "b/imported_visitors_20261101_20261102 (1).csv": "date,visitors\n" })), "two files of visitors");
    await refuses(open(zipOf({ "visitors.csv": "date,visitors,pageviews,bounce_rate\n2026-11-01,1,1,50\n", "pages.csv": "name,visitors\n/,1\n" })), "This is the export from the dashboard, and its lists have no days.");
    await refuses(open(zipOf({ "readme.txt": "hello", "photo.jpg": "x" })), "no file with history");
    await refuses(open(zipOf({})), "no file with history");
    await refuses(open(zipOf({ "imported_visitors_20261101_20261105.csv": "day2,visitors\n2026-11-01,1\n" })).then(all), 'has no column "date"');
    await refuses(open(zipOf({ "imported_visitors.csv": "date,visitors\n", "imported_browsers.csv": "date,visitors\n" })).then(all), 'has no column "browser"');
  });
});

describe("a table", () => {
  const bytes = async function* (content: string | Uint8Array, by: number) { const data = typeof content === "string" ? new TextEncoder().encode(content) : content; for (let at = 0; at < data.length; at += by) yield data.slice(at, at + by); };
  const read = async (content: string | Uint8Array, by = 1) => { const found: string[][] = []; for await (const { rows } of rowsOf(bytes(content, by))) found.push(...rows); return found; };
  it("is read the same wherever the pieces of it end", async () => {
    const want = [["date", "a", "b"], ["1", 'x, "y"\r\nz', ""], ["2", "", "å€𝄞"], ["3", "", ""], ["4", "\\", '"']];
    for (const end of ["\n", "\r\n", "\r"]) for (const last of [end, ""]) for (const mark of ["", "\ufeff"]) for (const by of [1, 2, 3, 7, 1_000]) {
      const content = `${mark}${["date,a,b", '"1","x, ""y""\r\nz",', '2,"",å€𝄞', "", "3,\\N,", '4,\\,""""'].join(end)}${last}`;
      expect(await read(content, by), JSON.stringify([end, last, mark, by])).toEqual(want);
    }
  });
  it("can come out of a spreadsheet", async () => {
    expect(await read("date;visitors\r\n2026-11-01;4\r\n")).toEqual([["date", "visitors"], ["2026-11-01", "4"]]);
    expect(await read("date\tvisitors\n2026-11-01\t4\n", 5)).toEqual([["date", "visitors"], ["2026-11-01", "4"]]);
    expect(await read(Buffer.from("\ufeffdate\tvalue\r\n2026-11-01\tMalmö\r\n", "utf16le"), 3)).toEqual([["date", "value"], ["2026-11-01", "Malmö"]]);
    expect(await read("")).toEqual([]);
  });
  it("says which row cannot be read", async () => {
    await refuses(read('a,b\n1,2\n"x,3\n'), "Row 3 cannot be read");
    await refuses(read('a,b\nx"y",3\n'), "Row 2 cannot be read");
    await refuses(read('a,b\n"x"y,3\n'), "Row 2 cannot be read");
    // One quotation mark too many must not collect the whole file.
    await refuses(read(`a,b\n"x,3\n${"1,2\n".repeat(60_000)}`, 5_000), "Row 2 cannot be read");
  });
  it("comes back out of its own text", () => { const cells = ["", 'a "b"', "x,y", "1\n2", "\\N", "plain"]; expect(rowsIn(rowText(cells))).toEqual([cells]); });
});

describe("a file of one's own", () => {
  it("can be sums of days alone, or lists by name", async () => {
    expect((await all(await openFiles([text("Date,Visitors,Page views\n2026-11-01,4,6\n")]))).lines).toEqual([{ day: "2026-11-01", kind: "all", value: undefined, visitors: 4, visits: 0, pageviews: 6, bounces: 0, seconds: 0, events: 0 }]);
    const { lines, bad } = await all(await openFiles([text("day;list;value;utm_source;sessions;visitors;visit_duration\n2026-11-01;Total;;;5;4;12.4\n20261101;entry page;https://example.com/pricing?a=1;;1;1;\n1.11.2026;source;Google;;1;1;\n2026-11-01 00:00:00;Referrer;;Newsletter;1;1;\n")]));
    expect(bad).toBe(0);
    expect(lines.map(line => tidy(line)).map(line => [line!.day, line!.kind, line!.value, line!.utm_source, line!.visits, line!.seconds])).toEqual([
      ["2026-11-01", "all", null, undefined, 5, 12], ["2026-11-01", "entry", "/pricing", undefined, 1, 0], ["2026-11-01", "source", "google.com", null, 1, 0], ["2026-11-01", "source", null, "newsletter", 1, 0],
    ]);
  });
  it("may have dates with slashes when one of them says what comes first", async () => {
    const days = async (...dates: string[]) => (await all(await openFiles([text(`date,visitors\n${dates.map(date => `${date},1\n`).join("")}`)]))).lines.map(({ day }) => day);
    expect(await days("3/4/2026", "13/4/2026")).toEqual(["2026-04-03", "2026-04-13"]);
    expect(await days("3/4/2026", "3/14/2026")).toEqual(["2026-03-04", "2026-03-14"]);
    await refuses(days("3/4/2026", "4/4/2026"), "can be read in two ways");
  });
  it("counts what it cannot read, and goes on", async () => {
    const { lines, bad, problems } = await all(await openFiles([text("date,list,value,visitors\n2026-02-31,total,,4\n2026-11-01,towns,Malmö,4\n2026-11-01,total,,-4\n2026-11-01,total,,four\nyesterday,total,,1\n,total,,1\n2026-11-01,total,,4\n")]));
    expect(lines).toHaveLength(1);
    expect(bad).toBe(6);
    expect(problems).toEqual(['history.csv, row 2: there is no day "2026-02-31".', 'history.csv, row 3: there is no list "towns".', 'history.csv, row 4: visitors cannot be "-4".', 'history.csv, row 5: visitors cannot be "four".', 'history.csv, row 6: there is no day "yesterday".']);
  });
  it("is told from what holds no history", async () => {
    await refuses(openFiles([text("name,email\nx,y\n")]), 'history.csv cannot be read. It needs a line of names at the top, with "date" and "visitors" among them.');
    await refuses(openFiles([text("<html><body>No</body></html>")]), "cannot be read");
    await refuses(openFiles([text("date,visitors\n2026-11-01,1\n"), text("date,visitors\n2026-11-01,1\n")]), "one export at a time");
    await refuses(openFiles([]), "no file with history");
    await refuses(lookThrough(await openFiles([text("date,visitors\n2026-11-01,0\n")])), "nothing in it that was counted");
    await refuses(lookThrough(await openFiles([text("date,list,value,visitors\n2026-11-01,page,/,1\n")])), 'Every day needs a row with the list "total"');
  });
});

describe("the template", () => {
  it("can be brought in as it is, with every list in it", async () => {
    const opened = await openFiles([text(TEMPLATE)]), { lines, bad } = await all(opened), look = await lookThrough(opened);
    expect(bad).toBe(0);
    expect(new Set(lines.map(({ kind }) => kind)).size).toBe(11);
    expect(look).toMatchObject({ first: "2025-01-01", last: "2025-01-02", bad: 0, missing: [], problems: [], crowded: {}, stretches: [["2025-01-01", "2025-01-02"]] });
    // Every column is explained, and none that is not there.
    expect(COLUMN_NOTES.flatMap(([names]) => names.split(", "))).toEqual([...COLUMNS]);
  });
  it("adds up, because somebody will copy how it does so", async () => {
    const { lines } = await all(await openFiles([text(TEMPLATE)])), [total] = lines, sources = lines.filter(({ kind }) => kind === "source");
    for (const name of ["visits", "pageviews", "bounces", "seconds"] as const) expect([name, sources.reduce((sum, line) => sum + line[name]!, 0)]).toEqual([name, total[name]]);
    for (const line of lines) expect([line.kind, line.visitors! <= line.visits!, line.bounces! <= line.visits!]).toEqual([line.kind, true, true]);
  });
});

describe("a list of customers", () => {
  const list = (content: string, guard?: boolean) => customersIn(text(content, "customers.csv"), guard);
  it("says who came from where and since when", async () => {
    expect(await list(CUSTOMERS_TEMPLATE)).toEqual({ bad: 0, problems: [], rows: [
      { who: "acc_1042", first: "2025-03-01", origin: { utm_source: "google", utm_medium: "cpc", utm_campaign: "spring-sale", landing_path: "/pricing" } },
      { who: "cus_example", first: "2025-03-02", origin: { referrer: "news.example.org", landing_path: "/" } },
      { who: "acc_1043", first: null, origin: { utm_source: "newsletter", utm_medium: "email" } },
    ] });
    // Other names for the columns, semicolons, and a source that is the name of a site.
    expect((await list("Account ID;First visit;Source;UTM medium\na1;1.5.2026;Hacker News;\na2;2026-05-02 10:22;hn;Social\na3;;direct;\na4;31.12.2025;;\n")).rows).toEqual([
      { who: "a1", first: "2026-05-01", origin: { referrer: "news.ycombinator.com" } }, { who: "a2", first: "2026-05-02", origin: { utm_source: "hn", utm_medium: "social" } }, { who: "a3", first: null, origin: { channel: "Direct" } }, { who: "a4", first: "2025-12-31", origin: null },
    ]);
  });
  it("leaves out what cannot be read, and says what that is", async () => {
    const { rows, bad, problems } = await list('customer,source,first_seen\na1,google,2025-01-01\nsomebody@example.com,google,2025-01-01\na1,bing,2025-01-02\n,google,\na2,,\na3,google,tomorrow\n"+46 70 123 45 67",x,\n');
    expect(rows).toEqual([{ who: "a1", first: "2025-01-01", origin: { referrer: "google.com" } }]);
    expect(bad).toBe(6);
    expect(problems).toEqual(["Row 3: Send your own id or the customer's number, not an email address.", "Row 4: This customer stands further up already.", "Row 5: There is no id in it.", "Row 6: It does not say where this customer came from.", 'Row 7: "tomorrow" is not a day.']);
  });
  it("is refused as a whole when nothing in it helps", async () => {
    await refuses(list("customer,source\na@example.com,google\nb@example.com,bing\n"), "Send your own id or the customer's number, not an email address.");
    await refuses(list("name,source\nAcme,google\n"), 'needs a line of names at the top, with "customer" among them');
    await refuses(list(""), 'with "customer" among them');
    await refuses(list("customer,source\n"), "There is no customer in this list");
    await refuses(list("customer,first_seen\na1,3/4/2025\na2,5/6/2025\n"), "Write them as 2026-04-03.");
    await refuses(list(`customer,source\n${"a,b\n".repeat(20_001)}`), "A list has room for 20,000 customers.");
    await refuses(customersIn({ blob: { size: 30_000_000 } as Blob }), "too large");
    expect((await list("customer,first_seen\na1,3/4/2025\na2,25/6/2025\n")).rows.map(({ first }) => first)).toEqual(["2025-04-03", "2025-06-25"]);
  });
  it("passes the guard on a page and once more on the server", async () => {
    const { rows } = await list("customer,source,medium,campaign,referrer,landing_page\na1,Jo@Example.com,Mail,Spring Sale,https://www.google.com/search?q=secret,https://example.com/invite/8f14e45fceea167a5a36dedd4bea2543?email=jo@example.com\n");
    expect(rows).toEqual([{ who: "a1", first: null, origin: { utm_medium: "mail", utm_campaign: "spring-sale", referrer: "google.com", landing_path: "/invite/:id" } }]);
    expect(cameIn(rows)).toEqual(rows);
    // A page could have been told to send anything.
    expect(cameIn([...rows, { who: "jo@example.com", first: "2025-01-01" }, { who: "a2", first: "2025-02-31", origin: { referrer: "Google", utm_source: "jo@example.com", nonsense: 1 } }, { who: "a3", origin: { utm_source: ["x"] } }, null, 7, { who: { a: 1 }, first: "2025-01-01" }])).toEqual([...rows, { who: "a2", first: null, origin: { referrer: "google.com" } }]);
    expect(() => cameIn({})).toThrow("no list of customers");
    expect(() => cameIn(new Array(20_001).fill(rows[0]))).toThrow("no list of customers");
    // Whoever switched the guard off keeps addresses as ids.
    expect((await list("customer,source\nJo@example.com,google\n", false)).rows[0].who).toBe("Jo@example.com");
  });
  it("knows a direct visit only when that is said", () => {
    for (const [given, made] of [[{}, null], [{ referrer: "checkout.stripe.com" }, null], [{ referrer: "Direct / None" }, { channel: "Direct" }], [{ utm_source: "(direct)" }, { channel: "Direct" }], [{ landing_path: "/a" }, null], [{ referrer: "Direct", landing_path: "/a" }, { channel: "Direct", landing_path: "/a" }], [{ referrer: "Some Letter" }, { utm_source: "some-letter" }]] as const) {
      expect(originFrom(given)).toEqual(made);
      if (made) expect(originFrom(made)).toEqual(made);
    }
  });
});

describe("a line", () => {
  const of = (line: Partial<Line>) => tidy({ day: "2026-11-01", kind: "page", visitors: 1, ...line })!, row = (line: Partial<Line>) => rowFor(of({ kind: "source", ...line }), { own });
  it("goes through the guard like an event", () => {
    expect(of({ value: "/users/jo@example.com/orders/12345678?token=1#x" }).value).toBe("/users/:redacted/orders/:id");
    expect(tidy({ day: "2026-11-01", kind: "event", value: "Mail to jo@example.com", visitors: 1 })).toBeNull();
    expect(row({ value: "https://news.example.net/a?mail=jo@example.com", utm_campaign: "jo@example.com", utm_term: "070-123 45 67" })).toMatchObject({ referrer_host: "news.example.net", utm_campaign: null, utm_term: null });
    expect(of({ kind: "browser", value: "call 070-123 45 67" }).value).toBeNull();
    expect(of({ kind: "host", value: "WWW.Example.com" }).value).toBe("example.com");
  });
  it("uses the words of FrondSight", () => {
    const names: [Line["kind"], string, string | null][] = [
      ["device", "Laptop", "Desktop"], ["device", "desktop", "Desktop"], ["device", "smart tv", "smart tv"], ["browser", "Mobile Safari", "Safari"], ["browser", "Vivaldi", "Vivaldi"], ["os", "Mac OS", "macOS"], ["os", "Windows 11", "Windows"], ["os", "Ubuntu", "Linux"], ["os", "(not set)", null],
      ["country", "se", "SE"], ["country", "Sweden", "SE"], ["country", "United Kingdom", "GB"], ["country", "UK", "GB"], ["country", "Türkiye", "TR"], ["country", "Turkey", "TR"], ["country", "Myanmar", "MM"], ["country", "A1", null], ["country", "ZZ", null], ["country", "Nowhere", null],
    ];
    for (const [kind, theirs, ours] of names) expect(of({ kind, value: theirs }).value, theirs).toBe(ours);
    expect(tidy({ day: "2026-11-01", kind: "event", value: "$pageview", events: 1 })).toBeNull();
    expect(tidy({ day: "2026-11-01", kind: "page", value: "/" })).toBeNull();
  });
  it("knows the hosts of the site as a visit does", () => {
    for (const hostnames of [[], ["example.com"], ["example.com", "shop.example.net"]]) for (const host of ["example.com", "www.example.com", "a.b.example.com", "notexample.com", "example.net", "shop.example.net", "localhost", "127.0.0.1", "mac.local", "google.com"])
      expect(placeOf({ hostnames }).own(host), `${host} on ${hostnames}`).toBe(hostnames.length > 0 && hostAllowed({ hostnames } as Site, host));
  });
  it("gets the channel that a visit would have", () => {
    expect(row({ value: "Direct / None" })).toMatchObject({ channel: "Direct", referrer_host: null, utm_source: null });
    expect(row({ value: "example.com" }).channel).toBe("Direct");
    expect(row({ value: "localhost" }).channel).toBe("Other campaign");
    expect(row({ value: "blog.example.com/x" })).toMatchObject({ channel: "Direct", referrer_host: null });
    expect(row({ value: "checkout.stripe.com" }).channel).toBe("Direct");
    expect(row({ value: "Hacker News" })).toMatchObject({ channel: "Organic social", referrer_host: "news.ycombinator.com" });
    expect(row({ value: "Our partner" })).toMatchObject({ channel: "Other campaign", referrer_host: null, utm_source: "our-partner" });
    expect(row({ value: "bing.com", utm_medium: "(msclkid)" })).toMatchObject({ channel: "Paid search", utm_source: "bing", utm_medium: null });
    const rules = [{ id: "1", field: "utm_source", op: "is", value: "Podcast X", channel: "Podcasts" } as const];
    expect(rowFor(of({ kind: "source", utm_source: "podcast x" }), { own, rules })).toMatchObject({ channel: "Podcasts", auto_channel: "Other campaign" });
    expect(rowFor(of({ kind: "source", rest: true, channel: "podcasts", utm_source: "x" }), { own, rules })).toMatchObject({ channel: "Podcasts", auto_channel: "Podcasts", utm_source: null, rest: true });
  });
  it("is the same after it went to the server as text and through the guard once more", async () => {
    const lines: Line[] = [{ value: "/a%2520b/50%25/what%3F%23" }, { value: "/" }, { value: null }, { value: '/"quoted",x' }, { kind: "entry", value: "/%E0%A4%A" }, { kind: "source", value: "Newsletter", utm_medium: "(gclid)" }, { kind: "source", value: "google.com", utm_campaign: "Spring  Sale" }, { kind: "event", value: " Sign  up " }, { kind: "all", seconds: 12 }].map(line => ({ day: "2026-11-01", kind: "page", visitors: 1, ...line }) as Line);
    const opened: Opened = { form: "csv", size: 1, left: [], parts: [{ name: "x.csv", list: null, size: 1, bytes: async function* () { yield new TextEncoder().encode(rowText(["date", "list", "value", "utm_medium", "utm_campaign", "visitors", "seconds"]) + lines.map(line => rowText([line.day, ({ all: "total", entry: "entry_page" } as Record<string, string>)[line.kind] ?? line.kind, line.value, line.utm_medium, line.utm_campaign, line.visitors, line.seconds])).join("")); } }] };
    const pieces: Line[] = [];
    for await (const { text } of piecesOf(opened, await lookThrough(opened), [["2026-11-01", "2026-11-01"]], { place: { own } })) pieces.push(...linesIn(text!).map(line => tidy(line)!));
    expect(pieces.map(line => [line.kind, line.value, line.utm_source, line.utm_medium, line.utm_campaign])).toEqual(lines.map(line => tidy(line)!).map(line => [line.kind, line.value, line.utm_source, line.utm_medium, line.utm_campaign]));
    expect(pieces.map(line => line.value).slice(0, 5)).toEqual(["/a%20b/50%/what?#", "/", null, '/"quoted",x', "/%E0%A4%A"]);
  });
});

describe("days", () => {
  it("are joined, taken out and counted", () => {
    const days: Days = [["2026-03-01", "2026-03-31"], ["2026-01-30", "2026-02-02"]];
    expect(joined([...days, ["2026-02-03", "2026-02-28"]])).toEqual([["2026-01-30", "2026-03-31"]]);
    expect(joined(days, 25)).toEqual([["2026-01-30", "2026-02-02"], ["2026-03-01", "2026-03-31"]]);
    expect(joined(days, 26)).toEqual([["2026-01-30", "2026-03-31"]]);
    expect(without(days, [["2026-02-01", "2026-03-01"], ["2026-03-15", "2026-03-15"]])).toEqual([["2026-01-30", "2026-01-31"], ["2026-03-02", "2026-03-14"], ["2026-03-16", "2026-03-31"]]);
    expect(shared(days, [["2026-02-02", "2026-03-01"]])).toEqual([["2026-02-02", "2026-02-02"], ["2026-03-01", "2026-03-01"]]);
    expect(without(days, [["2025-01-01", "2027-01-01"]])).toEqual([]);
    expect(howMany(days)).toBe(35);
    expect([...each([["2026-02-27", "2026-03-01"]])]).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
    expect(["2026-02-29", "2024-02-29", "2026-2-1", "1899-01-01", "20260201", null].map(isDay)).toEqual([false, true, false, false, false, false]);
  });
});

describe("a look", () => {
  it("says what there is before anything is stored", async () => {
    const steps: number[] = [], look = await lookThrough(await open(export_), (done, all) => { steps.push(done / all); });
    expect(look).toMatchObject({ first: "2026-11-01", last: "2026-11-05", sums: { visitors: 14, visits: 15, pageviews: 23 }, missing: ["host"], stretches: [["2026-11-01", "2026-11-05"]], crowded: {}, bad: 0, without: 0 });
    expect(look.days[1]).toEqual(["2026-11-02", 4, 5, 8, 29]);
    // Whoever came back from paying came from nowhere else, and an address with an id in it is one page with the others.
    expect(look.largest).toEqual({ source: [["Direct", 5], ["google.com", 4], ["chatgpt.com", 1], ["com.google.android.gm", 1], ["facebook", 1]], page: [["/", 7], ["/pricing", 6], ["/blog/how-to-choose", 3], ["/docs", 2], ["/signup", 2]] });
    expect(steps.at(-1)).toBe(1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    // Packed in another way it is the same file, and another file is another one.
    expect((await lookThrough(await open(again))).mark).toBe(look.mark);
    expect((await lookThrough(await open(zipOf({ ...FILES, "imported_visitors_20261101_20261105.csv": FILES["imported_visitors_20261101_20261105.csv"].replace(",4,6,", ",5,6,") })))).mark).not.toBe(look.mark);
  });
  it("finds the largest pages among more of them than it can hold", () => {
    const sums = largestOf(), page = (value: string | null, visitors: number, rest = false): Line => ({ day: "2026-11-01", kind: "page", value, visitors, rest });
    for (let day = 0; day < 60; day++) sums.add([...Array.from({ length: 1_000 }, (_, i) => page(`/once/${day}-${i}`, 1)), page("/", 40), page("/pricing", 30), page(null, 90), page(null, 90, true), ...(day % 2 ? [page("/blog", 12)] : [])]);
    expect(sums.few()).toEqual([["/", 2_400], ["/pricing", 1_800], ["/blog", 360], ["/once/50-0", 1], ["/once/50-1", 1]].map(([name, n], i) => (i < 3 ? [name, n] : [expect.stringMatching(/^\/once\//), n])));
    expect(largestOf().few()).toEqual([]);
  });
  it("finds the stretches without anything, and days without a total", async () => {
    const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}`, days = [1, 2, 9, 17, 18];
    const look = await lookThrough(await openFiles([text(`date,list,value,visitors\n${days.map(n => `${day(n)},total,,1\n`).join("")}2026-03-20,page,/,3\n2026-03-02,page,/,3\n`)]));
    expect(look.stretches).toEqual([["2026-03-01", "2026-03-09"], ["2026-03-17", "2026-03-18"]]);
    expect(look).toMatchObject({ without: 1, lists: ["all", "page"], last: "2026-03-18" });
  });
});

/** A site with more pages and sources in a day than there is room for. */
const crowded = () => {
  const row = (list: string, value: string, source: string, visitors: number) => rowText(["2026-11-01", list, value, source, visitors, visitors, visitors * 2, 0, visitors * 10]);
  return `date,list,value,utm_source,visitors,visits,pageviews,bounces,visit_duration\n${row("total", "", "", 9_000)}${Array.from({ length: 5_000 }, (_, i) => row("page", `/page-${i % 90}/${Math.floor(i / 90)}`, "", 1 + (i % 7))).join("")}${Array.from({ length: 2_500 }, (_, i) => row("source", i % 2 ? `site-${i}.example.net` : "", i % 2 ? "" : `letter-${i}`, 1 + (i % 3))).join("")}${row("device", "Desktop", "", 9_000)}`;
};
const sum = (lines: Line[], name: (typeof COUNTS)[number]) => lines.reduce((all, line) => all + (line[name] ?? 0), 0);

describe("the pieces of a file", () => {
  const cut = async (opened: Opened, days: Days, have: number[] = []) => { const look = await lookThrough(opened), pieces = []; for await (const piece of piecesOf(opened, look, days, { have, place: { own } })) pieces.push({ ...piece, text: piece.text! }); return pieces; };
  it("hold the chosen days and nothing else", async () => {
    const [piece, ...more] = await cut(await open(export_), [["2026-11-02", "2026-11-02"]]), lines = linesIn(piece.text);
    expect(more).toEqual([]);
    expect(new Set(lines.map(({ day }) => day))).toEqual(new Set(["2026-11-02"]));
    expect(lines).toHaveLength(29);
    expect(await cut(await open(export_), [])).toEqual([]);
  });
  it("are small, always the same, and go on after some of them", async () => {
    const days = Array.from({ length: 28 }, (_, i) => `2026-02-${String(i + 1).padStart(2, "0")}`), long = "how/to/choose/a-rope/and-a/saddle/for-the/first-tree/of-the/year";
    const content = `date,list,value,visitors\n${days.map(day => `${day},total,,900\n`).join("")}${days.flatMap(day => Array.from({ length: 320 }, (_, i) => `${day},page,/${long}/å-${i}/${long}/${long}/${long},1\n`)).join("")}`;
    const opened = await openFiles([text(content)]), whole: Days = [["2026-02-01", "2026-02-28"]], pieces = await cut(opened, whole);
    expect(pieces.length).toBeGreaterThan(2);
    expect(pieces.map(({ n }) => n)).toEqual(pieces.map((_, i) => i));
    for (const { text } of pieces) expect(new TextEncoder().encode(text).length).toBeLessThan(1_000_000);
    expect(pieces.flatMap(({ text }) => linesIn(text))).toHaveLength(28 * 321);
    expect(await cut(opened, whole)).toEqual(pieces);
    expect((await cut(opened, whole, [0, 2])).map(({ n, text }) => [n, text])).toEqual(pieces.map(({ n, text }) => [n, n === 0 || n === 2 ? null : text]));
  });
  it("keep the largest of a crowded day, and say what is added up", async () => {
    const opened = await openFiles([text(crowded())]), look = await lookThrough(opened), [piece] = await cut(opened, [["2026-11-01", "2026-11-01"]]), lines = linesIn(piece.text), of = (kind: Line["kind"]) => lines.filter(line => line.kind === kind);
    expect(look.days[0][4]).toBeLessThanOrEqual(3_000);
    expect(lines.length).toBeLessThanOrEqual(3_000);
    expect(lines.length).toBeGreaterThan(2_900);
    expect(of("all")).toHaveLength(1);
    expect(of("device")).toHaveLength(1);
    for (const name of ["visitors", "visits", "pageviews", "seconds"] as const) {
      expect(sum(of("page"), name)).toBe(Array.from({ length: 5_000 }, (_, i) => (1 + (i % 7)) * { visitors: 1, visits: 1, pageviews: 2, seconds: 10 }[name]).reduce((a, b) => a + b));
      expect(sum(of("source"), name)).toBe(Array.from({ length: 2_500 }, (_, i) => (1 + (i % 3)) * { visitors: 1, visits: 1, pageviews: 2, seconds: 10 }[name]).reduce((a, b) => a + b));
    }
    expect(of("page").filter(line => line.rest)).toHaveLength(1);
    expect(Math.min(...of("page").filter(line => !line.rest).map(line => line.visitors!))).toBe(5);
    // Channels stay right: whoever was added up is still a referral or a campaign.
    expect(of("source").filter(line => line.rest).map(line => line.channel).sort()).toEqual(["Other campaign", "Referral"]);
    const channels = new Map<string, number>();
    for (const line of of("source")) { const { channel } = rowFor(tidy(line)!, { own }); channels.set(channel!, (channels.get(channel!) ?? 0) + line.visitors!); }
    expect(Object.fromEntries(channels)).toEqual({ Referral: Array.from({ length: 1_250 }, (_, i) => 1 + ((2 * i + 1) % 3)).reduce((a, b) => a + b), "Other campaign": Array.from({ length: 1_250 }, (_, i) => 1 + ((2 * i) % 3)).reduce((a, b) => a + b) });
  });
  it("lose nothing when a file jumps between days", async () => {
    const lines = Array.from({ length: 5_000 }, (_, i): Line => ({ day: `2026-0${1 + (i % 9)}-1${i % 10}`, kind: i % 5 ? "page" : "country", value: i % 5 ? `/p${i % 301}` : ["SE", "DE", "FR"][i % 3], visitors: 1 + (i % 4) })), sums = new Map<string, number>(), given = new Map<string, number>();
    const steps = async function* () { for (let at = 0; at < lines.length; at += 70) yield { lines: lines.slice(at, at + 70), done: at, all: lines.length, bad: 0, problems: [] }; };
    let most = 0, groups = 0;
    for await (const step of gather(steps(), 500)) for (const group of step.groups) { groups++; most = Math.max(most, group.lines.length); for (const line of group.lines) { expect([line.day, line.kind]).toEqual([group.day, group.kind]); const key = `${line.day} ${line.kind} ${line.value}`; sums.set(key, (sums.get(key) ?? 0) + line.visitors!); } }
    for (const line of lines) { const key = `${line.day} ${line.kind} ${line.value}`; given.set(key, (given.get(key) ?? 0) + line.visitors!); }
    expect(Object.fromEntries(sums)).toEqual(Object.fromEntries(given));
    // It let go of some long before the end.
    expect(groups).toBeGreaterThan(180);
  });
  it("are taken only in the form that the page makes", async () => {
    const [{ text: good }] = await cut(await open(export_), [["2026-11-01", "2026-11-05"]]), head = good.slice(0, good.indexOf("\n") + 1), row = "2026-11-01,page,/,,,,,,1,1,1,,,,,\n";
    expect(linesIn(head + row)).toHaveLength(1);
    for (const wrong of ["", "x", row, head.replace("date", "day") + row, `${head}2026-02-31${row.slice(10)}`, head + row.replace("page", "region"), head + row.replace("page", "toString"), head + row.replace(",1,1,1,", ",-1,1,1,"), head + row.replace(",1,1,1,", ",1e3,1,1,"), `${head}${row.slice(0, -2)}\n`, head + row.repeat(8_001), `${head}2026-11-01,page,/${"x".repeat(1_100_000)},,,,,,1,1,1,,,,,\n`, `${head}"2026-11-01`]) expect(() => linesIn(wrong), wrong.slice(0, 300)).toThrow(/cannot be read/);
  });
  it("share the room of a day fairly", () => {
    expect(shares([1, 50, 200])).toEqual([1, 50, 200]);
    const kept = shares([1, 9_000, 100, 4_000, 0]);
    expect(kept[0]).toBe(1); expect(kept[2]).toBe(100); expect(kept[4]).toBe(0);
    expect(Math.abs(kept[1] - kept[3])).toBeLessThanOrEqual(1);
    expect(kept.reduce((a, b) => a + b)).toBeLessThanOrEqual(2_960);
    expect(fold({ kind: "page", day: "2026-11-01", lines: [{ day: "2026-11-01", kind: "page", value: "/a", visitors: 1, pageviews: 9 }, { day: "2026-11-01", kind: "page", value: "/b", visitors: 2 }, { day: "2026-11-01", kind: "page", value: "/c", visitors: 1, pageviews: 1 }] }, 2, () => null).map(line => [line.value, line.visitors, line.rest])).toEqual([["/b", 2, undefined], ["/a", 1, undefined], [null, 1, true]]);
  });
});

describe("a plan", () => {
  const there = (over: Partial<There> = {}): There => ({ today: "2026-12-23", own: { first: "2026-11-04", visits: 12, again: null }, imports: [], room: null, ...over });
  const look = () => open(export_).then(opened => lookThrough(opened));
  it("stops before the first visit of our own, and before today", async () => {
    const one = await look(), plan = planOf(one, there());
    expect(plan).toMatchObject({ days: [["2026-11-01", "2026-11-03"]], visitors: 11, visits: 12, pageviews: 19, rows: 82, own: 2, full: 0, held: [], taken: [] });
    expect(planText("plausible", one, there(), plan)).toEqual([
      "Plausible, 1 November 2026 to 5 November 2026. 23 page views, 15 visits.",
      "FrondSight counted its first visit on 4 November 2026 (12 visits that day), so the import stops on 3 November 2026. 2 days are left out.",
      "3 days will come in, 1 November 2026 to 3 November 2026: 19 page views and 12 visits.",
    ]);
    const today = there({ today: "2026-11-05", own: null });
    expect(planOf(one, today)).toMatchObject({ days: [["2026-11-01", "2026-11-04"]], own: 1 });
    expect(planText("umami", one, today, planOf(one, today))[1]).toBe("Today is not over yet, so the import stops on 4 November 2026.");
    expect(planOf(one, there({ own: null })).days).toEqual([["2026-11-01", "2026-11-05"]]);
    // A visit of our own from before everything leaves nothing to bring in.
    const late = there({ own: { first: "2026-10-01", visits: 1, again: "2026-11-30" } }), none = planOf(one, late);
    expect(none).toMatchObject({ days: [], rows: 0, own: 5 });
    expect(planText("plausible", one, late, none)).toEqual(expect.arrayContaining([expect.stringContaining("After those first days nothing was counted until 30 November 2026."), "There is no day left to bring in."]));
  });
  it("gives each day to one import, and lets somebody choose which", async () => {
    const one = await look(), imports = [{ id: 7, source: "umami" as const, days: [["2026-10-01", "2026-11-01"], ["2026-11-03", "2026-11-03"]] as Days, ready: true, rows: 9 }, { id: 8, source: "csv" as const, days: [["2026-11-02", "2026-11-02"]] as Days, ready: false, rows: 1 }, { id: 9, source: "own" as const, days: [["2026-11-02", "2026-11-02"]] as Days, ready: true, rows: 1 }];
    const plan = planOf(one, there({ imports }));
    expect(plan).toMatchObject({ days: [["2026-11-02", "2026-11-02"]], held: [{ id: 7, days: [["2026-11-01", "2026-11-01"], ["2026-11-03", "2026-11-03"]] }], taken: [] });
    expect(planText("plausible", one, there({ imports }), plan)).toContain("Umami has 1 November 2026, 3 November 2026 already, so those days stay as they are.");
    const over = planOf(one, there({ imports }), { take: [7] });
    expect(over).toMatchObject({ days: [["2026-11-01", "2026-11-03"]], held: [], taken: [{ id: 7, days: [["2026-11-01", "2026-11-01"], ["2026-11-03", "2026-11-03"]] }] });
    expect(planText("plausible", one, there({ imports }), over)).toContain("1 November 2026, 3 November 2026 come from Umami now, and from this import then.");
    expect(planOf(one, there(), { from: "2026-11-02", to: "2026-11-02" })).toMatchObject({ days: [["2026-11-02", "2026-11-02"]], visits: 5 });
  });
  it("begins with the newest days when there is not room for all", async () => {
    const one = await look(), plan = planOf(one, there({ room: { most: 200_000, left: 60 } }));
    expect(plan).toMatchObject({ days: [["2026-11-02", "2026-11-03"]], rows: 56, full: 1 });
    expect(planText("plausible", one, there(), plan)).toContain("There is room from 2 November 2026 on. 1 day is left out.");
    const none = planOf(one, there({ room: { most: 200_000, left: 5 } }));
    expect(none).toMatchObject({ days: [], rows: 0, full: 3 });
    expect(planText("plausible", one, there(), none).at(-1)).toMatch(/^There is no room left/);
  });
  it("names stretches of days as people do", () => {
    expect(daysText([["2026-11-01", "2026-11-01"]])).toBe("1 November 2026");
    expect(daysText([["2026-01-01", "2026-01-02"], ["2026-02-01", "2026-02-01"], ["2026-03-01", "2026-03-01"], ["2026-04-01", "2026-04-01"]])).toBe("5 days");
  });
});
