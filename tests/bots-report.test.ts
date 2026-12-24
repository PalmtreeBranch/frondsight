import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { from as visitor, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { companyId, idsOf } from "../lib/bots/groups.ts";
import { botById } from "../lib/bots/known.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { botFiles, botPages, botReport, botSeries, botsBySite, botState, errorShare, neverFetched, type BotFilters } from "../lib/query/bots.ts";
import { before, resolveRange, type Range } from "../lib/query/range.ts";

type Site = Awaited<ReturnType<typeof makeSite>>;
let site: Site;
beforeEach(async () => { await reset(); site = await makeSite("s1", { hostnames: ["example.com"], timezone: "Europe/Stockholm" }); });
afterAll(stop);

interface Row { hour: Date; bot: string; proof: string; path: string; status: number; hits: number; span: "hour" | "month" }
const HOUR = 3_600_000, DAY = 24 * HOUR;
const row = (more: Partial<Row> = {}): Row => ({ hour: new Date(Math.floor((Date.now() - 2 * HOUR) / HOUR) * HOUR), bot: "gptbot", proof: "list", path: "/a", status: 200, hits: 1, span: "hour", ...more });
const store = (rows: Partial<Row>[], id = "s1") => { const all = rows.map(row); return sql("insert into frondsight.crawls as c (site_id, span, hour, bot, proof, path, status, hits) select $1, span, hour, bot, proof, path, status, sum(hits) from unnest($2::text[], $3::timestamptz[], $4::text[], $5::text[], $6::text[], $7::smallint[], $8::bigint[]) as t (span, hour, bot, proof, path, status, hits) group by 2, 3, 4, 5, 6, 7", [id, all.map(one => one.span), all.map(one => one.hour), all.map(one => one.bot), all.map(one => one.proof), all.map(one => one.path), all.map(one => one.status), all.map(one => one.hits)]); };
const range = (input: Parameters<typeof resolveRange>[0] = { range: "7d" }) => resolveRange(input, site.timezone);
const daysAgo = (days: number) => new Date(Math.floor((Date.now() - days * DAY) / HOUR) * HOUR);

describe("what bots did in a period", () => {
  it("stands by purpose, company, bot and status, beside the period before", async () => {
    await store([{ hits: 5 }, { status: 404, path: "/old", hits: 2 }, { bot: "chatgpt-user", proof: "failed", hits: 1 }, { bot: "claudebot", status: 0, hits: 4 }, { bot: "slackbot", proof: "none", status: 500 }, { bot: "a-bot-that-left", hits: 2 },
      { hour: daysAgo(9), hits: 3 }, { hour: daysAgo(9), bot: "googlebot", proof: "name", hits: 7 }, { hour: daysAgo(20), hits: 100 }]);
    await makeSite("s2"); await store([{ hits: 50 }], "s2");
    const { totals, before: earlier, classes, companies, statuses, exact } = await botReport(site, range());
    expect(totals).toEqual({ fetches: 15, proven: 13, failed: 1, told: 11, errors: 3, missed: 2 }); expect(earlier).toMatchObject({ fetches: 10, proven: 10 }); expect(errorShare(totals)).toBeCloseTo(3 / 11); expect(exact).toBe(true);
    expect(errorShare({ ...totals, told: 0, errors: 0 })).toBeNull();
    expect(classes.map(({ id, fetches, before }) => [id, fetches, before])).toEqual([["answer", 1, 0], ["search", 0, 7], ["training", 11, 3], ["other", 3, 0]]);
    expect(companies.map(({ name, fetches, before, bots }) => [name, fetches, before, bots.map(bot => `${bot.id} ${bot.fetches}`)])).toEqual([["OpenAI", 8, 3, ["gptbot 7", "chatgpt-user 1"]], ["Anthropic", 4, 0, ["claudebot 4"]], ["Others", 2, 0, ["a-bot-that-left 2"]], ["Slack", 1, 0, ["slackbot 1"]], ["Google", 0, 7, ["googlebot 0"]]].map(([name, ...rest]) => [companies.find(company => company.id === companyId(String(name)))?.name ?? name, ...rest]));
    expect(companies[0].last).toBe(row().hour.toISOString()); expect(companies.at(-1)!.last).toBeNull();
    expect(statuses).toEqual([{ status: 200, fetches: 8 }, { status: 0, fetches: 4 }, { status: 404, fetches: 2 }, { status: 500, fetches: 1 }]);
    expect((await botReport(site, range({ range: "7d", versus: "none" }))).before).toBeNull();
  });
  it("is nothing, and not an error, when no bot came", async () => {
    expect(await botReport(site, range())).toMatchObject({ totals: { fetches: 0 }, before: { fetches: 0 }, companies: [], statuses: [], exact: true });
    expect((await botReport(site, range())).classes).toHaveLength(4);
    expect(await botPages(site, range())).toEqual({ pages: [], of: 0, exact: true });
    expect((await botFiles(site, range())).map(file => [file.id, file.fetches])).toEqual([["robots", 0], ["llms", 0], ["sitemaps", 0], ["markdown", 0]]);
    expect(await neverFetched(site, range(), ["gptbot"])).toEqual({ pages: [], of: 0, sure: true });
    expect(await botState(site)).toEqual({ first: null, last: null, latest: [], checked: 0, failed: 0, proxy: false, quiet: null });
    const series = await botSeries(site, range(), "class"); expect(series.at).toHaveLength(7); expect(series.lines.map(line => line.values.length)).toEqual([7, 7, 7, 7]);
  });
});

describe("any question", () => {
  const paths = ["/", "/a", "/blog/one", "/blog/two", "/blog_x/three", "/robots.txt", "/docs/llms.txt", "/100%", "/B", ""], bots = ["gptbot", "chatgpt-user", "googlebot", "claudebot", "slackbot", "ahrefsbot"], proofs = ["list", "name", "signature", "none", "failed"], statuses = [0, 200, 304, 404, 410, 500];
  /** The same as the database should find, one row after the other. */
  const matches = (one: Row, filters: BotFilters, test: (path: string) => boolean) => (!filters.only?.length || idsOf(filters.only).has(one.bot)) && !idsOf(filters.without ?? []).has(one.bot) && (!filters.proven || ["list", "name", "signature"].includes(one.proof)) && test(one.path);
  it("gives what a look at every row gives", async () => {
    let seed = 5;
    const random = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most, pick = <T>(list: T[]) => list[random(list.length)];
    const all: Row[] = Array.from({ length: 3_000 }, () => row({ hour: daysAgo(random(60 * 24) / 24), bot: pick(bots), proof: pick(proofs), path: pick(paths), status: pick(statuses), hits: 1 + random(5) }));
    await store(all);
    const cases: [BotFilters, (path: string) => boolean][] = [[{}, () => true], [{ only: ["company:openai"] }, () => true], [{ only: ["gptbot", "class:search"], without: ["googlebot"] }, () => true], [{ without: ["kind:seo", "class:training"], proven: true }, () => true], [{ only: ["nobody"] }, () => false],
      [{ page: "/blog/*" }, path => path.startsWith("/blog/")], [{ page: "blog" }, path => path.includes("blog")], [{ page: "/blog_x*" }, path => path.startsWith("/blog_x")], [{ page: "*.txt" }, path => path.endsWith(".txt")], [{ page: "/a" }, path => path === "/a"], [{ page: "/100%" }, path => path === "/100%"], [{ page: "100%" }, path => path.includes("100%")], [{ page: "/b*" }, path => path.startsWith("/b")], [{ page: "https://example.com/blog/one?x=1#y" }, path => path === "/blog/one"], [{ page: "https://example.com" }, path => path === "/"], [{ page: "/*o*" }, path => /^\/.*o/.test(path)], [{ page: " " }, () => true], [{ page: "/blog/_ne" }, () => false], [{ page: "/blog/_ne*" }, () => false]];
    for (const input of [{ range: "7d" }, { range: "30d" }, { range: "24h" }, { range: "month" }, { range: "30d", per: "week", versus: "year" }]) for (const [filters, test] of cases) {
      const period = range(input), within = ({ from, to }: Pick<Range, "from" | "to">) => all.filter(one => one.hour >= from && one.hour < to && matches(one, filters, test)), now = within(period), sum = (rows: Row[]) => rows.reduce((total, one) => total + one.hits, 0), what = JSON.stringify([input, filters]);
      const [report, series, lines, pages, files] = await Promise.all([botReport(site, period, filters), botSeries(site, period, "all", filters), botSeries(site, period, "bot", filters, bots), botPages(site, period, filters), botFiles(site, period, filters)]);
      expect(report.totals, what).toEqual({ fetches: sum(now), proven: sum(now.filter(one => !["none", "failed"].includes(one.proof))), failed: sum(now.filter(one => one.proof === "failed")), told: sum(now.filter(one => one.status)), errors: sum(now.filter(one => one.status >= 400)), missed: sum(now.filter(one => [404, 410].includes(one.status))) });
      expect(report.before!.fetches, what).toBe(sum(within(before(period)))); expect(report.companies.reduce((total, company) => total + company.fetches, 0)).toBe(sum(now)); expect(report.classes.reduce((total, one) => total + one.before, 0)).toBe(sum(within(before(period))));
      expect(series.lines[0].values.reduce((total, value) => total + value, 0), what).toBe(sum(now)); expect(series.at.length).toBe(series.lines[0].values.length);
      for (const line of lines.lines) expect(line.values.reduce((total, value) => total + value, 0), `${what} ${line.id}`).toBe(sum(now.filter(one => one.bot === line.id)));
      expect(pages.of, what).toBe(new Set(now.map(one => one.path)).size); expect(pages.exact).toBe(true);
      for (const page of pages.pages) { const own = now.filter(one => one.path === page.path); expect([page.fetches, page.before, page.missed, page.bots.length, page.statuses.length], `${what} ${page.path}`).toEqual([sum(own), sum(within(before(period)).filter(one => one.path === page.path)), sum(own.filter(one => [404, 410].includes(one.status))), new Set(own.map(one => one.bot)).size, new Set(own.map(one => one.status)).size]); }
      expect(pages.pages.map(page => page.path === "" ? -1 : page.fetches)).toEqual(pages.pages.map(page => page.path === "" ? -1 : page.fetches).toSorted((a, b) => b - a));
      expect(files.map(file => file.fetches), what).toEqual([sum(now.filter(one => one.path === "/robots.txt")), sum(now.filter(one => one.path.endsWith("/llms.txt"))), 0, 0]);
    }
  });
  it("is not slowed down or misled by what somebody types", async () => {
    await store([{ path: `/${"a".repeat(290)}` }, { path: "/it's" }]);
    for (const page of ["*a*a*a*a*a*a*a*b", "%_%_%", "\\", "\\*", "'; drop table frondsight.crawls; --", "*".repeat(200), "a".repeat(5_000)]) { const from = performance.now(); await botPages(site, range(), { page }); expect(performance.now() - from, page.slice(0, 20)).toBeLessThan(1_000); }
    expect((await botPages(site, range(), { page: "it's" })).of).toBe(1); expect((await botPages(site, range(), { page: "*" })).of).toBe(2);
  });
  it("cuts pages into parts, and gives a hundred when nobody says how many", async () => {
    await store(Array.from({ length: 150 }, (_, i) => ({ path: `/p${String(i).padStart(3, "0")}`, hits: 1_000 - i })).concat([{ path: "", hits: 5_000 }]));
    const first = await botPages(site, range(), {}, { limit: 100 }), second = await botPages(site, range(), {}, { limit: 100, offset: 100 });
    expect([first.pages.length, first.of, first.pages[0].path, second.pages.length, second.pages.at(-1)!.path, second.of]).toEqual([100, 151, "/p000", 51, "", 151]);
    expect((await botPages(site, range(), {}, { limit: 1, offset: 900 })).pages).toEqual([]); expect((await botPages(site, range(), {}, { limit: Number.NaN, offset: -5 })).pages).toHaveLength(100);
  });
  it("finds what bots asked for in vain", async () => {
    await store([{ path: "/llms.txt", status: 404, hits: 3 }, { path: "/llms.txt", status: 404, bot: "claudebot" }, { path: "/old", status: 410, hits: 2 }, { path: "/a", status: 200, hits: 50 }, { path: "/old", status: 200, hits: 9 }, { path: "/x", status: 500 }, { path: "/llms.txt", status: 404, hour: daysAgo(9) }]);
    const { pages, of } = await botPages(site, range(), {}, { missed: true });
    expect(of).toBe(2); expect(pages).toMatchObject([{ path: "/llms.txt", fetches: 4, missed: 4, before: 1, bots: [{ id: "gptbot", fetches: 3 }, { id: "claudebot", name: "ClaudeBot", fetches: 1 }], statuses: [{ status: 404, fetches: 4 }] }, { path: "/old", fetches: 2 }]);
  });
  it("shows who reads what is there for bots", async () => {
    await store([{ path: "/robots.txt", hits: 5 }, { path: "/robots.txt", bot: "claudebot", hits: 7 }, { path: "/x/robots.txt" }, { path: "/llms.txt", status: 404 }, { path: "/docs/llms-full.txt", hits: 2 }, { path: "/sitemap.xml" }, { path: "/sitemap-0.xml" }, { path: "/news/sitemap_index.xml.gz" }, { path: "/docs/a.md" }, { path: "/docs/a.mdx" }, { path: "/amd" }]);
    expect((await botFiles(site, range())).map(({ id, name, fetches, missed, bots }) => [id, name, fetches, missed, bots.map(bot => `${bot.name} ${bot.fetches}`)])).toEqual([["robots", "robots.txt", 12, 0, ["ClaudeBot 7", "GPTBot 5"]], ["llms", "llms.txt", 3, 1, ["GPTBot 3"]], ["sitemaps", "Sitemaps", 3, 0, ["GPTBot 3"]], ["markdown", "Markdown", 2, 0, ["GPTBot 2"]]]);
  });
});

describe("a chart of bots", () => {
  it("has a point for each hour, day, week or month in the time of the site", async () => {
    const hour = (text: string) => new Date(text);
    // In Stockholm the first is 00:00 on 1 October, and the second 23:00 on 30 September.
    await store([{ hour: hour("2026-09-30T22:00:00Z"), hits: 3 }, { hour: hour("2026-09-30T21:00:00Z"), hits: 100 }, { hour: hour("2026-10-31T22:00:00Z"), hits: 4 }, { hour: hour("2026-10-31T23:00:00Z"), hits: 200 }, { hour: hour("2026-10-25T00:00:00Z"), hits: 1 }, { hour: hour("2026-10-25T01:00:00Z"), hits: 1 }]);
    const october = await botSeries(site, range({ from: "2026-10-01", to: "2026-10-31", range: "custom" }), "all"), values = october.lines[0].values;
    expect([values.length, values[0], values.at(-1), values[24], october.at[0], october.exact]).toEqual([31, 3, 4, 2, "2026-10-01T00:00", true]);
    // The night in which the clock is set back has two hours at three.
    const night = await botSeries(site, range({ from: "2026-10-25", to: "2026-10-25", range: "custom", per: "hour" }), "all");
    expect(night.at).toHaveLength(25); expect(night.lines[0].values.slice(0, 5)).toEqual([0, 0, 1, 1, 0]);
    expect((await botSeries(site, range({ from: "2026-09-01", to: "2026-11-30", range: "custom", per: "month" }), "all")).lines[0].values).toEqual([100, 9, 200]);
    expect((await botSeries(site, range({ from: "2026-10-01", to: "2026-10-31", range: "custom", per: "week" }), "all")).lines[0].values).toEqual([3, 0, 0, 2, 4]);
  });
  it("has the lines that were ticked, or the five with the most", async () => {
    await store([...["gptbot", "claudebot", "googlebot", "slackbot", "ahrefsbot", "ccbot"].map((bot, i) => ({ bot, hits: 10 + i, path: `/${bot}` })), { bot: "chatgpt-user", hits: 1, path: "/gptbot" }]);
    const names = async (...rest: Parameters<typeof botSeries> extends [unknown, unknown, ...infer R] ? R : never) => (await botSeries(site, range(), ...rest)).lines.map(line => `${line.name} ${line.values.reduce((a, b) => a + b, 0)}`);
    expect(await names("bot")).toEqual(["CCBot 15", `${botById("ahrefsbot")!.name} 14`, `${botById("slackbot")!.name} 13`, "Googlebot 12", "ClaudeBot 11"]);
    expect(await names("company", {}, ["company:openai", "company:google", "company:perplexity"])).toEqual(["OpenAI 11", "Google 12", "Perplexity 0"]);
    expect(await names("class")).toEqual(["Answers 1", "Search 12", "Training 36", "Other 27"]);
    expect(await names("page")).toEqual(["/ccbot 15", "/ahrefsbot 14", "/slackbot 13", "/googlebot 12", "/claudebot 11"]);
    expect(await names("page", { only: ["company:openai"] }, ["/gptbot", "/nothing"])).toEqual(["/gptbot 11", "/nothing 0"]);
  });
});

describe("months that are summed up", () => {
  const month = (text: string, more: Partial<Row> = {}) => row({ span: "month", hour: new Date(text), hits: 310, ...more }), old = (from: string, to: string, per?: string) => range({ range: "custom", from, to, per });
  it("count whole, and by the share of their days where a period cuts them", async () => {
    // The first moments of July and August in Stockholm.
    await store([month("2026-06-30T22:00:00Z"), month("2026-07-31T22:00:00Z", { hits: 620, path: "/b", status: 404 })]);
    const whole = await botReport(site, old("2026-07-01", "2026-08-31")), cut = await botReport(site, old("2026-07-22", "2026-08-31"));
    expect([whole.totals.fetches, whole.totals.missed, whole.exact]).toEqual([930, 620, true]); expect([cut.totals.fetches, cut.exact]).toEqual([720, false]);
    expect(whole.before!.fetches).toBe(0); expect((await botReport(site, old("2026-09-01", "2026-10-31"))).before!.fetches).toBe(930);
    expect(await botPages(site, old("2026-07-22", "2026-08-31"), { page: "/a" })).toMatchObject({ pages: [{ path: "/a", fetches: 100 }], exact: false });
    expect((await botReport(site, old("2026-06-01", "2026-06-30"))).totals.fetches).toBe(0); expect((await botReport(site, old("2026-09-01", "2026-09-30"))).totals.fetches).toBe(0);
  });
  it("are spread over the points of a chart that are shorter", async () => {
    await store([month("2026-06-30T22:00:00Z")]);
    const daily = await botSeries(site, old("2026-07-01", "2026-07-31", "day"), "all"), monthly = await botSeries(site, old("2026-06-01", "2026-08-31", "month"), "all"), half = await botSeries(site, old("2026-07-17", "2026-09-30", "month"), "bot");
    expect(daily.lines[0].values).toEqual(Array(31).fill(10)); expect(daily.exact).toBe(false);
    expect(monthly.lines[0].values).toEqual([0, 310, 0]); expect(monthly.exact).toBe(true);
    expect(half.lines).toEqual([{ id: "gptbot", name: "GPTBot", values: [150, 0, 0] }]); expect(half.exact).toBe(false);
  });
  it("stay the same month when the site moves to another time zone", async () => {
    await store([month("2026-06-30T22:00:00Z")]);
    for (const timezone of ["America/Los_Angeles", "Pacific/Auckland", "UTC"]) { site = await makeSite(`t${timezone.length}`, { timezone }); await store([month("2026-06-30T22:00:00Z")], site.id); expect((await botReport(site, old("2026-07-01", "2026-07-31"))).totals.fetches, timezone).toBe(310); expect((await botReport(site, old("2026-06-01", "2026-06-30"))).totals.fetches, timezone).toBe(0); }
  });
});

describe("pages that a bot has never fetched", () => {
  it("are those that people opened or other bots fetched", async () => {
    let count = 0;
    const view = (path: string, ip: string) => recordBrowserHit(site, { s: "s1", n: "$pageview", u: `https://example.com${path}`, k: `view-${String(++count).padStart(6, "0")}` } as never, visitor(ip, UA), new Date(Date.now() - HOUR));
    for (const [path, times] of [["/pricing", 3], ["/a", 2], ["/new", 1], ["/old", 1]] as const) for (let i = 0; i < times; i++) await view(path, `1.2.3.${i + 1}`);
    await store([{ path: "/a" }, { path: "/old", hour: daysAgo(80) }, { path: "/new", status: 404 }, { path: "/llms.txt", bot: "claudebot", hits: 4 }, { path: "/gone", bot: "claudebot", status: 404 }]);
    expect(await neverFetched(site, range(), ["gptbot"])).toEqual({ pages: [{ path: "/pricing", views: 3, others: 0 }, { path: "/new", views: 1, others: 0 }, { path: "/llms.txt", views: 0, others: 4 }], of: 3, sure: true });
    // All of a company together, and one page at a time.
    await store([{ path: "/pricing", bot: "chatgpt-user" }, { path: "", bot: "gptbot" }]);
    expect(await neverFetched(site, range(), ["company:openai"], { limit: 1 })).toEqual({ pages: [{ path: "/new", views: 1, others: 0 }], of: 2, sure: false });
    // What was summed up counts as well.
    await store([{ path: "/new", span: "month", hour: new Date("2026-06-30T22:00:00Z") }]); expect((await neverFetched(site, range(), ["gptbot"])).pages.map(page => page.path)).toEqual(["/pricing", "/llms.txt"]);
  });
});

describe("how a connection does", () => {
  it("shows the first visit at once, also when it is only a test", async () => {
    await store([{ proof: "failed", path: "/robots.txt" }]);
    expect(await botState(site)).toEqual({ first: row().hour.toISOString(), last: row().hour.toISOString(), latest: [{ bot: "gptbot", name: "GPTBot", proof: "failed", path: "/robots.txt", status: 200, hour: row().hour.toISOString() }], checked: 1, failed: 1, proxy: false, quiet: null });
    await store([{ span: "month", hour: new Date("2026-06-30T22:00:00Z") }]); expect((await botState(site)).first).toBe("2026-06-30T22:00:00.000Z");
  });
  it("suspects a proxy when most of at least twenty cannot be confirmed in a day", async () => {
    await store([{ proof: "failed", hits: 19 }]); expect((await botState(site)).proxy).toBe(false);
    // Bots that have no list say nothing, and neither does yesterday.
    await store([{ proof: "failed", hits: 40, bot: "slackbot" }, { proof: "failed", hits: 40, hour: daysAgo(2) }]); expect(await botState(site)).toMatchObject({ checked: 19, proxy: false });
    await store([{ proof: "failed", hits: 1, bot: "claudebot" }]); expect(await botState(site)).toMatchObject({ checked: 20, failed: 20, proxy: true });
    await store([{ proof: "list", hits: 20, bot: "claudebot" }]); expect(await botState(site)).toMatchObject({ checked: 40, failed: 20, proxy: false });
  });
  it("notices when bots that came every day stay away", async () => {
    await store([3, 4, 5, 6].map(days => ({ hour: daysAgo(days) }))); expect((await botState(site)).quiet).toBeNull();
    await store([{ hour: daysAgo(7) }]); expect((await botState(site)).quiet).toBe(daysAgo(3).toISOString());
    await store([{ hour: daysAgo(0.5) }]); expect((await botState(site)).quiet).toBeNull();
  });
  it("shows how much each site took up in this month", async () => {
    const other = await makeSite("s2"), start = new Date(new Date().toISOString().slice(0, 7) + "-01T00:00:00Z");
    await store([{ hour: start, hits: 3 }, { hour: new Date(start.getTime() - HOUR), hits: 50 }]); await store([{ hour: start, hits: 4 }], "s2");
    expect((await botsBySite([site, other])).map(one => [one.id, one.fetches])).toEqual([["s1", 3], ["s2", 4]]);
  });
});
