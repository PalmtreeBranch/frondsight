import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHORES } from "../lib/chores/list.ts";
import { runChores, type Lane } from "../lib/chores/run.ts";
import { choreRow, failingChores, runSoon } from "../lib/chores/soon.ts";
import { tidy } from "../lib/chores/tidy.ts";
import type { Chore } from "../lib/chores/types.ts";
import { ASK_ALONE, hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

const ALL = "select id from frondsight.sites", wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), times = { round: 1_500, chore: 120, grace: 80 };
/** One that does nothing but note down for whom it ran. */
const make = (more: Partial<Chore> = {}, work?: Chore["run"]): Chore & { ran: (string | null)[] } => { const ran: (string | null)[] = []; return { id: "test", everyMinutes: 60, sites: ALL, ran, ...more, run: async (site, at) => { ran.push(site?.id ?? null); return work?.(site, at); } }; };
const run = (chores: Chore[], lane: Lane = "quick", over: Partial<typeof times> = {}) => runChores(lane, { chores, times: { ...times, ...over }, fresh: true });
/** Makes all rows due, the ones that come first in the list waiting longest. */
const due = async (...ids: string[]) => { for (const [i, id] of ids.entries()) await sql("update frondsight.chores set next_at = now() - $2::int * interval '1 minute' where coalesce(site_id, id) = $1", [id, ids.length - i]); };
const minutes = async (id = "test", site: string | null = "s1") => (await sql("select extract(epoch from next_at - now()) / 60 as n from frondsight.chores where id = $1 and site_id is not distinct from $2", [id, site]))[0]?.n as number;

/** The clock that a round looks at stands still then, and only the test moves it on. With `calm` nobody is cut short either, so a busy machine changes nothing. */
const still = () => { vi.useFakeTimers({ toFake: ["performance"] }); }, calm = { chore: 10_000 };

const errors = vi.spyOn(console, "error").mockImplementation(() => {});
let back: (() => void) | undefined;
beforeEach(async () => { await reset(); await sql("delete from frondsight.chores"); errors.mockClear(); });
afterEach(() => { back?.(); back = undefined; vi.useRealTimers(); });
afterAll(stop);

describe("every one of them", () => {
  it("is kept from asking a real server in the tests by its right name", () => { const ids = CHORES.map(({ id }) => id); for (const id of ASK_ALONE) expect(ids).toContain(id); });
  it("has a name of its own, and stands in the runbook when it is for the whole install", () => {
    const names = CHORES.map(chore => chore.id), runbook = readFileSync(new URL("../docs/service.md", import.meta.url), "utf8");
    expect(new Set(names).size).toBe(names.length); for (const { id, sites } of CHORES) { expect(id).toMatch(/^[a-z-]+$/); if (!sites) expect(runbook, `The message about "${id}" says that docs/service.md tells what it does.`).toContain(`| \`${id}\` | `); }
  });
});

