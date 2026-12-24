import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { GET } from "../app/api/app/[site]/export/route.ts";
import { tx } from "../lib/core/db.ts";
import type { Site } from "../lib/core/sites.ts";
import { toCsv } from "../lib/csv.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription } from "../lib/ingest/subscriptions.ts";
import { isoDate } from "../lib/query/range.ts";

vi.mock("../lib/csv.ts", async original => { const real = await original<typeof import("../lib/csv.ts")>(); return { ...real, toCsv: vi.fn(real.toCsv) }; });

let me: Browser;
beforeEach(async () => { await reset(); me = await signedIn(await makeMember("vic@example.com", "viewer")); });
afterAll(stop);
const DAY = 86_400_000, ago = (days: number) => new Date(Date.now() - days * DAY);
const get = async (query: string, site = "s1", who = me) => { const response = await who.ask(GET, `/api/app/${site}/export?${query}`, { site }); return { status: response.status, name: response.headers.get("content-disposition"), text: await response.text() }; };
const rowsOf = (text: string) => text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);

async function shop() {
  const site = await makeSite();
  await recordBrowserHit(site, { n: "$pageview", u: "https://x.se/", us: "newsletter", um: "email", aid: "a", uid: "u" }, from(), ago(20));
  await recordServerEvents(site, [{ event: "order", accountId: "a", revenue: 50, timestamp: ago(12).toISOString(), props: { size: "L" } }]);
  const sub = { id: "one", source: "server" as const, accountId: "a", plan: "Starter", status: "active" as const, currency: "SEK", monthly: 100, startedAt: ago(10), byDates: true };
  await tx(db => saveSubscription(db, "s1", sub, ago(10)));
  await tx(db => saveSubscription(db, "s1", { ...sub, plan: "=Pro", monthly: 300 }, ago(3)));
  const [funnel] = await sql("insert into frondsight.funnels (site_id, name, steps) values ('s1', 'F', '[{\"event\":\"order\"},{\"event\":\"live\"}]') returning id"), [rule] = await sql("insert into frondsight.alert_rules (site_id, name, kind, config) values ('s1', 'Quiet', 'quiet', '{\"event\":{\"event\":\"order\"},\"days\":3}') returning id");
  await recordBrowserHit(site, { n: "lead", u: "https://x.se/demo", aid: "a", uid: "u", us: "newsletter", um: "email", p: { kind: "Demo request", rooms: "=5" } }, from(), ago(14));
  await recordLeads(site, [{ id: "call-7", kind: "Phone call", status: "new", timestamp: ago(2).getTime() }]);
  return { site, funnel: funnel.id, rule: rule.id };
}
/** The same account says when it began. */
const signup = (site: Site) => recordServerEvents(site, [{ event: "signup_completed", accountId: "a", timestamp: ago(19).toISOString() }]);

it("gives every table of the dashboard as a file", async () => {
  const { site, funnel, rule } = await shop(); await signup(site);
  for (const query of ["sources", "leads", "leads&by=kind", "lead_list", "revenue", "recurring", "changes", `alert&id=${rule}`, `stopped&id=${funnel}&step=1`, "events", "event&name=order&by=prop:size", "event_accounts&name=order", "accounts", "newcomers&new=signed_up", "newcomers&new=paid", "sources&by=whole_link", "breakdown&by=service", "retention"]) {
    const { status, name, text } = await get(`report=${query}&range=30d`);
    expect(status, query).toBe(200);
    expect(name, query).toMatch(new RegExp(`^attachment; filename="${query.split("&")[0]}-(\\d{4}-\\d\\d-\\d\\d-to-)?\\d{4}-\\d\\d-\\d\\d\\.csv"$`));
    expect(rowsOf(text).length, query).toBeGreaterThan(1);
  }
});

