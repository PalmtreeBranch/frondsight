import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { at, from, insert, makeSite, reset, sql, stop } from "./helpers.ts";
import { Params } from "../lib/core/db.ts";
import { GET } from "../app/api/v1/reports/[name]/route.ts";
import { createKey } from "../lib/auth/keys.ts";
import { withQuery } from "../lib/href.ts";
import { hostOf, scrubPath } from "../lib/ingest/privacy.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { narrow } from "../lib/narrow.ts";
import { listAccounts } from "../lib/query/accounts.ts";
import { sourceReport, spendIn } from "../lib/query/attribution.ts";
import { DIMENSIONS, FILTER_NAMES, filterSql, readFilters, testsOf, type Filters } from "../lib/query/filters.ts";
import { resolveRange } from "../lib/query/range.ts";
import { breakdown, webOverview } from "../lib/query/web.ts";
import { reportByName } from "../lib/reports/registry.ts";

beforeEach(reset);
afterAll(stop);

const NOW = at("2026-12-22T12:00:00Z"), range = resolveRange({ range: "30d" }, "Europe/Stockholm", NOW);

/** Six visitors. Their letters say who a filter lets through. */
async function six() {
  const site = await makeSite(), hour = (n: number) => at(`2026-12-20T${String(n).padStart(2, "0")}:00:00Z`);
  const visit = async (letter: string, n: number, pages: string[], extra: Record<string, unknown> = {}, events: string[] = []) => {
    const who = letter.repeat(18);
    for (const [i, page] of pages.entries()) await recordBrowserHit(site, { n: "$pageview", u: `https://x.se${page}`, vid: who, ...(i ? {} : extra) }, from(), new Date(+hour(n) + i * 60_000));
    for (const name of events) await recordBrowserHit(site, { n: name, u: `https://x.se${pages.at(-1)}`, vid: who }, from(), new Date(+hour(n) + 600_000));
  };
  await visit("a", 1, ["/", "/pricing"], { r: "https://www.google.com" }, ["signup"]);
  await visit("b", 2, ["/blog/first", "/blog"], { us: "newsletter", um: "email", uc: "spring_sale" });
  await visit("c", 3, ["/blogger"], { us: "newsletter", um: "email", uc: "autumn" });
  await visit("d", 4, ["/Blog/Second"], { us: "x", um: "social", uc: "50%" });
  await visit("e", 5, ["/"]);
  await recordBrowserHit(site, { n: "scrolled", u: "https://x.se/never-viewed", vid: "e".repeat(18) }, from(), new Date(+hour(5) + 60_000));
  await visit("f", 6, ["/", "/blog/first"], { us: "partner" }, ["signup", "call"]);
  // Each came at an hour of their own, which is the place of their letter.
  const letter = "substr('abcdef', extract(hour from s.started_at at time zone 'UTC')::int, 1)";
  await sql(`update frondsight.sessions s set country = case ${letter} when 'a' then 'SE' when 'b' then 'NO' when 'c' then 'SE' when 'd' then 'DE' end`);
  const who = async (filters: Filters) => { const params = new Params(), tests = filterSql(params, "s1", filters); return (await sql<{ letters: string | null }>(`select string_agg(${letter}, '' order by s.started_at) as letters from frondsight.sessions s where ${tests.join(" and ") || "true"}`, params.values))[0].letters ?? ""; };
  return { site, who };
}

