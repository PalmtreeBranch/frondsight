import { createHash, createPrivateKey } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { googleWorld, RFC_KEY, sumsBy, visitsFor, world, type Asked, type GoogleWorld, type Said, type Sums, type Visit } from "./history-services.ts";
import { TABLES } from "./history-tables.ts";

const { assertionOf, google } = await import("../lib/history/google.ts"), { goOn, lookByKey, newKey, startReading } = await import("../lib/history/keys.ts"), { planOf, planText } = await import("../lib/history/plan.ts"), store = await import("../lib/history/store.ts");

const NOW = new Date("2026-11-11T09:00:00Z"), EMAIL = "frondsight@example-project.iam.gserviceaccount.com", KID = "370ab79b4513eb9bad7c9bd16a95cb76b5b2a56a", PROPERTY = "123456789";
const pem = createPrivateKey({ key: RFC_KEY, format: "jwk" }).export({ type: "pkcs8", format: "pem" }) as string;
const file = (more: object = {}) => JSON.stringify({ type: "service_account", project_id: "example-project", private_key_id: KID, private_key: pem, client_email: EMAIL, client_id: "1", token_uri: "https://evil.example.com/token", universe_domain: "googleapis.com", ...more });
const given = { key: file(), website: PROPERTY };

let site: Site, end: (() => Promise<void>) | undefined;
beforeAll(async () => { process.env.APP_SECRET = "a secret for the tests of imports by key"; await reset(); await sql(TABLES); });
beforeEach(async () => { await reset(); site = await makeSite("s1", { hostnames: ["example.com"] }); });
afterEach(async () => { await end?.(); end = undefined; });
afterAll(stop);

const opened = async (over: GoogleWorld) => { const there = await world(googleWorld(over).say); end = there.close; return there; };
/** Everything that a page does before the background reads. */
const begin = async (days?: [string, string], now = NOW) => {
  const found = await lookByKey(site, "google", given, { now }), look = "look" in found ? found.look : null!, plan = planOf(look, await store.whatIsThere(site, now), days ? { from: days[0], to: days[1] } : {});
  return { look, plan, ...await startReading(site, { source: "google", given, days: plan.days, mark: look.mark, timezone: look.timezone }, now) };
};
/** Goes on until something else than time is missing. */
const through = async (id: number, clock = () => NOW) => { for (let i = 0; i < 60; i++) { const said = await goOn(site, id, { forMs: 20_000, clock }); if (said !== "more") return said; } throw new Error("It never ends"); };
const state = async (id: number) => (await sql("select error, state, secret_enc, ready, rows from frondsight.imports where id = $1", [id]))[0];
const COUNTS = "sum(visitors) as visitors, sum(visits) as visits, sum(pageviews) as pageviews, sum(bounces) as bounces, sum(seconds) as seconds";
const kindOf = async (kind: string, value = "coalesce(value, '?')"): Promise<Record<string, Sums>> => Object.fromEntries((await sql(`select ${value} as value, ${COUNTS} from frondsight.imported where kind = $1 group by 1`, [kind])).map(({ value, ...sums }) => [value, sums]));
const only = (sums: Record<string, Sums>, names: (keyof Sums)[]) => Object.fromEntries(Object.entries(sums).map(([value, one]) => [value, Object.fromEntries(names.map(name => [name, one[name]]))]));
const CODES: Record<string, string> = { "United States": "US", Sweden: "SE", "South Korea": "KR", Germany: "DE" }, HOST: Record<string, string> = { Google: "google.com", "Hacker News": "news.ycombinator.com", "news.example.org": "news.example.org" };
const cameFrom = ({ referrer, tags }: Visit) => (tags.utm_source ? ["", tags.utm_source, tags.utm_medium ?? "", tags.utm_campaign ?? "", tags.utm_term ?? ""] : [HOST[referrer] ?? "", "", "", "", ""]).join("|");
const FROM = "concat_ws('|', coalesce(referrer_host, ''), coalesce(utm_source, ''), coalesce(utm_medium, ''), coalesce(utm_campaign, ''), coalesce(utm_term, ''))";
/** All that stands in the lists of an import is what the visits say. */
async function isRight(visits: Visit[]) {
  expect(await kindOf("all")).toEqual(sumsBy(visits, () => ["?"]));
  expect(await kindOf("country")).toEqual(sumsBy(visits, visit => [CODES[visit.country]]));
  expect(await kindOf("device")).toEqual(sumsBy(visits, visit => [visit.device[0].toUpperCase() + visit.device.slice(1)]));
  expect(await kindOf("browser")).toEqual(sumsBy(visits, visit => [visit.browser.replace("Mobile ", "")]));
  expect(await kindOf("os")).toEqual(sumsBy(visits, visit => [visit.os.replace("Mac OS", "macOS")]));
  expect(await kindOf("source", FROM)).toEqual(sumsBy(visits, visit => [cameFrom(visit)]));
  expect(await kindOf("entry")).toEqual(sumsBy(visits, visit => [visit.pages[0][1]]));
  expect(only(await kindOf("page"), ["visitors", "visits"])).toEqual(only(sumsBy(visits, visit => visit.pages.map(([, path]) => path)), ["visitors", "visits"]));
  expect(only(await kindOf("host"), ["visitors", "visits"])).toEqual(only(sumsBy(visits, visit => visit.pages.map(([host]) => host)), ["visitors", "visits"]));
  // Every page view stands in one row of the pages and in one of the hosts.
  const views = visits.reduce((sum, { pages }) => sum + pages.length, 0);
  expect(await sql("select kind, sum(pageviews) as n from frondsight.imported where kind in ('page', 'host') group by 1 order by 1")).toEqual([{ kind: "host", n: views }, { kind: "page", n: views }]);
  const goals = visits.flatMap(({ goals }) => goals);
  expect(Object.fromEntries((await sql("select value, sum(events) as n from frondsight.imported where kind = 'event' group by 1")).map(({ value, n }) => [value, n]))).toEqual(Object.fromEntries([...new Set(goals)].map(goal => [goal, goals.filter(one => one === goal).length])));
}