it("writes recurring revenue the way the page shows it, and nothing a spreadsheet would run", async () => {
  await shop();
  const [head, ...rows] = rowsOf((await get("report=recurring&range=30d&split=channel")).text);
  expect(head).toBe("Channel,A month at the end SEK,A month at the start SEK,Paying at the end,Paying at the start,New,New SEK,Came back,Came back SEK,Upgraded,Upgraded SEK,Downgraded,Downgraded SEK,Lost,Lost SEK,Lost per month");
  expect(rows).toEqual([expect.stringMatching(/^Email,300,0,1,0,1,100,0,0,1,200,0,0,0,0,/)]);
  const [columns, latest, first] = rowsOf((await get("report=changes&range=30d")).text);
  expect(columns).toBe("When,Id,Customer in Stripe,What,Plan before,Plan after,A month before SEK,A month after SEK");
  expect(latest).toMatch(/,a,,Upgraded,Starter,'=Pro,100,300$/);
  expect(first).toMatch(/,a,,New,,Starter,0,100$/);
});

it("writes the groups of the page about retention as it is set, and leaves out what nobody can know yet", async () => {
  const { site } = await shop(); await signup(site);
  const [head, first, ...others] = rowsOf((await get("report=retention&range=2020-01-01")).text), day = new Date(ago(19).getTime() - (ago(19).getUTCDay() + 6) % 7 * 86_400_000);
  expect(head).toBe(`Started,Accounts,${Array.from({ length: 12 }, (_, week) => `Week ${week}`).join(",")},Not over yet`); expect(others).toEqual([]);
  const cells = first.split(","), age = cells.findIndex((cell, i) => i > 1 && cell === "") - 3; expect(cells).toHaveLength(15); expect(Math.abs(Date.parse(cells[0]) - day.getTime())).toBeLessThan(2 * 86_400_000);
  expect([cells[1], cells[2]]).toEqual(["1", "1"]); expect(age).toBeGreaterThanOrEqual(2); expect(age).toBeLessThanOrEqual(3); expect(cells.slice(3 + age, 14).every(cell => cell === "")).toBe(true); expect(cells[14]).toBe(`Week ${age}`);
  expect(rowsOf((await get("report=retention&entity=user&period=month&start=order")).text)[0]).toMatch(/^Started,Users,Month 0,/); expect(rowsOf((await get("report=retention&channel=Direct")).text)).toHaveLength(1);
  // These are of now, whatever the page is set to.
  expect((await get("report=retention&range=custom&from=2020-01-01&to=2020-02-01")).name).toBe(`attachment; filename="retention-${isoDate(new Date(), site.timezone)}.csv"`);
});

it("writes leads with what became of them, each on a line of its own too", async () => {
  await shop();
  const [head, ...rows] = rowsOf((await get("report=leads&range=30d&by=kind")).text);
  expect(head).toBe("Kind,Leads,Signed up,Customers,New recurring revenue a month SEK,Revenue SEK,Ad spend SEK"); expect(rows).toEqual(["Demo request,1,1,1,300,50,", "Phone call,1,0,0,0,0,"]);
  expect(rowsOf((await get("report=leads&range=30d&by=prop:rooms")).text)[0]).toMatch(/^rooms,Leads,/);
  const [columns, latest, first] = rowsOf((await get("report=lead_list&range=30d")).text);
  expect(columns).toBe("When,Kind,Id,Status,Page,Channel,Campaign source,Medium,Campaign,Ad or link,Search term,Referring site,First page,Country,Device,Sent from,Account,Customer,Days to customer,rooms");
  expect(latest).toMatch(/^[^,]+,Phone call,call-7,new,,,,,,,,,,,,[^,]+,,no,,$/); expect(first).toMatch(/^[^,]+,Demo request,,,\/demo,Email,newsletter,email,,,,,\/demo,[^,]*,Desktop,[^,]+,a,yes,2,'=5$/);
  expect(rowsOf((await get("report=lead_list&range=30d&kind=phonecall")).text)).toHaveLength(2); expect(rowsOf((await get("report=sources&range=30d")).text)[0]).toMatch(/^Channel,Visitors,Leads,/);
});

it("writes who stands behind a number, and a whole link with a column for each of its parts", async () => {
  const { site } = await shop();
  const [head, ...rows] = rowsOf((await get("report=newcomers&new=paid&range=30d&by=channel&row=Email")).text);
  expect(head).toBe('Id,"User, when there is no account",Paid first,Counts for,Last seen,Revenue SEK,Channel'); expect(rows).toEqual([expect.stringMatching(/^a,,[^,]+,1,[^,]+,50,Email$/)]);
  expect(rowsOf((await get("report=newcomers&new=paid&range=30d&by=channel&row=Direct")).text)).toHaveLength(1);
  // Nobody said when it signed up. From then on it is in the other list as well.
  expect(rowsOf((await get("report=newcomers&new=signed_up&range=30d&channel=Email")).text)).toHaveLength(1); await signup(site); expect(rowsOf((await get("report=newcomers&new=signed_up&range=30d&channel=Email")).text)).toHaveLength(2);
  expect(await get("report=newcomers&range=30d")).toMatchObject({ status: 404, text: expect.stringContaining("Say whether it is about those who signed up, or about those who paid.") });
  const [columns, first] = rowsOf((await get("report=sources&range=30d&by=whole_link")).text);
  expect(columns).toBe("First page,Campaign source,Campaign medium,Campaign,Ad or link,Search term,Visitors,Leads,New accounts,New paying,New recurring revenue a month SEK,Payments,Revenue SEK,Ad spend SEK"); expect(first).toMatch(/^\/,newsletter,email,,,,1,/);
  // What nobody can say stands under the first of the six.
  for (const report of ["leads", "revenue", "recurring&split=whole_link"]) {
    const [head, ...rows] = rowsOf((await get(`report=${report}&range=30d&by=whole_link`)).text).map(row => row.replace(/"[^"]*"/g, "said").split(","));
    expect(head.slice(0, 6), report).toEqual(["First page", "Campaign source", "Campaign medium", "Campaign", "Ad or link", "Search term"]); expect(rows.length, report).toBeGreaterThan(0); for (const row of rows) expect(row.length, report).toBe(head.length);
  }
});

it("leaves a cell empty where somebody has no such property, also when every object of the language has one of that name", async () => {
  const { site } = await shop(); await signup(site);
  await sql("insert into frondsight.accounts (site_id, id, props, last_seen_at) values ('s1', 'odd', $1, now())", [JSON.stringify({ constructor: "x" }).replace("{", '{"__proto__":"y","toString":"z",')]);
  await recordLeads(site, [{ id: "odd", kind: "Demo", props: { constructor: "x" }, timestamp: ago(1).getTime() }]); await sql("update frondsight.subscriptions set props = '{}'");
  for (const query of ["accounts", "newcomers&new=signed_up", "changes", "event_accounts&name=order", "lead_list", "recurring&split=sub:constructor", "recurring&split=sub:__proto__"]) { const { status, text } = await get(`report=${query}&range=30d`); expect(status, query).toBe(200); expect(text, query).not.toMatch(/native code|object Object|\{\}/); }
  const [head, ...rows] = rowsOf((await get("report=accounts")).text), last = (line: string) => line.split(",").slice(-3), names = last(head), of = (id: string) => { const cells = last(rows.find(line => line.startsWith(`${id},`))!); return Object.fromEntries(names.map((name, i) => [`${name} is`, cells[i]])); };
  expect(of("odd")).toEqual({ "constructor is": "x", "toString is": "z", "__proto__ is": "y" }); expect(of("a")).toEqual({ "constructor is": "", "toString is": "", "__proto__ is": "" });
  expect(rowsOf((await get("report=recurring&range=30d&split=sub:constructor")).text)[1]).toMatch(/^No constructor,/);
});

it("says no to a stranger, and says what is missing", async () => {
  await shop();
  expect((await get("report=newcomers&new=paid", "other")).status).toBe(404); expect((await get("report=newcomers&new=paid", "s1", await signedIn())).status).toBe(401);
  expect(await get("report=nothing")).toMatchObject({ status: 404, text: expect.stringContaining("There is no such table.") });
  expect((await get("report=alert&id=9e107d9d-372b-4b6a-8f3a-000000000000")).status).toBe(404);
  expect((await get("report=sources", "other")).status).toBe(404);
  expect(await get("report=accounts", "s1", await signedIn())).toMatchObject({ status: 401, text: expect.not.stringContaining("Created") });
});

describe("on a service", () => {
  let off = () => {}, jo: Browser, sam: Browser;
  /** Asks without reading the file, which keeps its place in line. */
  const ask = (who: Browser, site: string, signal?: AbortSignal) => who.ask(GET, `/api/app/${site}/export?report=accounts`, { site }, { signal });
  const moment = () => new Promise<void>(resolve => setImmediate(resolve)), pool = () => (globalThis as unknown as { __frondsightPool: { idleCount: number; totalCount: number; waitingCount: number } }).__frondsightPool;
  /** Whether somebody stands in line: they have no answer, although nobody asks the database anything. */
  const waits = async (answer: Promise<Response>) => { for (let quiet = 0; quiet < 10; await moment()) quiet = pool().waitingCount || pool().idleCount < pool().totalCount ? 0 : quiet + 1; return (await Promise.race([answer, moment()])) === undefined; };
  beforeEach(async () => {
    off = hostedOn(); const [one, two] = [await makeMember("jo@example.com"), await makeMember("sam@example.com")]; [jo, sam] = [await signedIn(one), await signedIn(two)];
    await makeSite("s1", { workspace_id: one.workspace }); await makeSite("s2", { workspace_id: two.workspace }); await sql("insert into frondsight.accounts (site_id, id, props) select s, 'a' || n, jsonb_build_object('name', 'Räksmörgås ' || n) from unnest(array['s1', 's2']) s, generate_series(1, 4000) n");
  });
  afterEach(() => { vi.useRealTimers(); off(); });

  it("gives the same file as an install of one's own", async () => {
    const theirs = await (await ask(jo, "s1")).text(); expect(theirs.length).toBeGreaterThan(130_000); expect(rowsOf(theirs)).toHaveLength(4_001);
    off(); const home = await makeMember("vic@example.com", "viewer", (await sql("select workspace_id from frondsight.sites where id = 's1'"))[0].workspace_id); expect(await (await ask(await signedIn(home), "s1")).text()).toBe(theirs);
  });
  it("makes one table at a time", async () => {
    const both = await tx(async db => {
      // Nobody gets at the accounts, so whoever makes a table hangs there, with a question about the rows and one about their number.
      await db.query("lock table frondsight.accounts in access exclusive mode"); const asked = [ask(jo, "s1"), ask(sam, "s2")];
      const hanging = async () => (await sql("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%frondsight.accounts%'"))[0].n;
      while ((await hanging()) < 2) await moment(); await new Promise(resolve => setTimeout(resolve, 300)); expect(await hanging()).toBe(2); return asked;
    });
    for (const answer of both) expect(rowsOf(await (await answer).text())).toHaveLength(4_001);
  });
  it("keeps a table until it is fetched, and at first only the next one of the same workspace waits for that", async () => {
    const first = await ask(jo, "s1"), second = ask(jo, "s1"); expect(await waits(second)).toBe(true);
    expect(rowsOf(await (await ask(sam, "s2")).text())).toHaveLength(4_001); expect(await waits(second)).toBe(true); await first.text(); expect(rowsOf(await (await second).text())).toHaveLength(4_001);
  });
  it("has room for the tables of eight workspaces, and the ninth waits until one is fetched", async () => {
    const answers: Promise<Response>[] = [];
    for (let i = 0; i < 9; i++) { const one = await makeMember(`p${i}@example.com`); await makeSite(`p${i}`, { workspace_id: one.workspace }); answers.push(ask(await signedIn(one), `p${i}`)); if (i < 8) await answers[i]; }
    expect(await waits(answers[8])).toBe(true); await (await answers[3]).text(); expect((await answers[8]).status).toBe(200); for (const answer of answers) await (await answer).body!.cancel().catch(() => {});
  });
  it("goes on when somebody closes the page, before, while or after their table is made", async () => {
    const [before, during, after] = [new AbortController(), new AbortController(), new AbortController()], said = vi.spyOn(console, "error").mockImplementation(() => {});
    const held = await ask(jo, "s1", after.signal), waiting = ask(jo, "s1", before.signal); expect(await waits(waiting)).toBe(true); before.abort(); expect((await waiting).status).toBe(499); after.abort(); await held.body!.cancel().catch(() => {});
    const making = ask(jo, "s1", during.signal); setTimeout(() => during.abort(), 5); await making; expect((await (await ask(sam, "s2")).text()).length).toBeGreaterThan(130_000); expect(said).not.toHaveBeenCalled(); said.mockRestore();
  });
  it("keeps no place for who only asks whether there is a file", async () => {
    // Next answers HEAD with this too, and lets go of the body.
    await (await ask(jo, "s1")).body!.cancel(); expect((await (await ask(jo, "s1")).text()).length).toBeGreaterThan(130_000);
  });
  it("goes on after a minute with the next one, while the first is still fetched", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const slow = (await ask(jo, "s1")).body!.getReader(), second = ask(jo, "s1"); await slow.read();
    await vi.advanceTimersByTimeAsync(59_000); expect(await waits(second)).toBe(true); await vi.advanceTimersByTimeAsync(1_000); expect(rowsOf(await (await second).text())).toHaveLength(4_001);
    // The slow one is none the worse for it.
    await vi.advanceTimersByTimeAsync(500_000); expect((await slow.read()).done).toBe(false); await expect((async () => { while (!(await slow.read()).done); })()).resolves.toBeUndefined();
  });
  it("keeps it for ten minutes, and then the download fails instead of ending half way", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const slow = (await ask(jo, "s1")).body!.getReader(); await slow.read();
    await vi.advanceTimersByTimeAsync(595_000); expect((await slow.read()).done).toBe(false); await vi.advanceTimersByTimeAsync(5_000);
    await expect((async () => { while (!(await slow.read()).done); })()).rejects.toThrow("Nobody fetched this table in time.");
  });
  it("keeps two of one workspace, and tells whoever has waited for three minutes to come back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const one = await ask(jo, "s1"), second = ask(jo, "s1"); expect(await waits(second)).toBe(true); await vi.advanceTimersByTimeAsync(60_000); const two = await second, third = ask(jo, "s1"), fourth = ask(jo, "s1"); expect(await waits(third)).toBe(true);
    // The minute of the second is over as well. There is still no room for a third.
    await vi.advanceTimersByTimeAsync(175_000); expect(await waits(third)).toBe(true); expect(await waits(fourth)).toBe(true); expect(rowsOf(await (await ask(sam, "s2")).text())).toHaveLength(4_001);
    await vi.advanceTimersByTimeAsync(5_000); expect([(await third).status, (await fourth).status]).toEqual([503, 503]);
    const fifth = ask(jo, "s1"); expect(await waits(fifth)).toBe(true); await one.text(); expect(rowsOf(await (await fifth).text())).toHaveLength(4_001); await two.text();
  });
  it("forgets a table as soon as it is fetched", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const left = async () => { await (await ask(jo, "s1")).text(); return vi.getTimerCount(); };
    const once = await left(); for (let i = 0; i < 9; i++) await left(); expect(await left()).toBeLessThan(once + 8);
  });
  it("says so when a table is too large to be kept, and goes on with the next", async () => {
    vi.mocked(toCsv).mockReturnValueOnce("ä".repeat(33 * 2 ** 20)); const answer = await ask(jo, "s1"); expect([answer.status, await answer.json()]).toEqual([413, { error: "This table is too large for one file. Choose a shorter period or a filter." }]);
    expect(rowsOf(await (await ask(jo, "s1")).text())).toHaveLength(4_001); off(); off = () => {}; vi.mocked(toCsv).mockReturnValueOnce("ä".repeat(33 * 2 ** 20));
    const home = await makeMember("vic@example.com", "viewer", (await sql("select workspace_id from frondsight.sites where id = 's1'"))[0].workspace_id); expect((await (await ask(await signedIn(home), "s1")).arrayBuffer()).byteLength).toBe(66 * 2 ** 20);
  });
  it("turns away the seventh of one workspace, and nobody else", async () => {
    const first = await ask(jo, "s1"), line = Array.from({ length: 5 }, () => ask(jo, "s1")); expect(await waits(line[4])).toBe(true); const more = await ask(jo, "s1"); expect([more.status, more.headers.get("retry-after"), (await more.json()).error]).toEqual([503, "10", "There is a lot going on right now. Try again in a few seconds."]);
    expect((await ask(sam, "s2")).status).toBe(200); await first.text();
    // They come out of the line in the order in which the database knew them, so they are read as they come.
    expect((await Promise.all(line.map(async answer => rowsOf(await (await answer).text()).length)))).toEqual(Array(5).fill(4_001));
  });
});

it("makes as many tables at once as are asked for on an install of one's own", async () => {
  await shop(); const answers = await Promise.all(Array.from({ length: 8 }, () => me.ask(GET, "/api/app/s1/export?report=accounts", { site: "s1" }))); expect(answers.map(answer => answer.status)).toEqual(Array(8).fill(200));
});