describe("tidying up", () => {
  const run = (more = {}) => tidy.run(null, { state: {}, now: new Date(), signal: new AbortController().signal, ...more });
  it("takes away what was only kept for a while, and nothing that is younger", async () => {
    await makeSite("s1"); await insert("oauth_clients", { id: "c1", name: "x", redirect_uris: "{}" }); await insert("outside", { site_id: "s1", service: "meta_ads", kind: "key", secret_enc: "x" }); const [{ workspace_id }] = await sql("select workspace_id from frondsight.sites");
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000), day = (days: number) => ago(days).toISOString().slice(0, 10);
    for (const [name, days] of [["old", 2.1], ["new", 1.9]] as const) await insert("crawl_ids", { site_id: "s1", id: name, at: ago(days) });
    for (const [question, hours] of [["old", 6.1], ["new", 5.9]] as const) await insert("outside_answers", { site_id: "s1", service: "meta_ads", question, answer: "{}", at: ago(hours / 24) });
    for (const [what, days] of [["old", 90.1], ["new", 89.9]] as const) await insert("changes", { workspace_id, by_kind: "key", by_name: "x", what, at: ago(days) });
    for (const [key, days] of [["old", 90.1], ["silent", 30.1], ["new", 29.9]] as const) await insert("sent", { site_id: "s1", kind: "event", key, place: "slack", about: "{}", at: ago(days) });
    for (const [device_hash, days] of [["old", 0.01], ["new", -0.01]] as const) await insert("oauth_devices", { device_hash, user_hash: device_hash, client_id: "c1", expires_at: ago(days) });
    for (const days of [63, 62]) await insert("usage_sites", { site_id: "s1", day: day(days), kinds: "{}", names: "{}" });
    await run();
    const left = async (table: string, column: string) => (await sql(`select ${column}::text as x from frondsight.${table} order by 1`)).map(row => row.x);
    expect(await left("crawl_ids", "id")).toEqual(["new"]); expect(await left("outside_answers", "question")).toEqual(["new"]); expect(await left("changes", "what")).toEqual(["new"]); expect(await left("oauth_devices", "device_hash")).toEqual(["new"]); expect(await left("usage_sites", "day")).toEqual([day(62)]);
    expect(await sql("select key, about from frondsight.sent order by key")).toEqual([{ key: "new", about: {} }, { key: "silent", about: null }]);
  });
  it("goes in steps, and stops between two of them when its time is up", async () => {
    await makeSite("s1"); await sql("insert into frondsight.crawl_ids (site_id, id, at) select 's1', n::text, now() - interval '3 days' from generate_series(1, 5001) n"); const over = new AbortController(); over.abort();
    expect(await run({ signal: over.signal })).toEqual({ again: 1 }); expect(await sql("select count(*)::int as n from frondsight.crawl_ids")).toEqual([{ n: 5_001 }]);
    expect(await run()).toBeUndefined(); expect(await sql("select count(*)::int as n from frondsight.crawl_ids")).toEqual([{ n: 0 }]);
  });
});

describe("whose turn it is", () => {
  it("begins at a random time for a site, and at once for the whole install", async () => {
    for (let n = 0; n < 40; n++) await makeSite(`s${n}`);
    const daily = make({ everyMinutes: 1_440 }), whole = make({ id: "whole", sites: null });
    expect(await run([daily, whole])).toBe(1); expect(whole.ran).toEqual([null]); expect(daily.ran).toEqual([]);
    const [{ few, many, all }] = await sql("select min(next_at) - now() < interval '6 hours' as few, max(next_at) - now() > interval '12 hours' as many, count(*)::int as all from frondsight.chores where site_id is not null and next_at between now() and now() + interval '1 day'");
    expect([few, many, all]).toEqual([true, true, 40]);
    // Looking again moves nobody.
    const before = await sql("select site_id, next_at from frondsight.chores order by 1"); await run([daily, whole]); expect(await sql("select site_id, next_at from frondsight.chores order by 1")).toEqual(before);
  });

  it("is over for a site that has nothing to do any more, and leaves alone what is no chore", async () => {
    await makeSite("s1"); await makeSite("s2"); await makeSite("s3"); await insert("chores", { id: "revoke:7", state: JSON.stringify({ token: "x" }) });
    const some = make({ sites: "select s.id as whatever from frondsight.sites s where s.id <> 's3' union all select 's1' union all select 'never'" });
    await run([some]); expect((await sql("select site_id from frondsight.chores where id = 'test' order by 1")).map(row => row.site_id)).toEqual(["s1", "s2"]);
    await sql("update frondsight.sites set closed_at = now() where id = 's2'"); await run([some]);
    expect((await sql("select id, site_id from frondsight.chores order by 1, 2")).map(row => [row.id, row.site_id])).toEqual([["revoke:7", null], ["test", "s1"]]);
  });

  it("goes to whoever has waited longest, one at a time for a workspace", async () => {
    back = hostedOn();
    const [one, two] = [await workspaceIn("active"), await workspaceIn("active")];
    for (const [id, workspace_id] of [["a1", one], ["a2", one], ["a3", one], ["b1", two]]) await makeSite(id, { workspace_id });
    let now = 0, most = 0; const going = new Set<string>(), clash: string[] = [];
    const slow = make({ outside: true }, async site => { now++; most = Math.max(most, now); if (going.has(site!.workspace_id)) clash.push(site!.id); going.add(site!.workspace_id); await wait(30); going.delete(site!.workspace_id); now--; });
    await run([slow], "outside"); slow.ran.length = 0; await due("a2", "a1", "b1", "a3");
    expect(await run([slow], "outside")).toBe(4); expect(slow.ran).toEqual(["a2", "b1", "a1", "a3"]); expect(clash).toEqual([]); expect(most).toBe(2);
  });

  it("goes to six at once where somebody is called, and to two of the others", async () => {
    back = hostedOn(); still(); for (let n = 0; n < 9; n++) await makeSite(`s${n}`);
    for (const [lane, want] of [["outside", 6], ["quick", 2]] as const) {
      let now = 0, most = 0; const chore = make({ id: lane, ...(lane === "outside" ? { outside: true as const } : {}) }, async () => { most = Math.max(most, ++now); for (let i = 0; i < 400 && most < want; i++) await wait(5); await wait(25); now--; });
      await run([chore], lane); await sql("update frondsight.chores set next_at = now()"); expect(await run([chore], lane, calm)).toBe(9); expect(most).toBe(want);
      expect(await run([chore], lane === "quick" ? "outside" : "quick")).toBe(0);
    }
  });
});