describe("the key of a service account", () => {
  it("signs what the sheet has worked out", () => {
    const assertion = assertionOf({ email: EMAIL, key: pem, kid: KID }, 1_797_984_000);
    expect(createHash("sha256").update(assertion).digest("hex")).toBe("2e43a76a32dc4190dbfe4294434abe4a1f1e229697bc5af933d6d7575742c916");
  });
  it("is taken apart, and only what is needed of it is kept", () => {
    expect(JSON.parse(google.keyOf(given))).toEqual({ email: EMAIL, key: pem, kid: KID, property: PROPERTY });
    expect(JSON.parse(google.keyOf({ key: file({ private_key_id: 5 }), website: " properties/42 " }))).toMatchObject({ kid: "5", property: "42" });
    expect(google.isOpen(google.keyOf({ key: file() }))).toBe(true);
    expect(google.isOpen(google.keyOf(given))).toBe(false);
    for (const [key, website, said] of [
      ["", "", "This is not a key of a service account."], ["AIzaSyD-a-key-of-another-kind", "", "This is not a key of a service account."], ["null", "", "This is not a key of a service account."], ["[1]", "", "This is not the key of a service account."],
      [JSON.stringify({ installed: { client_id: "1" } }), "", "This is not the key of a service account."], [file({ client_email: "someone@example.com" }), "", "There is no address of a service account"], [file({ private_key: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----" }), "", "The private key in this file cannot be used."],
      [file(), "G-ABC123", "A number that begins with G- is another one."], [file(), "1 or 2", "The property is a number"], [`${file()}${" ".repeat(70_000)}`, "", "This is too long for a key."],
    ]) expect(() => google.keyOf({ key, website }), key.slice(0, 40)).toThrow(said);
  });
});

describe("a property of Google Analytics", () => {
  const visits = visitsFor("2026-08-20", 80);
  it("comes in as the visits were, month by month", async () => {
    const there = await opened({ visits }), { look, plan, id, days } = await begin();
    expect(look).toMatchObject({ first: visits[0].day, last: visits.at(-1)!.day, name: PROPERTY, mark: `google.${PROPERTY}`, timezone: "Europe/Stockholm", notes: [], about: true, lists: ["all", "country", "device", "browser", "os", "source", "entry", "page", "host", "event"] });
    const { visitors, visits: n, pageviews } = sumsBy(visits, () => ["all"]).all;
    expect(look.sums).toMatchObject({ visitors, visits: n, pageviews });
    expect(days).toEqual([["2026-08-20", "2026-11-07"]]);
    expect(planText("google", look, await store.whatIsThere(site, NOW), plan).join(" ")).toContain("20 August");
    // Nothing is stored before the background begins, and the key is sealed.
    expect(await sql("select count(*) as n from frondsight.imported")).toEqual([{ n: 0 }]);
    expect((await state(id)).secret_enc).not.toContain("PRIVATE");
    expect(await store.listImports(site)).toMatchObject([{ id, name: "Google Analytics", about: PROPERTY, status: "arriving", byKey: true, done: null, error: null }]);
    expect(await goOn(site, id, { forMs: 0, clock: () => NOW })).toBe("more");
    const [{ done }] = await store.listImports(site);
    expect(done).toBeGreaterThan(0); expect(done).toBeLessThan(.5);
    expect(await through(id)).toBe("ready");
    await isRight(visits);
    expect(await store.listImports(site)).toMatchObject([{ status: "ready", days: [["2026-08-20", "2026-11-07"]], error: null, notes: [], done: null, timezone: "Europe/Stockholm" }]);
    // The key is gone, and so is where the reader was.
    expect(await state(id)).toMatchObject({ error: null, secret_enc: null, ready: true });
    expect(JSON.stringify((await state(id)).state)).not.toMatch(/cursor|token/);
    // Nobody else was asked, and the address in the file never.
    expect([...new Set(there.asked.map(({ host }) => host))].sort()).toEqual(["analyticsdata.googleapis.com", "oauth2.googleapis.com"]);
    const batches = there.asked.filter(({ path }) => path.endsWith(":batchRunReports"));
    expect(batches.length).toBe(3 + 4 * 2);
    expect(batches.every(({ headers }) => /gzip/.test(String(headers["user-agent"])))).toBe(true);
    expect(batches[3].body.requests[0].dateRanges).toEqual([{ startDate: "2026-11-01", endDate: "2026-11-07" }]);
    expect(await goOn(site, id, { clock: () => NOW })).toBe("ready");
  });
  it("comes in for the chosen days only, and names the time zone when it is another one", async () => {
    await opened({ visits, timeZone: "America/New_York" });
    const { look, id, days } = await begin(["2026-09-28", "2026-10-03"]);
    expect(look.notes).toEqual(["Google Analytics counts its days in America/New_York, and this site in Europe/Stockholm. So a day can hold some hours of the one before or after it."]);
    expect(days).toEqual([["2026-09-28", "2026-10-03"]]);
    expect(await through(id)).toBe("ready");
    await isRight(visits.filter(({ day }) => day >= "2026-09-28" && day <= "2026-10-03"));
  });
  it("is asked for page after page when a month has very many rows", async () => {
    const day = (i: number) => `2026-10-${String(1 + (i % 31)).padStart(2, "0")}`, [one] = visitsFor("2026-10-01", 1), many = Array.from({ length: 21_500 }, (_, i): Visit => ({ ...one, day: day(i), who: `p${i}`, pages: [["example.com", `/of/${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + ((i * 7) % 25))}${"xyz"[i % 3]}/${"abcdefghijk"[Math.floor(i / 2_000)]}`]] }));
    const there = await opened({ visits: many }), { id } = await begin();
    expect(await through(id)).toBe("ready");
    const offsets = there.asked.flatMap(({ body }) => (body.requests ?? []) as any[]).filter(({ limit, dimensions }) => limit > 1 && dimensions.some(({ name }: any) => name === "pagePath")).map(({ offset }) => offset);
    expect(offsets).toEqual([0, 10_000, 20_000]);
    expect(await sql("select kind, sum(visits) as visits, sum(pageviews) as views from frondsight.imported where kind in ('all', 'page', 'entry') group by 1 order by 1")).toEqual(["all", "entry", "page"].map(kind => ({ kind, visits: 21_500, views: 21_500 })));
  });
  it("lets somebody choose among the properties", async () => {
    const there = await opened({ visits });
    expect(await lookByKey(site, "google", { key: file() }, { now: NOW })).toEqual({ choices: [{ id: "5", name: "Old (Other)" }, { id: PROPERTY, name: "Acme shop (Acme)" }], text: null });
    expect(there.asked.filter(({ host }) => host === "analyticsadmin.googleapis.com").map(({ query }) => query.get("pageToken"))).toEqual([null, "more"]);
    await end!();
    // Whoever has not switched that part on types the number.
    await opened({ visits, first: ({ host }) => (host === "analyticsadmin.googleapis.com" ? { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED", message: "Google Analytics Admin API has not been used in project 12 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/analyticsadmin.googleapis.com/overview?project=12 then retry.", details: [{ reason: "SERVICE_DISABLED" }] } } } : undefined) });
    expect(await lookByKey(site, "google", { key: file() }, { now: NOW })).toEqual({ choices: [], text: "The Google Analytics Admin API is switched off in the Google Cloud project of this key. Switch it on at https://console.developers.google.com/apis/api/analyticsadmin.googleapis.com/overview?project=12, wait a few minutes and try again." });
  });
  it("says what Google leaves out, and takes what cannot be read for nothing", async () => {
    const cell = (value: unknown) => ({ value }), row = (names: unknown[], counts: unknown[]) => ({ dimensionValues: names.map(cell), metricValues: counts.map(cell) });
    const odd: Record<string, object[]> = {
      "": [row(["20261101"], ["10", "12", "20", "5", "61.5"]), row(["20261102"], ["3", "4"]), row(["(other)"], ["9", "9", "9", "9", "9"]), row(["20261131"], ["9", "9", "9", "9", "9"]), {}, row([null], [])],
      browser: [row(["20261101", "Chrome"], ["7", "8", "15", "3", "60"]), row(["20261101", "(other)"], ["1", "2", "2", "2", "0"]), row(["20261101", "(not set)"], ["2", "2", "3", "0", "90"])],
      sessionSource: [
        row(["20261101", "google", "organic", "(organic)", "(not set)", "(not provided)"], ["4", "4", "4", "1", "10"]), row(["20261101", "chatgpt.com", "ai-assistant", "(ai-assistant)", "(not set)", "(not set)"], ["1", "1", "1", "1", "10"]), row(["20261101", "search.example.net", "organic", "(organic)", "", ""], ["1", "1", "1", "1", "10"]),
        row(["20261101", "(other)", "(other)", "(other)", "(other)", "(other)"], ["1", "1", "1", "0", "10"]), row(["20261101", "partner", "referral", "summer", "(not set)", "(not set)"], ["1", "1", "1", "0", "10"]), row(["20261101", "jo@example.com", "email", "for jo@example.com", "(not set)", "(not set)"], ["1", "1", "1", "0", "10"]),
      ],
      eventName: [row(["20261101", "click"], ["3", "4"]), row(["20261101", "file_download"], ["1", "1"]), row(["20261101", "purchase"], ["2", "x"])],
    };
    await opened({ visits: [], first: ({ path, body }) => (path.endsWith(":batchRunReports") ? { body: { reports: body.requests.map(({ dimensions, limit }: any) => { const rows = odd[dimensions[1]?.name ?? ""]; return { rowCount: rows?.length, ...(rows ? { rows: rows.slice(0, limit) } : {}), metadata: { timeZone: "Europe/Stockholm", subjectToThresholding: true, dataLossFromOtherRow: true, samplingMetadatas: [{ samplesReadCount: "1" }] } }; }) } } : undefined) });
    const { look, id } = await begin();
    expect(look.sums).toMatchObject({ visitors: 13, visits: 16, pageviews: 20 });
    expect(await through(id)).toBe("ready");
    expect((await sql("select day, visitors, visits, pageviews, bounces, seconds from frondsight.imported where kind = 'all' order by day")).map(one => Object.values(one))).toEqual([["2026-11-01", 10, 12, 20, 5, 738], ["2026-11-02", 3, 4, 0, 0, 0]]);
    // "(not set)" is not known, and "(other)" is the rest of a list that was too long. There are as many visits in it as on the day, so nothing is added.
    expect((await sql("select value, visitors, visits, pageviews, bounces, seconds, rest from frondsight.imported where kind = 'browser' and day = '2026-11-01' order by visits desc, rest")).map(one => Object.values(one))).toEqual([["Chrome", 7, 8, 15, 3, 480, false], [null, 2, 2, 3, 0, 180, false], [null, 1, 2, 2, 2, 0, true]]);
    expect((await sql("select referrer_host, utm_source, utm_medium, utm_campaign, channel, visits, rest from frondsight.imported where kind = 'source' and day = '2026-11-01' order by visits desc, referrer_host nulls last, utm_source nulls last")).map(one => Object.values(one))).toEqual([
      ["google.com", null, null, null, "Organic search", 4, false], [null, null, null, null, null, 4, true], ["chatgpt.com", null, null, null, "AI assistants", 1, false], ["search.example.net", null, "organic", null, "Organic search", 1, false], [null, "partner", "referral", "summer", "Partner", 1, false], [null, null, "email", null, "Email", 1, false],
    ]);
    expect((await sql("select value, visitors, events from frondsight.imported where kind = 'event' order by value")).map(one => Object.values(one))).toEqual([["file_downloaded", 1, 1], ["outbound_link_clicked", 3, 4], ["purchase", 2, 0]]);
    expect(JSON.stringify(await sql("select * from frondsight.imported"))).not.toContain("jo@");
    expect((await store.listImports(site))[0].notes).toEqual(["Google left out rows with few people in them, so on some days its lists have fewer visits than the day.", "Google has put what came rarely into one row, so it stands under \"(others)\" here.", "Google worked out some of these numbers from a part of the visits."]);
  });
  it("can be empty", async () => {
    await opened({ visits: [] });
    await expect(lookByKey(site, "google", given, { now: NOW })).rejects.toThrow("There is nothing in this property yet.");
  });
});

describe("when Google does not answer as it should", () => {
  const visits = visitsFor("2026-09-15", 50), failed = (status: number, message: string, more: object = {}): Said => ({ status, body: { error: { code: status, message, ...more } } });
  /** Begins well, and then the service says something else until `well` is set. */
  const broken = async (say: (asked: Asked) => Said | undefined) => { const now = { bad: false, times: 0 }; const there = await opened({ visits, first: asked => { if (!now.bad) return undefined; const said = say(asked); if (said) now.times++; return said; } }); const { id } = await begin(); now.bad = true; return { id, now, there }; };
  const data = ({ host }: Asked) => host === "analyticsdata.googleapis.com";
  it("waits longer each time, and goes on where it was", async () => {
    let clock = NOW;
    const { id, now } = await broken(asked => (data(asked) ? { status: 503, body: "<html>Sorry</html>" } : undefined)), wait = async () => (Date.parse((await state(id)).state.wait) - clock.getTime()) / 60_000;
    for (const minutes of [10, 20, 40]) {
      expect(await goOn(site, id, { clock: () => clock })).toBe("waiting");
      expect(await wait()).toBe(minutes);
      // It asks nobody before the time has come.
      const before = now.times;
      expect(await goOn(site, id, { clock: () => new Date(clock.getTime() + (minutes - 1) * 60_000) })).toBe("waiting");
      expect(now.times).toBe(before);
      clock = new Date(clock.getTime() + minutes * 60_000);
    }
    expect(await store.listImports(site)).toMatchObject([{ status: "arriving", error: "Google does not answer right now." }]);
    now.bad = false;
    expect(await through(id, () => clock)).toBe("ready");
    expect(await state(id)).toMatchObject({ error: null });
    await isRight(visits);
  });
  it("tells an hour's rest from a fault, a page for people from an answer, and a broken line from both", async () => {
    for (const [said, text, minutes] of [
      [failed(429, "Exhausted property tokens per hour.", { status: "RESOURCE_EXHAUSTED" }), "Google wants no more questions about this property for now. Its hourly share is used up.", 65],
      [{ body: "<!doctype html><title>We are repairing something</title>" }, "Google answered with something that cannot be read.", 10], [{ body: { reports: [] } }, "Google answered with something that cannot be read.", 10], [{ cut: true }, "Google does not answer right now.", 3],
    ] as const) {
      await reset(); site = await makeSite("s1", { hostnames: ["example.com"] });
      const { id } = await broken(asked => (data(asked) ? said as Said : undefined));
      expect(await goOn(site, id, { clock: () => NOW })).toBe("waiting");
      const there = await state(id);
      expect([there.error, (Date.parse(there.state.wait) - NOW.getTime()) / 60_000]).toEqual([text, minutes]);
      await end!();
    }
  });
  it("stops for somebody when the key has ended or lacks a right, and says what to do", async () => {
    for (const [say, text] of [
      [(asked: Asked) => (data(asked) ? failed(403, "User does not have sufficient permissions for this property.", { status: "PERMISSION_DENIED" }) : undefined), "This service account may not read the property."], [(asked: Asked) => (data(asked) ? failed(404, "Not found") : undefined), "This service account may not read the property."],
      [(asked: Asked) => (data(asked) ? failed(403, "x", { errors: [{ reason: "accessNotConfigured" }] }) : undefined), "The Google Analytics Data API is switched off in the Google Cloud project of this key. Switch it on there, wait"],
      [(asked: Asked) => (data(asked) ? failed(400, "Field wrong is not a valid dimension for jo@example.com.") : undefined), "Google did not understand the question. Field wrong is not a valid dimension for …"],
      [(asked: Asked) => (data(asked) ? failed(401, "Invalid Credentials") : undefined), "Google does not accept this key any more."],
      [(asked: Asked) => (data(asked) ? undefined : { status: 400, body: { error: "invalid_grant", error_description: "Invalid grant: account not found" } }), "Google does not know this service account."],
      [(asked: Asked) => (data(asked) ? undefined : { status: 400, body: { error: "invalid_grant", error_description: "Invalid JWT: Token must be a short-lived token (60 minutes) and in a reasonable timeframe. Check your iat and exp values in the JWT claim." } }), "The clock of this server is wrong"],
      [(asked: Asked) => (data(asked) ? undefined : { status: 400, body: { error: "invalid_grant", error_description: "Invalid JWT Signature." } }), "Google does not accept this key any more. Make a new one in Google Cloud, and paste it here."],
    ] as const) {
      await reset(); site = await makeSite("s1", { hostnames: ["example.com"] });
      const { id } = await broken(say);
      expect(await goOn(site, id, { clock: () => NOW }), text).toBe("stopped");
      expect((await state(id)).error, text).toContain(text);
      expect((await state(id)).state.wait).toBeUndefined();
      expect(await goOn(site, id, { clock: () => new Date("2027-01-01T00:00:00Z") })).toBe("stopped");
      await end!();
    }
  });
  it("gets a new token when the old one has ended, and asks for one only once an hour", async () => {
    let times = 0;
    const { id, there, now } = await broken(asked => (data(asked) && ++times === 2 ? failed(401, "Request had invalid authentication credentials.") : undefined)), tokens = () => there.asked.filter(({ host }) => host === "oauth2.googleapis.com").length, before = tokens();
    expect(await through(id)).toBe("ready");
    expect([now.times, tokens() - before]).toEqual([1, 2]);
    await isRight(visits);
  });
  it("lets what has been read count when it cannot go on", async () => {
    let times = 0;
    const { id } = await broken(asked => (data(asked) && ++times > 3 ? failed(403, "User does not have sufficient permissions for this property.") : undefined));
    expect(await through(id)).toBe("stopped");
    // November is whole. October has only half of its lists.
    expect(await store.listImports(site)).toMatchObject([{ enough: true, error: expect.stringContaining("may not read") }]);
    expect((await sql("select distinct day from frondsight.imported where day < '2026-11-01'")).length).toBeGreaterThan(0);
    await store.countAsIs(site, id);
    expect(await through(id)).toBe("ready");
    await isRight(visits.filter(({ day }) => day >= "2026-11-01"));
    expect((await store.listImports(site))[0].days).toEqual([["2026-11-01", "2026-11-03"]]);
  });
  it("takes a new key for the same property, and for no other", async () => {
    let refused = true;
    const { id } = await broken(asked => (data(asked) && refused ? failed(403, "No") : undefined));
    expect(await goOn(site, id, { clock: () => NOW })).toBe("stopped");
    await expect(newKey(site, id, { key: file(), website: "42" }, { now: NOW })).rejects.toThrow("This key is for another website");
    await expect(newKey(site, id, { key: "{}" }, { now: NOW })).rejects.toThrow("This is not the key of a service account.");
    refused = false;
    // Which property it is about is known already.
    await newKey(site, id, { key: file() }, { now: NOW });
    expect(await through(id)).toBe("ready");
    await isRight(visits);
    await expect(newKey(site, id, given, { now: NOW })).rejects.toThrow("This import needs no key any more.");
  });
});
