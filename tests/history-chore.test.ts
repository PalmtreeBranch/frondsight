import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Site } from "../lib/core/sites.ts";
import { hostedOn, inDays, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { datafastWorld, visitsFor, world, type Asked, type Said } from "./history-services.ts";
import { TABLES } from "./history-tables.ts";

const { importChore } = await import("../lib/history/chore.ts"), { lookByKey, startReading } = await import("../lib/history/keys.ts"), { rowText } = await import("../lib/history/csv.ts"), { COLUMNS } = await import("../lib/history/rows.ts"), store = await import("../lib/history/store.ts");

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
