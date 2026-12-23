import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { hostedOn, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { datafastWorld, dayAfter, sumsBy, visitsFor, world, type Asked, type DatafastWorld, type Said, type Sums, type Visit } from "./history-services.ts";
import { TABLES } from "./history-tables.ts";

const { datafast } = await import("../lib/history/datafast.ts"), { goOn, lookByKey, newKey, startReading } = await import("../lib/history/keys.ts"), { planOf, planText } = await import("../lib/history/plan.ts"), store = await import("../lib/history/store.ts");

const NOW = new Date("2026-11-11T09:00:00Z"), KEY = "dft" + "_abcdefgh12345678", WEBSITE = "665f0b3c4d2e1a0012345678", given = { key: KEY, website: WEBSITE };
let site: Site, end: (() => Promise<void>) | undefined;
beforeAll(async () => { process.env.APP_SECRET = "a secret for the tests of imports by key"; await reset(); await sql(TABLES); });
beforeEach(async () => { await reset(); site = await makeSite("s1", { hostnames: ["example.com"], timezone: "America/New_York" }); });
afterEach(async () => { vi.useRealTimers(); await end?.(); end = undefined; });
afterAll(stop);

const opened = async (over: DatafastWorld) => { const there = await world(datafastWorld(over).say); end = there.close; return there; };
const begin = async (days?: [string, string], now = NOW, with_ = given) => {
  const found = await lookByKey(site, "datafast", with_, { now }), look = "look" in found ? found.look : null!, plan = planOf(look, await store.whatIsThere(site, now), days ? { from: days[0], to: days[1] } : {});
  return { look, plan, ...await startReading(site, { source: "datafast", given: with_, days: plan.days, mark: look.mark, timezone: look.timezone }, now) };
};
const through = async (id: number, clock = () => NOW) => { for (let i = 0; i < 200; i++) { const said = await goOn(site, id, { forMs: 20_000, clock }); if (said !== "more") return said; } throw new Error("It never ends"); };
const state = async (id: number) => (await sql("select error, state, secret_enc, ready, rows from frondsight.imports where id = $1", [id]))[0];
const kindOf = async (kind: string, value = "coalesce(value, '?')"): Promise<Record<string, Sums>> => Object.fromEntries((await sql(`select ${value} as value, sum(visitors) as visitors, sum(visits) as visits, sum(pageviews) as pageviews, sum(bounces) as bounces, sum(seconds) as seconds from frondsight.imported where kind = $1 group by 1`, [kind])).map(({ value, ...sums }) => [value, sums]));
const only = (sums: Record<string, Sums>, ...names: (keyof Sums)[]) => Object.fromEntries(Object.entries(sums).map(([value, one]) => [value, names.map(name => one[name])]));
const HOST: Record<string, string> = { Google: "google.com", "Hacker News": "news.ycombinator.com", "news.example.org": "news.example.org" }, CODES: Record<string, string> = { "United States": "US", Sweden: "SE", "South Korea": "KR", Germany: "DE" };
const FROM = "concat_ws('|', coalesce(referrer_host, ''), coalesce(utm_source, ''), coalesce(utm_medium, ''), coalesce(utm_campaign, ''), coalesce(utm_term, ''))";
const cameFrom = ({ referrer, tags }: Visit) => [HOST[referrer] ?? "", tags.utm_source ?? tags.ref ?? "", tags.utm_medium ?? "", tags.utm_campaign ?? "", tags.utm_term ?? ""].join("|");
/** Their numbers of a day are rounded: the bounces to a tenth of a percent, and the length to a second. */
const rounded = (visits: Visit[]) => [...new Set(visits.map(({ day }) => day))].map(day => visits.filter(visit => visit.day === day)).reduce(([bounces, seconds], some) => {
  const n = some.length, rate = Math.round(some.filter(({ pages }) => pages.length === 1).length / n * 1_000) / 10, long = Math.round(some.reduce((sum, one) => sum + one.seconds, 0) / n);
  return [bounces + Math.round(n * rate / 100), seconds + n * long];
}, [0, 0]);
const three = ["visitors", "visits", "pageviews"] as const;
async function isRight(visits: Visit[]) {
  const all = sumsBy(visits, () => ["?"])["?"], [bounces, seconds] = rounded(visits);
  expect(await kindOf("all")).toEqual({ "?": { ...all, bounces, seconds } });
  expect(only(await kindOf("country"), ...three)).toEqual(only(sumsBy(visits, visit => [CODES[visit.country]]), ...three));
  expect(only(await kindOf("device"), ...three)).toEqual(only(sumsBy(visits, visit => [visit.device[0].toUpperCase() + visit.device.slice(1)]), ...three));
  expect(only(await kindOf("browser"), ...three)).toEqual(only(sumsBy(visits, visit => [visit.browser.replace("Mobile ", "")]), ...three));
  expect(only(await kindOf("os"), ...three)).toEqual(only(sumsBy(visits, visit => [visit.os.replace("Mac OS", "macOS")]), ...three));
  expect(only(await kindOf("entry"), ...three)).toEqual(only(sumsBy(visits, visit => [visit.pages[0][1]]), ...three));
  // Every visit stands in one row of the sources, whatever its link said.
  expect(only(await kindOf("source", FROM), "visits", "pageviews")).toEqual(only(sumsBy(visits, visit => [cameFrom(visit)]), "visits", "pageviews"));
  // How many people saw a page or a host is all that can be known.
  const seen = (sums: Record<string, Sums>) => Object.fromEntries(Object.entries(sums).map(([value, { visitors }]) => [value, [visitors, 0, 0]]));
  expect(only(await kindOf("page"), ...three)).toEqual(seen(sumsBy(visits, visit => visit.pages.map(([, path]) => path))));
  expect(only(await kindOf("host"), ...three)).toEqual(seen(sumsBy(visits, visit => visit.pages.map(([host]) => host))));
  const goals = visits.flatMap(({ goals }) => goals);
  expect(Object.fromEntries((await sql("select value, sum(events) as n from frondsight.imported where kind = 'event' group by 1")).map(({ value, n }) => [value, n]))).toEqual(Object.fromEntries([...new Set(goals)].map(goal => [goal, goals.filter(one => one === goal).length])));
}

describe("a key of DataFast", () => {
  it("is one for the account or for a website", () => {
    expect(JSON.parse(datafast.keyOf({ key: ` ${KEY}\n`, website: WEBSITE }))).toEqual({ key: KEY, website: WEBSITE });
    expect([datafast.isOpen(datafast.keyOf({ key: KEY })), datafast.isOpen(datafast.keyOf(given)), datafast.isOpen(datafast.keyOf({ key: "df" + "_abcdefgh12345678" }))]).toEqual([true, false, false]);
    for (const [key, website, said] of [["", "", "This is not a key of DataFast."], ["dft" + "_1", "", "This is not a key of DataFast."], [`${KEY} and more`, "", "This is not a key of DataFast."], [KEY, "../admin", "This is not the id of a website"]]) expect(() => datafast.keyOf({ key, website })).toThrow(said);
  });
});

describe("a website at DataFast", () => {
  const visits = visitsFor("2026-09-20", 45);
  it("comes in as the visits were, one value after the other", async () => {
    const there = await opened({ visits }), { look, id } = await begin(), all = sumsBy(visits, () => ["all"]).all;
    expect(look).toMatchObject({ first: visits[0].day, last: visits.at(-1)!.day, name: "example.com", mark: "datafast.example.com", timezone: "America/New_York", about: true, lists: ["all", "device", "browser", "os", "country", "source", "entry", "host", "page", "event"], sums: { visitors: all.visitors, visits: all.visits, pageviews: all.pageviews } });
    const month = visits.filter(({ day }) => day >= dayAfter(look.last, -29)), people = new Set(month.map(({ who }) => who)).size;
    expect(look.notes).toEqual([`DataFast says ${people} visitors for the last 30 days that it has. The sum of its days is ${sumsBy(month, () => ["all"]).all.visitors}, and that is how we count.`]);
    expect(look.minutes).toBeGreaterThan(0);
    // DataFast counts everybody once over all the days, and a page once for each of its hosts.
    const seen = (has: (visit: (typeof visits)[number]) => boolean) => new Set(visits.filter(has).map(({ who }) => who)).size, page = (name: string) => ["example.com", "app.example.com"].reduce((sum, on) => sum + seen(({ pages }) => pages.some(([host, path]) => host === on && path === name)), 0);
    const sorted = (list: [string, number][]) => list.sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1));
    expect(look.largest).toEqual({ source: sorted([["Direct", "Direct / None"], ["google.com", "Google"], ["news.ycombinator.com", "Hacker News"], ["news.example.org", "news.example.org"]].map(([ours, theirs]) => [ours, seen(({ referrer }) => referrer === theirs)])), page: sorted(["/", "/pricing", "/blog/saddles", "/start"].map(name => [name, page(name)])) });
    const first = there.asked.length;
    expect(await goOn(site, id, { forMs: 0, clock: () => NOW })).toBe("more");
    // The totals of all days are there after one question.
    expect(there.asked.length - first).toBe(1);
    expect(only(await kindOf("all"), ...three)).toEqual({ "?": three.map(name => all[name]) });
    expect(await through(id)).toBe("ready");
    await isRight(visits);
    expect(await store.listImports(site)).toMatchObject([{ status: "ready", name: "DataFast", about: "example.com", days: [["2026-09-20", "2026-11-03"]], notes: [], error: null, timezone: "America/New_York" }]);
    expect(await state(id)).toMatchObject({ secret_enc: null, error: null });
    // Only sums are asked for, never anything about a single person.
    expect([...new Set(there.asked.map(({ path }) => path))].filter(path => !path.startsWith("/api/v1/analytics/"))).toEqual([]);
    expect(there.asked.every(({ query, headers }) => query.get("websiteId") === WEBSITE && headers.authorization === `Bearer ${KEY}`)).toBe(true);
    expect(there.asked.filter(({ path }) => path.endsWith("/timeseries")).every(({ query }) => query.get("timezone") === "America/New_York")).toBe(true);
    // Whoever asks for Safari gets Mobile Safari with it.
    expect(there.asked.map(({ query }) => query.get("filter_browser")).filter(Boolean).sort()).toEqual(["Chrome", "Firefox", "Safari"]);
    expect([...new Set(there.asked.map(({ query }) => query.get("filter_referrer")).filter(Boolean))].sort()).toEqual(["Direct/None", "Google", "Hacker News", "news.example.org"]);
  });
  it("keeps to sixty questions a minute, loses nothing while it waits, and tells nobody of it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const there = await opened({ visits, limit: 60 }), clock = () => new Date(), { id } = await begin();
    let minutes = 0, waits = 0;
    for (let i = 0; ; i++) {
      const said = await goOn(site, id, { forMs: 20_000, clock });
      if (said === "ready") break;
      expect(i).toBeLessThan(200);
      if (said !== "waiting") { expect(said).toBe("more"); continue; }
      const { error, state: { wait, tries } } = await state(id);
      expect([error, tries ?? 0]).toEqual([null, 0]);
      waits++; minutes += (Date.parse(wait) - Date.now()) / 60_000;
      vi.setSystemTime(Date.parse(wait) + 1_000);
    }
    await isRight(visits);
    expect(waits).toBeGreaterThan(2);
    // Next to no question was in vain, and no minute had more than its sixty.
    expect(there.asked.length / 60).toBeGreaterThan(minutes * .55);
    expect(there.asked.length).toBeLessThan(420);
  });
  it("comes in with a key for one website, for one day, and for days with a hole", async () => {
    const key = "df" + "_abcdefgh12345678", there = await opened({ visits, key }), { id, days } = await begin(["2026-10-07", "2026-10-07"], NOW, { key, website: "" });
    expect(days).toEqual([["2026-10-07", "2026-10-07"]]);
    expect(await through(id)).toBe("ready");
    await isRight(visits.filter(({ day }) => day === "2026-10-07"));
    // One day alone would come as hours.
    expect(there.asked.filter(({ path, query }) => path.endsWith("/timeseries") && query.get("startAt") === query.get("endAt"))).toEqual([]);
    const { id: more, days: rest } = await begin(["2026-10-05", "2026-10-09"], NOW, { key, website: "" });
    expect(rest).toEqual([["2026-10-05", "2026-10-06"], ["2026-10-08", "2026-10-09"]]);
    expect(await through(more)).toBe("ready");
    await isRight(visits.filter(({ day }) => day >= "2026-10-05" && day <= "2026-10-09"));
  });
  it("gives the same when two go on at the same moment", async () => {
    await opened({ visits });
    const { id } = await begin();
    for (let i = 0; i < 100; i++) { const said = await Promise.all([1, 2].map(() => goOn(site, id, { forMs: 200, clock: () => NOW }))); if (said.includes("ready")) break; expect(i).toBeLessThan(99); }
    await isRight(visits);
  });
  it("leaves a list out when its visits come to more than there were", async () => {
    // Somebody who came once from Google and once from elsewhere is then in both with everything they did.
    await opened({ visits, byPerson: true });
    const { id } = await begin();
    expect(await through(id)).toBe("ready");
    const [{ notes }] = await store.listImports(site), all = sumsBy(visits, () => ["?"])["?"];
    for (const name of ["devices", "browsers", "systems", "countries", "sources", "first pages"]) expect(notes.join("\n")).toMatch(new RegExp(`The ${name} of DataFast came to [\\d,]+ visits, and there were only ${all.visits.toLocaleString("en")}. So that list is left out.`));
    expect(only(await kindOf("all"), ...three)).toEqual({ "?": three.map(name => all[name]) });
    expect((await sql("select distinct kind from frondsight.imported order by 1")).map(({ kind }) => kind)).toEqual(["all", "event", "host", "page"]);
  });
  it("puts what cannot be asked for under the others, and says how much it was", async () => {
    const some = visits.map((visit, i): Visit => ({ ...visit, tags: {}, device: i % 9 ? visit.device : "smart tv", referrer: i % 7 ? visit.referrer : i % 2 ? "Comma, Inc" : "is:odd", country: i % 5 ? visit.country : "Atlantis", pages: visit.pages.map(([host, path], j) => [host, i % 11 || j ? path : "/u/jo@example.com"]) }));
    await opened({ visits: some });
    const { id } = await begin();
    expect(await through(id)).toBe("ready");
    expect((await store.listImports(site))[0].notes).toEqual(["DataFast could not be asked about 1 of its devices, so it stands under \"(others)\".", "DataFast could not be asked about 2 of its sources, so they stand under \"(others)\"."]);
    const n = (test: (visit: Visit) => boolean) => some.filter(test).length;
    expect(only(await kindOf("device"), "visits")).toEqual({ Desktop: [n(({ device }) => device === "desktop")], Mobile: [n(({ device }) => device === "mobile")], Tablet: [n(({ device }) => device === "tablet")], "?": [n(({ device }) => device === "smart tv")] });
    expect(await sql("select sum(visits) as n from frondsight.imported where kind = 'source' and rest and channel is null")).toEqual([{ n: n(({ referrer }) => /Comma|odd/.test(referrer)) }]);
    // A country that nobody knows is one that is not known.
    expect(only(await kindOf("country"), "visits")["?"]).toEqual([n(({ country }) => country === "Atlantis")]);
    expect(JSON.stringify(await sql("select * from frondsight.imported"))).not.toContain("jo@");
  });
  it("takes the largest of ten thousand pages, and says so", async () => {
    // The first letters come more often than the last ones.
    const letters = "abcdefghijklmnopqrstuvwxy", [one] = visitsFor("2026-10-01", 1), many = Array.from({ length: 11_000 }, (_, i): Visit => { const n = i < 10_000 ? i : i - 10_000; return { ...one, tags: {}, goals: [], day: dayAfter("2026-10-01", i % 20), who: `p${i}`, pages: [["example.com", `/${letters[Math.floor(n / 625)]}/${letters[Math.floor(n / 25) % 25]}${letters[n % 25]}`]] }; });
    const there = await opened({ visits: many }), { id, look } = await begin();
    expect(look.days.every(([, , visits, , rows]) => visits === 550 && rows < 600)).toBe(true);
    expect(await through(id)).toBe("ready");
    expect((await store.listImports(site))[0].notes).toEqual(["Of 10,000 first pages the 200 largest ones came in, and the others stand together.", "Of 10,000 pages the 300 largest ones came in, and the others stand together."]);
    expect(there.asked.filter(({ query }) => query.has("filter_page")).length).toBe(300);
    // Two visits for each of the largest ones, and all of the others in one row for each day.
    expect((await sql("select kind, rest, count(distinct value) as n, sum(visitors) as visitors, sum(visits) as visits from frondsight.imported where kind in ('entry', 'page') group by 1, 2 order by 1, 2")).map(row => Object.values(row))).toEqual([["entry", false, 200, 400, 400], ["entry", true, 0, 10_600, 10_600], ["page", false, 300, 600, 0]]);
  });
  it("lets somebody choose among the websites of an account", async () => {
    await opened({ visits, admin: { "/websites": { data: [{ _id: WEBSITE, domain: "example.com", name: "Example" }, { _id: "../x", domain: "odd" }, { _id: "665f0b3c4d2e1a0012345679", name: "Another" }, null] } } });
    expect(await lookByKey(site, "datafast", { key: KEY }, { now: NOW })).toEqual({ choices: [{ id: WEBSITE, name: "example.com" }, { id: "665f0b3c4d2e1a0012345679", name: "Another" }], text: null });
    await end!(); await opened({ visits });
    expect(await lookByKey(site, "datafast", { key: KEY }, { now: NOW })).toEqual({ choices: [], text: "This key may not read that at DataFast. It needs the permission websites:read for this website, and a plan with their API." });
  });
  it("says when it is about another website, and when there is nothing", async () => {
    await opened({ visits, domain: "other.example.net" });
    const { look } = await begin();
    expect(look.notes![0]).toBe("This is other.example.net over there, and that is no host of this site. Check that it is the right one.");
    await end!(); await opened({ visits: [] });
    await expect(lookByKey(site, "datafast", given, { now: NOW })).rejects.toThrow("There is nothing at DataFast yet for this website.");
  });
});