describe("what an address says", () => {
  it("is read the same from a page, from an address and from a question", () => {
    expect(readFilters({ channel: "Direct", "page.has": ["/blog", "/docs", "/blog"], utm_campaign: " Spring Sale", "utm_campaign.has": "Spring S", nonsense: "x", country: "", "country.not": ["", " "], "exit.is": "/" })).toEqual({ channel: "Direct", "page.has": ["/blog", "/docs"], utm_campaign: "spring-sale", "utm_campaign.has": "Spring S" });
    expect(readFilters(new URLSearchParams("channel=Direct&channel=Email&channel=Direct&country.not=SE&by=entry"))).toEqual({ channel: ["Direct", "Email"], "country.not": "SE" });
    const many = readFilters({ page: Array.from({ length: 80 }, (_, i) => `/${i}`), entry: `/${"a".repeat(900)}`, exit: 7, os: [7, "iOS"] });
    expect([many.page!.length, many.entry!.length, many.exit, many.os]).toEqual([50, 300, undefined, "iOS"]);
    expect(testsOf({ "page.hasnt": "/a", channel: ["b", "c"] })).toEqual([{ name: "channel", key: "channel", test: "is", values: ["b", "c"] }, { name: "page.hasnt", key: "page", test: "hasnt", values: ["/a"] }]);
    expect(FILTER_NAMES).toHaveLength((Object.keys(DIMENSIONS).length + 2) * 4 + 2 + 4);
  });
  it("means the same when somebody wrote it by hand", () => {
    const read = (name: string, ...values: string[]) => readFilters({ [name]: values })[name as "page"];
    expect(read("country", "se", "sweden", "UK", "USA", "Côte d’Ivoire", "Atlantis", "(none)")).toEqual(["SE", "GB", "US", "CI", "Atlantis", "(none)"]);
    expect(read("device.not", "mobile", "TABLET", "Console")).toEqual(["Mobile", "Tablet", "Console"]);
    expect([read("channel", "direct", "Organic Search", "newsletter"), read("browser", "samsung internet", "Vivaldi"), read("os", "macos")]).toEqual([["Direct", "Organic search", "newsletter"], ["Samsung Internet", "Vivaldi"], "macOS"]);
    expect(read("page", "pricing", "/pricing/", "https://www.example.com/pricing/?a=b#c", "/", "blog/*", "/orders/3f2b8c1e-1111-4222-8333-444455556666")).toEqual(["/pricing", "/", "/blog/*", "/orders/:id"]);
    expect([read("entry", "docs"), read("host", "https://WWW.example.com/a"), read("referrer", "www.Google.com"), read("host", "www.")]).toEqual(["/docs", "example.com", "google.com", "www."]);
    expect([read("city", "se:Stockholm:Solna", "Springfield"), read("utm_campaign", "Spring Sale"), read("service", "google")]).toEqual([["SE:Stockholm:Solna", "Springfield"], "spring-sale", "Google"]);
    // No text in the database can hold the first of all signs, and Postgres refuses the whole question when it is asked for.
    expect(readFilters({ channel: "Em\0ail", "page.has": "\0", region: "\0SE:Skåne" })).toEqual({ channel: "Email", region: "SE:Skåne" });
    // Nor half of a letter that takes two places, which is what a cut in the middle of one leaves.
    expect([read("page.has", `${"a".repeat(299)}\u{1f600}`), read("utm_source", "\udc00x")]).toEqual(["a".repeat(299), "\ufffdx"]);
    // A part of a text is looked for as it stands.
    expect([read("page.has", "pricing"), read("country.has", "se"), read("channel.hasnt", "direct"), read("host.has", "www.")]).toEqual(["pricing", "se", "direct", "www."]);
  });
  it("comes back from a list as it was", () => {
    for (const address of ["/", "/a%20b%20", "/100%25", "/what%3F", "/a%5Cb", "/a%23b", "/a%09b", "/*", "/a//b", "/Prix%20%C3%A9lev%C3%A9", "/users/3f2b8c1e-1111-4222-8333-444455556666/x", `/${"x/".repeat(200)}`]) { const page = scrubPath(`https://x.se${address}`); expect(readFilters({ page, "entry.not": page }), address).toEqual({ page, "entry.not": page }); }
    for (const address of ["https://www.example.com/a", "https://blå.example", "http://127.0.0.1:3000", "http://[::1]:80/"]) { const host = hostOf(address)!; expect(readFilters({ host, "referrer.not": host }), address).toEqual({ host, "referrer.not": host }); }
  });
  it("is carried along with every value it has", () => {
    const query = { channel: ["Direct", "Email"], "page.not": "/", sort: "leads", p: "2" };
    expect(withQuery("/s1", query, { p: null })).toBe("/s1?channel=Direct&channel=Email&page.not=%2F&sort=leads");
    expect(withQuery("/s1", query, { channel: null, p: null, sort: null, country: ["SE", "NO"] })).toBe("/s1?page.not=%2F&country=SE&country=NO");
    expect(readFilters(new URL(withQuery("https://x.se/s1", query, {})).searchParams)).toEqual({ channel: ["Direct", "Email"], "page.not": "/" });
  });
  it("still leaves something to split by when a filter has several values", () => {
    expect(narrow("country", "SE", { channel: ["Direct", "Email"], entry: "/" }, { saved: [] })).toMatchObject({ country: "SE", by: "channel" });
    expect(narrow("country", "SE", { channel: "Direct", entry: "/" }, { saved: [] })).toMatchObject({ country: "SE", by: "device" });
    expect(narrow("country", "SE", { "entry.not": "/" }, { saved: [] })).toMatchObject({ by: "entry" });
  });
});

