import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signedIn, type Browser } from "./signed-in.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
import { GET } from "../app/api/app/[site]/export/route.ts";
import { tx } from "../lib/core/db.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { saveSubscription } from "../lib/ingest/subscriptions.ts";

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
  return { funnel: funnel.id, rule: rule.id };
}

it("gives every table of the dashboard as a file", async () => {
  const { funnel, rule } = await shop();
  for (const query of ["sources", "leads", "leads&by=kind", "lead_list", "revenue", "recurring", "changes", `alert&id=${rule}`, `stopped&id=${funnel}&step=1`, "events", "event&name=order&by=prop:size", "event_accounts&name=order", "accounts"]) {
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

it("says no to a stranger, and says what is missing", async () => {
  await shop();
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
  it("makes one table at a time, and the next when that one is fetched", async () => {
    const first = await ask(jo, "s1"), second = ask(jo, "s1"), other = ask(sam, "s2"); expect([await waits(second), await waits(other)]).toEqual([true, true]);
    // Whoever has waited longest without a table comes first.
    await first.text(); expect((await other).status).toBe(200); expect(await waits(second)).toBe(true); await (await other).body!.cancel(); expect(rowsOf(await (await second).text())).toHaveLength(4_001);
  });
  it("goes on when somebody closes the page, before, while or after their table is made", async () => {
    const [before, during, after] = [new AbortController(), new AbortController(), new AbortController()], said = vi.spyOn(console, "error").mockImplementation(() => {});
    const held = await ask(jo, "s1", after.signal), waiting = ask(jo, "s1", before.signal); expect(await waits(waiting)).toBe(true); before.abort(); after.abort(); expect((await waiting).status).toBe(500); await held.body!.cancel().catch(() => {});
    const making = ask(jo, "s1", during.signal); setTimeout(() => during.abort(), 5); await making; expect((await (await ask(sam, "s2")).text()).length).toBeGreaterThan(130_000); expect(said).not.toHaveBeenCalled(); said.mockRestore();
  });
  it("keeps no place for who only asks whether there is a file", async () => {
    // Next answers HEAD with this too, and lets go of the body.
    await (await ask(jo, "s1")).body!.cancel(); expect((await (await ask(jo, "s1")).text()).length).toBeGreaterThan(130_000);
  });
  it("waits a minute for somebody who does not fetch it, and no longer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); const first = await ask(jo, "s1"), second = ask(sam, "s2"); expect(await waits(second)).toBe(true);
    await vi.advanceTimersByTimeAsync(55_000); expect(await waits(second)).toBe(true); await vi.advanceTimersByTimeAsync(5_000); vi.useRealTimers(); expect(rowsOf(await (await second).text())).toHaveLength(4_001);
    // Whoever is slow still gets all of it.
    expect(rowsOf(await first.text())).toHaveLength(4_001);
  });
  it("turns away the seventh of one workspace, and nobody else", async () => {
    const first = await ask(jo, "s1"), line = Array.from({ length: 5 }, () => ask(jo, "s1")); expect(await waits(line[4])).toBe(true); const more = await ask(jo, "s1"); expect([more.status, more.headers.get("retry-after"), (await more.json()).error]).toEqual([503, "10", "There is a lot going on right now. Try again in a few seconds."]);
    const other = ask(sam, "s2"); expect(await waits(other)).toBe(true); await first.text(); await (await other).text();
    // They come out of the line in the order in which the database knew them, so they are read as they come.
    expect((await Promise.all(line.map(async answer => rowsOf(await (await answer).text()).length)))).toEqual(Array(5).fill(4_001));
  });
});

it("makes as many tables at once as are asked for on an install of one's own", async () => {
  await shop(); const answers = await Promise.all(Array.from({ length: 8 }, () => me.ask(GET, "/api/app/s1/export?report=accounts", { site: "s1" }))); expect(answers.map(answer => answer.status)).toEqual(Array(8).fill(200));
});