describe("when DataFast does not answer as it should", () => {
  const visits = visitsFor("2026-10-10", 20), failed = (status: number, message: string): Said => ({ status, body: { status: "error", error: { code: status, message } } });
  const broken = async (say: (asked: Asked) => Said | undefined, more: Partial<DatafastWorld> = {}) => { const now = { bad: false }, there = await opened({ visits, ...more, first: asked => (now.bad ? say(asked) : undefined) }), { id } = await begin(); now.bad = true; return { id, now, there }; };
  it("waits or stops, and says why", async () => {
    for (const [said, outcome, text, minutes] of [
      [failed(401, "Invalid token"), "stopped", "DataFast does not accept this key any more. Make a new one in DataFast, and paste it here.", null], [failed(403, "No"), "stopped", "This key may not read that at DataFast. It needs the permission analytics:read for this website, and a plan with their API.", null],
      [failed(404, "Website not found"), "stopped", "DataFast does not know this website.", null], [failed(500, "x"), "waiting", "DataFast does not answer right now.", 3], [{ status: 504, body: "<html>Gateway</html>" }, "waiting", "DataFast does not answer right now.", 3],
      [{ body: "<!doctype html><title>We are back soon</title>" }, "waiting", "DataFast answered with something that cannot be read.", 10], [{ body: [1, 2] }, "waiting", "DataFast answered with something that cannot be read.", 10], [{ cut: true }, "waiting", "DataFast does not answer right now.", 3],
      [{ body: { status: "error", error: { message: "Your dashboard is locked, jo@example.com" } } }, "stopped", "DataFast did not understand the question. Your dashboard is locked, …", null], [failed(400, "Invalid field"), "stopped", "DataFast did not understand the question for its days.", null],
    ] as [Said, string, string, number | null][]) {
      await reset(); site = await makeSite("s1", { hostnames: ["example.com"] });
      const { id, now } = await broken(() => said);
      expect(await goOn(site, id, { clock: () => NOW }), text).toBe(outcome);
      const there = await state(id);
      expect(there.error).toContain(text);
      expect(there.state.wait ? (Date.parse(there.state.wait) - NOW.getTime()) / 60_000 : null, text).toBe(minutes);
      // Whatever it was, it goes on from there.
      now.bad = false;
      if (outcome === "stopped") await store.tryAgain(site, id);
      expect(await through(id, () => new Date(NOW.getTime() + 60 * 60_000))).toBe("ready");
      await isRight(visits);
      await end!();
    }
  });
  it("gives up after some days, and somebody can try again", async () => {
    let clock = NOW;
    const { id, now } = await broken(() => failed(500, "x"));
    for (let i = 0; i < 20; i++) { expect(await goOn(site, id, { clock: () => clock })).toBe("waiting"); clock = new Date((await state(id)).state.wait); }
    expect((clock.getTime() - NOW.getTime()) / 86_400_000).toBeGreaterThan(3); expect((clock.getTime() - NOW.getTime()) / 86_400_000).toBeLessThan(6);
    expect(await goOn(site, id, { clock: () => clock })).toBe("stopped");
    now.bad = false;
    await store.tryAgain(site, id);
    expect(await through(id, () => clock)).toBe("ready");
    await isRight(visits);
  });
  it("waits for the time that a refusal names, also when nothing else was said", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const until = Math.floor(NOW.getTime() / 1_000) + 240, { id } = await broken(() => ({ status: 429, body: { error: "Too many requests", message: "Rate limit exceeded...", limit: 60, remaining: 0, reset: until } }));
    expect(await goOn(site, id, { clock: () => new Date() })).toBe("waiting");
    expect(await state(id)).toMatchObject({ error: null, state: { wait: new Date(until * 1_000).toISOString() } });
    // A time that makes no sense is no reason to wait for a year.
    await end!(); await reset(); site = await makeSite("s1", { hostnames: ["example.com"] });
    const { id: other } = await broken(() => ({ status: 429, body: "Slow down" }));
    expect(await goOn(site, other, { clock: () => new Date() })).toBe("waiting");
    expect((Date.parse((await state(other)).state.wait) - NOW.getTime()) / 1_000).toBe(60);
  });
  it("is not blamed when our own time is up", async () => {
    const { id, there } = await broken(({ path }) => (path.endsWith("/overview") ? { after: 3_000, body: {} } : undefined)), before = there.asked.length;
    expect(await goOn(site, id, { clock: () => NOW, signal: AbortSignal.timeout(700) })).toBe("more");
    expect(there.asked.length).toBeGreaterThan(before);
    expect(await state(id)).toMatchObject({ error: null, state: { step: expect.any(Number) } });
    expect((await state(id)).state.wait).toBeUndefined();
  });
  it("ends when the same page comes for ever, and counts it once", async () => {
    // Whatever is asked for, it begins at the beginning, and it says that there is much more.
    const honest = datafastWorld({ visits }), there = await world(asked => { const query = new URLSearchParams(asked.query); if (query.has("offset")) query.set("offset", "0"); const said = honest.say({ ...asked, query }) as any; if (asked.path.endsWith("/timeseries")) said.body.pagination.total = 10_000_000; return said; });
    end = there.close;
    const { id } = await begin();
    expect(await through(id)).toBe("ready");
    await isRight(visits);
  });
  it("does without the length of a list, and with half of its fields", async () => {
    const honest = datafastWorld({ visits }), there = await world(asked => { const said = honest.say(asked) as any; delete said.body.pagination; if (asked.path.endsWith("/countries")) { said.body.data.push({}, null, { country: 5 }); } if (asked.path.endsWith("/browsers")) said.body = { status: "success" }; return said; });
    end = there.close;
    const { id } = await begin();
    expect(await through(id)).toBe("ready");
    expect(only(await kindOf("all"), ...three)).toEqual({ "?": three.map(name => sumsBy(visits, () => ["?"])["?"][name]) });
    expect(only(await kindOf("country"), ...three)).toEqual(only(sumsBy(visits, visit => [CODES[visit.country]]), ...three));
    // Nobody said anything about browsers, and that is another thing than a browser that is not known.
    expect(await kindOf("browser")).toEqual({});
  });
  it("takes another key for the same website only", async () => {
    const other = "dft" + "_zyxwvuts87654321";
    let accepted = KEY;
    const honest = datafastWorld({ visits }), there = await world(asked => (asked.headers.authorization === `Bearer ${accepted}` ? honest.say({ ...asked, headers: { ...asked.headers, authorization: `Bearer ${KEY}` } }) : failed(401, "Invalid token")));
    end = there.close;
    const { id } = await begin();
    await goOn(site, id, { forMs: 0, clock: () => NOW });
    accepted = other;
    expect(await through(id)).toBe("stopped");
    await expect(newKey(site, id, { key: "dft" + "_wrong-wrong-wrong" }, { now: NOW })).rejects.toThrow("DataFast does not accept this key any more.");
    // The website is known from the first key.
    await newKey(site, id, { key: other }, { now: NOW });
    expect(await through(id)).toBe("ready");
    await isRight(visits);
  });
  it("stops with a sentence of its own when the server has another secret by now", async () => {
    const { id, now } = await broken(() => undefined);
    now.bad = false;
    // What was sealed with another secret looks like this.
    await sql("update frondsight.imports set secret_enc = 'AAAA' || substr(secret_enc, 5) where id = $1", [id]);
    expect(await goOn(site, id, { clock: () => NOW })).toBe("stopped");
    expect((await state(id)).error).toContain("APP_SECRET of this server has changed");
    // Then nobody knows which website it was, so it has to be said again.
    await expect(newKey(site, id, { key: KEY }, { now: NOW })).rejects.toThrow("Give the id of the one that this import is about as well.");
    await newKey(site, id, given, { now: NOW });
    expect(await through(id)).toBe("ready");
    await isRight(visits);
  });
});