describe("whom a filter lets through", () => {
  it("compares with one value, with several, and with none", async () => {
    const { who } = await six(), cases: [Filters, string][] = [
      [{}, "abcdef"], [{ country: "SE" }, "ac"], [{ country: ["SE", "NO"] }, "abc"], [{ country: "(none)" }, "ef"], [{ country: ["SE", "(none)"] }, "acef"],
      [{ "country.not": "SE" }, "bdef"], [{ "country.not": ["SE", "NO"] }, "def"], [{ "country.not": "(none)" }, "abcd"], [{ "country.not": ["(none)", "SE"] }, "bd"],
      [{ country: ["SE", "NO"], "country.not": "NO" }, "ac"], [{ country: "SE", utm_source: "newsletter" }, "c"], [{ utm_medium: "email", "utm_campaign.not": "autumn" }, "b"],
    ];
    for (const [filters, letters] of cases) expect([filters, await who(filters)]).toEqual([filters, letters]);
  });
  it("looks for a part of the text, where no sign means anything else", async () => {
    const { who } = await six(), cases: [Filters, string][] = [
      [{ "entry.has": "blog" }, "bcd"], [{ "entry.has": ["BLOG", "nothing"] }, "bcd"], [{ "entry.hasnt": "blog" }, "aef"], [{ "utm_campaign.has": "%" }, "d"], [{ "utm_campaign.has": "g_s" }, "b"], [{ "utm_campaign.has": "g-s" }, ""],
      [{ "utm_campaign.hasnt": ["spring", "50"] }, "acef"], [{ "utm_campaign.has": "\\" }, ""], [{ "referrer.has": "goog" }, "a"], [{ "referrer.has": "(none)" }, ""],
    ];
    for (const [filters, letters] of cases) expect([filters, await who(filters)]).toEqual([filters, letters]);
  });
  it("takes a star at the end of a page for everything below it", async () => {
    const { who } = await six(), cases: [Filters, string][] = [
      [{ entry: "/blog/*" }, "b"], [{ page: "/blog/*" }, "bf"], [{ page: "/blog" }, "b"], [{ page: "/blog*" }, "bcf"], [{ page: ["/pricing", "/blogger"] }, "ac"], [{ page: "/*" }, "abcdef"], [{ "entry.not": "/*" }, ""], [{ utm_campaign: "spring*" }, ""], [{ page: "/never-viewed" }, ""], [{ event: "scrolled" }, "e"],
    ];
    for (const [filters, letters] of cases) expect([filters, await who(filters)]).toEqual([filters, letters]);
  });
  it("looks at everything in a visit for a page and for an event", async () => {
    const { who } = await six(), cases: [Filters, string][] = [
      [{ event: "signup" }, "af"], [{ event: ["call", "nothing"] }, "f"], [{ "event.not": "signup" }, "bcde"], [{ "event.not": ["signup", "call"] }, "bcde"], [{ "event.has": "SIGN" }, "af"], [{ "event.hasnt": "call" }, "abcde"],
      [{ page: "/", "page.not": "/pricing" }, "ef"], [{ page: "/", event: "call" }, "f"], [{ "page.has": "blog" }, "bcdf"], [{ "page.hasnt": "blog" }, "ae"],
    ];
    for (const [filters, letters] of cases) expect([filters, await who(filters)]).toEqual([filters, letters]);
  });
  it("narrows the figures, the lists, and the API in the same way", async () => {
    const { site } = await six(), filters: Filters = { "country.not": "SE", "page.has": "blog" };
    expect((await webOverview(site, range, filters)).totals).toMatchObject({ visitors: 3, visits: 3, pageviews: 5 });
    // In which order equally many stand depends on the language of the database.
    const [most, ...others] = (await breakdown(site, range, "page", filters)).map(row => [row.value, row.visitors]); expect(most).toEqual(["/blog/first", 2]); expect(others.sort()).toEqual([["/", 1], ["/Blog/Second", 1], ["/blog", 1]]);
    const ask = (name: string, args: object) => reportByName(name)!.run(site, { from: "2026-12-01", to: "2026-12-21", ...args }) as Promise<any>;
    expect((await ask("get_overview", { filters })).web.visitors).toBe(3);
    expect((await ask("get_breakdown", { by: "country", filters: { country: ["SE", "NO"] } })).rows).toMatchObject([{ value: "SE", visitors: 2 }, { value: "NO", visitors: 1 }]);
    const key = await createKey(site.id, "Test", "read"), over = async (path: string) => (await GET(new Request(`http://localhost/api/v1/reports/get_breakdown?by=country&from=2026-12-01&to=2026-12-21${path}`, { headers: { authorization: `Bearer ${key}` } }), { params: Promise.resolve({ name: "get_breakdown" }) })).json();
    expect((await over("&filter.country=SE&filter.country=NO")).rows.map((row: any) => row.value)).toEqual(["SE", "NO"]);
    expect((await over("&filter.country.not=SE&filter.page.has=blog")).rows.map((row: any) => row.value).sort()).toEqual(["(none)", "DE", "NO"]);
    expect(await over("&filter.contry=SE")).toMatchObject({ error: expect.stringContaining('There is no filter called "contry". Did you mean "country"?'), code: "unknown_argument", field: "filter.contry", known: expect.arrayContaining(["country"]) });
    for (const wrong of [{ contry: "SE" }, { "country.is": "SE" }, { "country.nope": "SE" }]) await expect(ask("get_overview", { filters: wrong })).rejects.toThrow("There is no filter called");
    for (const wrong of [["SE"], "SE"]) await expect(ask("get_overview", { filters: wrong })).rejects.toThrow("must be an object");
  });
});

