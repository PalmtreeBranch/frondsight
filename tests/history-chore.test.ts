import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import type { Import } from "../lib/history/store.ts";
import { hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { datafastWorld, visitsFor, world, type Asked, type Said } from "./history-services.ts";
import { TABLES } from "./history-tables.ts";

const { importChore, newsOf } = await import("../lib/history/chore.ts"), { goOn, lookByKey, startReading } = await import("../lib/history/keys.ts"), { rowText } = await import("../lib/history/csv.ts"), { COLUMNS } = await import("../lib/history/rows.ts"), store = await import("../lib/history/store.ts");

const visits = visitsFor("2026-09-20", 12), given = { key: "dft" + "_abcdefgh12345678", website: "665f0b3c4d2e1a0012345678" };
let site: Site, end: (() => Promise<void>) | undefined, asked: Asked[], told: [site: string, key: string, news: { subject: string; lines: string[]; go: string }][];
beforeAll(async () => { process.env.APP_SECRET = "a secret for the tests of imports by key"; await reset(); await sql(TABLES); });
beforeEach(async () => { await reset(); told = []; site = await makeSite("s1", { name: "Acme shop", hostnames: ["example.com"] }); });
afterEach(async () => { vi.restoreAllMocks(); await end?.(); end = undefined; });
afterAll(stop);

const chore = importChore(async (site, key, news) => { told.push([site.id, key, news]); }), TODAY = new Date().toISOString().slice(0, 10);
const due = async () => (await sql(`${chore.sites} order by 1`)).map(({ site_id }) => site_id);
const run = (on: Site = site, which = chore, signal = new AbortController().signal) => which.run(on, { state: {}, now: new Date(), signal });
const opened = async (first?: (asked: Asked) => Said | undefined) => { const there = await world(datafastWorld({ visits, first }).say); end = there.close; asked = there.asked; };
const begin = async (on: Site = site) => { const found = await lookByKey(on, "datafast", given), look = "look" in found ? found.look : null!; return (await startReading(on, { source: "datafast", given, days: look.stretches, mark: look.mark })).id; };
const HEAD = rowText([...COLUMNS, "channel", "rest"]);

describe("the background work for imports", () => {
  it("reads to the end, and says once that it is done", async () => {
    await opened();
    const id = await begin();
    expect(await due()).toEqual(["s1"]);
    for (let i = 0; (await due()).length; i++) { expect(i).toBeLessThan(20); await run(); }
    expect(await store.listImports(site)).toMatchObject([{ id, status: "ready", untold: false }]);
    expect(told).toEqual([["s1", `import:${id}:ready:${TODAY}`, { subject: "Acme shop: your history from DataFast is in", lines: ["The numbers from DataFast (example.com) are in: 20 September 2026 to 1 October 2026. They stand in the reports before the first day that FrondSight counted itself."], go: "settings" }]]);
    await run();
    expect(told).toHaveLength(1);
  });
  it("waits as long as it has to, and says when somebody has to do something", async () => {
    let say: Said | undefined = { status: 500, body: "x" };
    await opened(({ path }) => (path.endsWith("/overview") && asked.length > 20 ? say : undefined));
    const id = await begin();
    while (!(await store.listImports(site))[0].waits) await run();
    // It is not due before its time.
    expect([await due(), told]).toEqual([[], []]);
    const at = asked.length;
    await run();
    expect(asked.length).toBe(at);
    await sql("update frondsight.imports set state = state || jsonb_build_object('wait', now() - interval '1 second') where id = $1", [id]);
    expect(await due()).toEqual(["s1"]);
    say = { status: 403, body: { error: { message: "no" } } };
    await run();
    expect(told).toEqual([["s1", `import:${id}:stopped:${TODAY}`, { subject: "Acme shop: the import from DataFast has stopped", lines: ["This key may not read that at DataFast. It needs the permission analytics:read for this website, and a plan with their API.", "What came from DataFast (example.com) so far is kept. Open the settings and go on, or take it back.", "When nobody does anything for 30 days, it is taken back by itself."], go: "settings" }]]);
    expect(await due()).toEqual([]);
    say = undefined;
    await store.tryAgain(site, id);
    expect(await due()).toEqual(["s1"]);
    while ((await due()).length) await run();
    expect(told.map(([, key]) => key.split(":")[2])).toEqual(["stopped", "ready"]);
  });
  it("tells again later when the mail did not go out", async () => {
    await opened();
    await begin();
    let times = 0;
    const failing = importChore(async () => { times++; throw new Error("No mail today."); });
    for (let i = 0; i < 20 && !times; i++) await run(site, failing).catch(error => expect(error.message).toBe("No mail today."));
    expect([(await store.listImports(site))[0].status, times, await due()]).toEqual(["ready", 1, ["s1"]]);
    await run();
    expect([told.length, await due()]).toEqual([1, []]);
    // Whoever has no mail at all has nothing left to do either.
    await sql("update frondsight.imports set state = state || '{\"tell\": true}'");
    await run(site, importChore());
    expect([told.length, await due()]).toEqual([1, []]);
  });
  it("finishes and takes back what a page began, and leaves alone what is still on its way", async () => {
    const file = async (on: Site, mark: string, over: Record<string, unknown> = {}) => {
      const { id } = await store.beginImport(on, { source: "csv", days: [["2026-01-01", "2026-01-02"]], mark });
      await store.takePiece(on, id, 0, HEAD + rowText(["2026-01-01", "total", "", "", "", "", "", "", 3, 3, 3, 0, 0, 0, "", ""]));
      for (const [name, value] of Object.entries(over)) await sql(`update frondsight.imports set ${name} = $2 where id = $1`, [id, value]);
      return id;
    };
    const [settling, old, young, leaving, closed] = await Promise.all(["settling", "old", "young", "leaving", "closed"].map(id => makeSite(id, {})));
    await file(settling, "a", { state: { mark: "a", all: 1 } }); await file(old, "b", { created_at: inDays(-8) }); await file(young, "c", { created_at: inDays(-6) }); await file(leaving, "d", { state: { leaving: true } }); await file(closed, "e", { state: { leaving: true } });
    await sql("update frondsight.sites set closed_at = now() where id = 'closed'");
    await insert("imports", { site_id: "s1", source: "own", first_day: "2026-01-01", last_day: "2026-01-02", created_at: inDays(-30) });
    expect(await due()).toEqual(["leaving", "old", "settling"]);
    for (const one of [settling, old, young, leaving]) await run(one);
    expect((await sql("select site_id, ready, rows from frondsight.imports where source <> 'own' order by 1")).map(row => Object.values(row))).toEqual([["closed", false, 1], ["settling", true, 1], ["young", false, 1]]);
    expect(await due()).toEqual([]);
    // Somebody sat in front of these, so nobody gets a mail.
    expect(told).toEqual([]);
  });
  it("ends one that nobody has cared for after thirty days: it counts with what is there, or goes", async () => {
    // One key ends when some of the days are complete, and the other one before a single day is.
    let ended = false;
    await opened(({ path }) => (ended && path.endsWith("/overview") ? { status: 401, body: {} } : undefined));
    const lists = await begin(), other = await makeSite("s2", { hostnames: ["example.com"] }), days = await begin(other), one = async (on: Site) => (await store.listImports(on))[0], since = (id: number, by: number) => sql("update frondsight.imports set state = state || jsonb_build_object('stopped', now() - make_interval(days => $2)) where id = $1", [id, by]);
    while (!(await one(site)).enough) await goOn(site, lists, { forMs: 1 });
    await goOn(other, days, { forMs: 1 });
    const { whole } = (await sql("select state from frondsight.imports where id = $1", [lists]))[0].state, last = visits.at(-1)!.day;
    expect([whole > visits[0].day, whole <= last]).toEqual([true, true]);
    ended = true;
    await run(); await run(other);
    expect(told.map(([on, key, { lines }]) => [on, key.split(":")[2], lines.at(-1)])).toEqual([["s1", "stopped", "When nobody does anything for 30 days, what is there counts by itself."], ["s2", "stopped", "When nobody does anything for 30 days, it is taken back by itself."]]);
    for (const on of [site, other]) expect(Date.parse((await one(on)).ends!) - Date.now()).toBeCloseTo(30 * 86_400_000, -5);
    await since(lists, 29); await since(days, 29);
    expect(await due()).toEqual([]);
    // Whoever tries again begins the thirty days anew.
    await since(days, 31); await store.tryAgain(other, days);
    expect([(await one(other)).ends, await due()]).toEqual([null, ["s2"]]);
    await run(other);
    expect([(await one(other)).status, await due()]).toEqual(["arriving", []]);
    told = []; await since(lists, 31); await since(days, 31);
    expect(await due()).toEqual(["s1", "s2"]);
    const at = asked.length;
    for (let i = 0; (await due()).length; i++) { expect(i).toBeLessThan(5); await run(); await run(other); }
    // Nobody at DataFast is asked for that, and no key is left.
    expect([asked.length, await store.listImports(other)]).toEqual([at, []]);
    expect(await sql("select secret_enc, state from frondsight.imports")).toEqual([{ secret_enc: null, state: { name: "example.com", wants: expect.anything(), notes: ["It stood still for 30 days, so what was there by then counts."] } }]);
    expect(await store.listImports(site)).toMatchObject([{ id: lists, status: "ready", days: [[whole, last]], ends: null, error: null }]);
    expect((await sql("select sum(visits) as visits, min(day) as first from frondsight.imported where kind = 'all'"))[0]).toEqual({ visits: visits.filter(({ day }) => day >= whole).length, first: whole });
    expect(told.map(([on, key, { lines }]) => [on, key.split(":")[2], lines.at(-1)])).toEqual([["s1", "ready", "It stood still for 30 days, so what was there by then counts."]]);
  });
  it("brings customers along when somebody stores them, and says how far it is", async () => {
    const customers = Array.from({ length: 3 }, (_, i) => ({ id: `visitor-000${i}`, days: ["2026-09-25"], acquisition: { referrer: "Google" } })), kept: [string, number][] = [];
    const there = await world(datafastWorld({ visits, customers }).say); end = there.close; asked = there.asked;
    const found = await lookByKey(site, "datafast", given), look = "look" in found ? found.look : null!, keeps = importChore(undefined, async (_, { id }, rows) => { kept.push([id, rows.length]); return rows.length; });
    await startReading(site, { source: "datafast", given, days: look.stretches, mark: look.mark, customers: true });
    const far: (number | null)[] = [];
    for (let i = 0; (await due()).length; i++) { expect(i).toBeLessThan(400); await goOn(site, (await store.listImports(site))[0].id, { forMs: 1, keep: async (_, { id }, rows) => { kept.push([id, rows.length]); return rows.length; } }); const [{ asked, status }] = await store.listImports(site); if (status === "arriving" && asked) { expect(asked.minutes).toBe(Math.ceil((asked.of - asked.done) / 55)); far.push(asked.done / asked.of); } else if (status === "ready") break; }
    expect(kept).toEqual([["s1", 3]]);
    expect(far.length).toBeGreaterThan(5);
    expect(far).toEqual([...far].sort((a, b) => a! - b!));
    await run(site, keeps);
    expect(await store.listImports(site)).toMatchObject([{ status: "ready", customers: 3, asked: null, untold: false }]);
  });
  it("says so when another import has all the days by now", () => {
    const one: Import = { id: 1, source: "datafast", name: "DataFast", about: null, status: "ready", days: [], rows: 9, timezone: null, byKey: false, done: null, asked: null, waits: null, error: null, notes: ["A note."], ends: null, customers: null, enough: false, untold: true, at: new Date() };
    expect(newsOf({ name: "Acme" }, one, true)).toEqual({ subject: "Acme: your history from DataFast is in", lines: ["The numbers from DataFast are in, but another import has all of its days by now. So nothing of them counts.", "A note."], go: "settings" });
    expect(newsOf({ name: "Acme" }, one, false).lines[0]).toBe("It cannot go on by itself.");
  });
  it("does not let one that is broken hold up another", async () => {
    await opened();
    const { id } = await store.beginImport(site, { source: "csv", days: [["2025-01-01", "2025-01-02"]], mark: "x" });
    await sql("update frondsight.imports set state = '{\"all\": 0, \"settled\": \"no day\"}' where id = $1", [id]);
    const other = await begin();
    for (let i = 0; i < 20 && !told.length; i++) await expect(run()).rejects.toThrow("Invalid time value");
    expect(told.map(([, key]) => key)).toEqual([`import:${other}:ready:${TODAY}`]);
  });
  it("asks nobody for a workspace whose reports are closed, and for no longer than it may", async () => {
    await opened();
    const back = hostedOn();
    try {
      const ended = await makeSite("s2", { workspace_id: await workspaceIn("ended"), hostnames: ["example.com"] });
      const id = await begin(ended), at = asked.length;
      await run(ended);
      expect([asked.length, (await store.listImports(ended))[0].rows]).toEqual([at, 0]);
      expect(id).toBeGreaterThan(0);
    } finally { back(); }
    await begin();
    const at = asked.length;
    expect(await run(site, chore, AbortSignal.abort())).toEqual({ again: 0 });
    expect(asked.length).toBe(at);
    // One that ends in the middle is no error, and goes on afterwards.
    await end!(); await opened(({ path }) => (path.endsWith("/overview") ? { after: 2_000, body: {} } : undefined));
    expect(await run(site, chore, AbortSignal.timeout(600))).toEqual({ again: 0 });
    expect(await store.listImports(site)).toMatchObject([{ status: "arriving", error: null, waits: null }]);
  });
});