describe("the room of a workspace", () => {
  const visits = visitsFor("2026-09-20", 45), rows = async (id: number) => (await sql("select count(*) as n from frondsight.imported where import_id = $1", [id]))[0].n;
  let back: () => void, workspace: string;
  /** Another site of the same workspace has taken all of it but so many rows. */
  const leave = async (left: number) => { const { id } = await store.beginImport(await makeSite("s2", { workspace_id: workspace }), { source: "csv", days: [["2025-01-01", "2025-01-31"]], mark: "x" }, NOW); await sql("update frondsight.imports set rows = $2 where id = $1", [id, 200_000 - left]); return id; };
  beforeEach(async () => { back = hostedOn(); workspace = await workspaceIn("trial"); await sql("delete from frondsight.sites"); site = await makeSite("s1", { hostnames: ["example.com"], timezone: "America/New_York", workspace_id: workspace }); });
  afterEach(() => back());
  it("ends on the way, and then the oldest days go", async () => {
    const there = await opened({ visits });
    await leave(700);
    const { look, plan, id } = await begin();
    // How much it is nobody knows before it is read, so nothing is left out yet.
    expect(plan).toMatchObject({ tight: true, full: 0, days: [["2026-09-20", "2026-11-03"]] });
    expect(planText("datafast", look, await store.whatIsThere(site, NOW), plan)).toContain("There may be more in it than there is room for. Then the oldest days stay out, and this page says from which day on.");
    expect(await through(id)).toBe("ready");
    const [{ days, notes, rows: n }] = await store.listImports(site), [[first, last]] = days;
    expect(last).toBe("2026-11-03"); expect(first > "2026-09-25" && first < "2026-10-25").toBe(true);
    expect(notes).toEqual([`There was room from ${Number(first.slice(8))} ${first.slice(5, 7) === "10" ? "October" : "September"} 2026 on.`]);
    expect(n).toBe(await rows(id)); expect(n).toBeLessThanOrEqual(700);
    await isRight(visits.filter(({ day }) => day >= first));
    // The lists that came later were asked for with fewer days.
    expect(there.asked.at(-1)!.query.get("startAt")! > look.first).toBe(true);
    expect((await store.whatIsThere(site, NOW)).room!.left).toBe(700 - n);
  });
  it("can be full from the beginning, or before one day has found its place", async () => {
    await opened({ visits });
    const other = await leave(0);
    await expect(begin()).rejects.toThrow("There is no room left for an import. Take another one back first.");
    await sql("update frondsight.imports set rows = rows - 1 where id = $1", [other]);
    const { id } = await begin();
    expect(await through(id)).toBe("stopped");
    expect(await store.listImports(site)).toMatchObject([{ rows: 0, error: "Your workspace has room for 200,000 rows of history during the trial. Choose fewer days, or take back an import that you no longer need." }]);
    // Once somebody has made room, it goes on.
    expect(await store.takeBack((await sql("select * from frondsight.sites where id = 's2'"))[0] as unknown as Site, other)).toBe(true);
    await store.tryAgain(site, id);
    expect(await through(id)).toBe("ready");
    await isRight(visits);
  });
});