describe("what an account did that is left out of the reports", () => {
  it("was done by that account, and by nobody else who was the same visitor or the same user", async () => {
    const site = await makeSite("s1"), day = (n: number) => at(`2026-12-${n}T10:00:00Z`), uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    for (const [id, excluded] of [["x", true], ["y", false]] as const) await insert("accounts", { site_id: "s1", id, first_seen_at: day(10), created_at: day(10), excluded, props: "{}" });
    // Each of the two came without a name, came in as the account and made a report, and came with a user of whom nobody said the account.
    for (const [n, visitor, user, account] of [[1, "pa", null, null], [2, "pa", "ux", "x"], [3, "pb", "ux", null], [4, "pc", null, null], [5, "pc", "uy", "y"], [6, "pd", "uy", null]] as const) {
      await insert("sessions", { site_id: "s1", id: uuid(n), visitor_id: visitor.padEnd(19, "0"), user_id: user, account_id: account, started_at: day(10 + n), last_at: day(10 + n), channel: "Direct", auto_channel: "Direct", entry_path: `/${n}`, exit_path: `/${n}`, pageviews: 1 });
      if (account) await insert("events", { site_id: "s1", ts: day(10 + n), name: "report_made", source: "browser", visitor_id: visitor.padEnd(19, "0"), session_id: uuid(n), user_id: user, account_id: account, path: `/${n}`, props: "{}" });
    }
    const came = async (filters: Filters) => (await breakdown(site, range, "entry", filters)).map(row => row.value).sort().join(" "), listed = async (status: "all" | "excluded", filters: Filters) => (await listAccounts(site, { status, filters })).rows.map(row => row.id);
    expect([await came({}), await came({ reached: "report_made" }), await came({ "reached.not": "report_made" })]).toEqual(["/1 /3 /4 /5 /6", "/4 /5 /6", "/1 /3"]);
    expect([await listed("all", { reached: "report_made" }), await listed("excluded", { reached: "report_made" }), await listed("excluded", { "reached.not": "report_made" })]).toEqual([["y"], ["x"], []]);
  });
});