describe("what it leaves behind", () => {
  it("keeps what it gives back, and comes again after its time", async () => {
    await makeSite(); const chore = make({}, async (_, { state }) => ({ state: { page: ((state.page as number) ?? 0) + 1 } }));
    await runSoon("test", "s1"); await run([chore]); await runSoon("test", "s1"); await run([chore]);
    expect(await choreRow("test", "s1")).toMatchObject({ failed: 0, error: null, state: { page: 2 }, okAt: expect.any(Date), lastAt: expect.any(Date) }); expect(await minutes()).toBeCloseTo(60, 0);
    // Whoever gives nothing back changes nothing, and can say itself when to come again.
    await runSoon("test", "s1"); await run([make({}, async () => ({ again: 5 }))]); expect((await choreRow("test", "s1"))!.state).toEqual({ page: 2 }); expect(await minutes()).toBeCloseTo(5, 0);
  });

  it("goes on in pieces after the others had their turn, until the round is over", async () => {
    back = hostedOn(); still(); await makeSite("s1"); await makeSite("s2"); await makeSite("s3");
    const order: string[] = [], pieces = make({ id: "pieces", sites: "select 's1'" }, async (_, { state }) => { order.push(`piece ${state.n ?? 0}`); await wait(5); vi.advanceTimersByTime(20); return { state: { n: ((state.n as number) ?? 0) + 1 }, again: 0 }; }), other = make({ id: "other", sites: "select id from frondsight.sites where id <> 's1'" }, async site => { order.push(site!.id); await wait(20); });
    await run([pieces, other]); await due("s1", "s2", "s3"); order.length = 0;
    const began = performance.now(), done = await run([pieces, other], "quick", { ...calm, round: 200 });
    expect(order.slice(0, 2)).toEqual(["piece 0", "s2"]); expect(order).toContain("s3"); expect(done).toBe(12); expect(performance.now() - began).toBe(200);
    expect((await choreRow("pieces", "s1"))!.state.n).toBe(order.filter(name => name.startsWith("piece")).length); expect(await minutes("pieces")).toBeLessThanOrEqual(0);
  });

  it("is done once more when somebody asks for it while it is being done", async () => {
    await makeSite(); let first = true; const chore = make({}, async () => { if (first) { first = false; await runSoon("test", "s1"); } });
    await runSoon("test", "s1"); expect(await run([chore])).toBe(2); expect(chore.ran).toHaveLength(2); expect(await minutes()).toBeCloseTo(60, 0);
  });
});

describe("when it goes wrong", () => {
  it("waits twice as long each time, a day at most, and says why", async () => {
    await makeSite(); const broken = make({}, async () => { throw new Error("The feed answers\nwith 404."); });
    await runSoon("test", "s1"); await insertState(); await run([broken]);
    expect(await choreRow("test", "s1")).toMatchObject({ failed: 1, error: "The feed answers with 404.", okAt: null, state: { kept: true } }); expect(await minutes()).toBeCloseTo(120, 0);
    await sql("update frondsight.chores set next_at = now()"); await run([broken]); expect(await minutes()).toBeCloseTo(240, 0);
    await sql("update frondsight.chores set next_at = now(), failed = 40"); await run([broken]); expect(await minutes()).toBeCloseTo(1_440, 0);
    // The log has it once. It is the customer's to see, and it would come every time.
    expect(errors.mock.calls.map(call => call[0])).toEqual(["[frondsight] test for s1: The feed answers with 404."]);
    // Whoever presses "Try again" starts from the beginning, and what works takes the text away.
    await runSoon("test", "s1"); expect((await choreRow("test", "s1"))!.failed).toBe(0); await run([make()]); expect(await choreRow("test", "s1")).toMatchObject({ failed: 0, error: null });
  });
  const insertState = () => sql("update frondsight.chores set state = '{\"kept\": true}'");

  it("shows nobody what our own database said, and tells the operator each time when it concerns all", async () => {
    await makeSite(); const wrong = make({ sites: null }, async () => { await sql("select 'a secret'::int"); });
    await run([wrong]); await sql("update frondsight.chores set next_at = now()"); await run([wrong]); await sql("update frondsight.chores set next_at = now()"); expect(await failingChores()).toEqual([]); await run([wrong]);
    expect((await choreRow("test", null))!.error).toBe("Something went wrong here. It is tried again by itself."); expect(errors).toHaveBeenCalledTimes(3); expect(errors.mock.calls[0][0]).toContain("a secret");
    expect(await failingChores()).toEqual([{ id: "test", error: "Something went wrong here. It is tried again by itself.", failed: 3, okAt: null }]);
  });

  it("stops one that takes too long, and goes on with the others even when it does not listen", async () => {
    back = hostedOn(); await makeSite("s1"); await makeSite("s2"); await makeSite("s3"); let heard = false;
    const polite = make({ id: "polite", sites: "select 's1'" }, (_, { signal }) => new Promise((_, stop) => signal.addEventListener("abort", () => { heard = true; stop(signal.reason); }))), deaf = make({ id: "deaf", sites: "select 's2'" }, () => new Promise(() => {})), fine = make({ id: "fine", sites: "select 's3'" });
    await run([polite, deaf, fine]); await due("s1", "s2", "s3"); expect(await run([polite, deaf, fine])).toBe(3);
    expect(heard).toBe(true); expect(fine.ran).toEqual(["s3"]);
    for (const [id, site] of [["polite", "s1"], ["deaf", "s2"]]) expect(await choreRow(id, site)).toMatchObject({ failed: 1, error: "It took too long and was stopped." });
  });

  it("does not begin with the one that brought the process down", async () => {
    await makeSite(); await runSoon("test", "s1");
    // The process ends in the middle of it: nothing is written afterwards.
    let taken: number | undefined; await run([make({}, async () => { taken = await minutes(); })]); expect(taken).toBeCloseTo(10, 0);
  });

  it("forgets one whose site was deleted a moment ago", async () => {
    await makeSite(); const chore = make({ sites: ALL }); await run([chore]); await due("s1"); await sql("update frondsight.sites set closed_at = now()"); const { forgetSite } = await import("../lib/core/sites.ts"); forgetSite("s1");
    await runChores("quick", { chores: [chore], times }); expect(chore.ran).toEqual([]); expect(await choreRow("test", "s1")).toBeUndefined();
  });
});