describe("where credit goes when a report is narrowed", () => {
  it("judges what an account says about itself like a visit, and counts what it does not know as not there", async () => {
    const site = await makeSite("s1", { currency: "SEK" });
    await sql("insert into frondsight.accounts (site_id, id, created_at, first_seen_at, channel, utm_source, attributed_by) values ('s1', 'a1', '2026-12-10', '2026-12-10', 'Partner', 'acme', 'signup'), ('s1', 'a2', '2026-12-10', '2026-12-10', 'Email', 'newsletter', 'signup'), ('s1', 'a3', '2026-12-10', '2026-12-10', 'Referral', null, 'signup')");
    await recordServerEvents(site, [["a1", 10], ["a2", 20], ["a3", 40]].map(([accountId, revenue]) => ({ event: "paid", accountId, revenue, timestamp: "2026-12-11T10:00:00Z" })) as any, NOW);
    const revenue = async (filters: Filters) => (await sourceReport(site, range, { filters })).totals.revenue;
    expect([await revenue({}), await revenue({ channel: ["Partner", "Email"] }), await revenue({ "channel.not": "Partner" }), await revenue({ "utm_source.not": ["acme", "x"] }), await revenue({ "utm_source.has": "C" }), await revenue({ utm_source: "(none)" })]).toEqual([70, 30, 60, 60, 10, 40]);
    expect([await revenue({ country: "SE" }), await revenue({ "country.not": "SE" }), await revenue({ country: "(none)" }), await revenue({ "page.has": "x" }), await revenue({ "page.hasnt": "x" })]).toEqual([0, 70, 0, 0, 70]);
  });
  it("knows what the ads cost that are left", async () => {
    const site = await makeSite();
    await sql("insert into frondsight.spend (site_id, first_day, last_day, channel, auto_channel, utm_source, utm_campaign, amount) values ('s1', '2026-12-10', '2026-12-10', 'Paid search', 'Paid search', 'google', 'a', 10), ('s1', '2026-12-10', '2026-12-10', 'Paid search', 'Paid search', 'bing', null, 20), ('s1', '2026-12-10', '2026-12-10', 'Paid social', 'Paid social', 'x', 'ab', 40)");
    const spent = async (filters: Filters) => Object.fromEntries((await spendIn(site, range, "channel", filters)) ?? []);
    expect([await spent({}), await spent({ "utm_source.not": "google" }), await spent({ utm_source: ["google", "x"] }), await spent({ "utm_campaign.has": "a" }), await spent({ "utm_campaign.hasnt": "b" }), await spent({ utm_campaign: "(none)" })])
      .toEqual([{ "Paid search": 30, "Paid social": 40 }, { "Paid search": 20, "Paid social": 40 }, { "Paid search": 10, "Paid social": 40 }, { "Paid search": 10, "Paid social": 40 }, { "Paid search": 30 }, { "Paid search": 20 }]);
    expect(await spendIn(site, range, "channel", { "country.not": "SE" })).toBeNull();
  });
});
