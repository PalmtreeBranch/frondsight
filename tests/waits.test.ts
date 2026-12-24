import pg from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { signedIn } from "./signed-in.ts";
import { POST as LEAVE } from "../app/api/app/[site]/leave/route.ts";
import { GET as LIST } from "../app/api/app/[site]/breakdown/route.ts";
import { pool, sql as question } from "../lib/core/db.ts";
import { Busy, Gate } from "../lib/core/gate.ts";
import { kept } from "../lib/core/kept.ts";
import { leave, making, pagesWait, waiting, whileWaited } from "../lib/core/waits.ts";
import { later } from "../lib/page.ts";
import { alone, ask, patiently } from "../lib/query/ask.ts";
import { busyText, isTooMuch } from "../lib/query/busy.ts";

const world = globalThis as unknown as Record<string, unknown>;
beforeEach(async () => { for (const gate of ["Ask", "Funnel", "Steps"]) delete world[`__frondsight${gate}`]; pagesWait(() => null); await reset(); });
afterAll(stop);
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(what: () => Promise<unknown> | unknown) { for (;;) { if (await what()) return; await wait(5); } }
/** How many questions with this name the database is working on. */
const working = async (name: string) => (await sql<{ n: number }>("select count(*)::int as n from pg_stat_activity where datname = current_database() and state = 'active' and pid <> pg_backend_pid() and query like $1", [`/* ${name} */%`]))[0].n;
const long = (name: string) => `/* ${name} */ select pg_sleep(60), 1 as n`;
const end = (work: Promise<unknown>) => work.then(() => "answered", error => (error as Error).name);

describe("a line that somebody leaves", () => {
  it("goes on with whoever is next, and keeps nothing of them", async () => {
    const gate = new Gate({ each: 1, all: 1, patience: 10_000 }), began: string[] = [], gone = new AbortController(), run = (name: string, signal?: AbortSignal) => gate.run("a", async () => { began.push(name); await wait(20); }, signal);
    const all = [run("first"), end(run("second", gone.signal)), run("third")]; gone.abort();
    expect(await all[1]).toBe("AbortError"); await Promise.all(all); expect(began).toEqual(["first", "third"]);
    expect(await end(run("late", gone.signal))).toBe("AbortError"); expect(began).toHaveLength(2);
    const { lines, running, waiting: there } = gate as unknown as { lines: Map<string, unknown>; running: number; waiting: number }; expect([lines.size, running, there]).toEqual([0, 0, 0]);
  });
});

describe("a question that nobody waits for", () => {
  it("ends at the database, and the connection answers the next one", async () => {
    const gone = new AbortController(), asked = end(question(long("alpha"), [], gone.signal)); await until(() => working("alpha"));
    const from = performance.now(); gone.abort(); expect(await asked).toBe("AbortError"); expect(await working("alpha")).toBe(0); expect(performance.now() - from).toBeLessThan(5_000);
    await expect(question(long("alpha"), [], gone.signal)).rejects.toThrow(); expect(await working("alpha")).toBe(0);
    expect(await question("select 1 as n")).toEqual([{ n: 1 }]);
  });
  it("ends also when the database heard the word before the question", async () => {
    const first = new AbortController(), once = end(question(long("early"), [], first.signal)); await until(() => working("early")); first.abort(); await once;
    // It passes over a word that comes while it still waits for the question, as here over the first one.
    const said = vi.spyOn(world.__frondsightStop as pg.Pool, "query").mockImplementationOnce((async () => ({ rows: [] })) as never), gone = new AbortController(), asked = end(question(long("early"), [], gone.signal));
    await until(() => working("early")); const from = performance.now(); gone.abort(); expect(await asked).toBe("AbortError"); expect(performance.now() - from).toBeLessThan(5_000); expect(await working("early")).toBe(0);
    const times = said.mock.calls.length; await wait(250); expect(times).toBeGreaterThan(1); expect(said.mock.calls).toHaveLength(times); said.mockRestore();
  });
  it("never ends the one after it, however close they are", async () => {
    // The question is over at about the moment in which somebody goes.
    for (let i = 0; i < 60; i++) {
      const gone = new AbortController(), asked = question<{ n: number }>("select pg_sleep(0.004), 1 as n", [], gone.signal).catch(() => null); setTimeout(() => gone.abort(), 2 + (i % 8)); await asked;
      expect(await Promise.all(Array.from({ length: 3 }, () => question<{ n: number }>("select pg_sleep(0.002), 2 as n")))).toHaveLength(3);
    }
  }, 60_000);
  it("gives its connection on only when that is sure to be well", async () => {
    const given: unknown[] = [], lend = (query: () => Promise<unknown>) => { const once = vi.spyOn(pool(), "connect").mockImplementationOnce((async () => ({ on() {}, off() {}, query, release: (error?: unknown) => given.push(error) })) as never); return () => once.mockRestore(); };
    const fail = (error: Error) => async () => { throw error; }, late = new Error("Query read timeout"), ask = () => question("select 1", [], new AbortController().signal);
    await question("select 1");
    for (const query of [async () => ({ rows: [] }), fail(Object.assign(new Error("stopped"), { code: "57014" })), fail(late)]) { const back = lend(query); await ask().catch(() => {}); back(); }
    expect(given).toEqual([undefined, undefined, late]);
  });
  it("is one of a page, of a route or of nobody", async () => {
    await makeSite("s1"); const page = new AbortController(), own = new AbortController(); pagesWait(() => page.signal);
    expect(waiting()).toBe(page.signal); await whileWaited(own.signal, async () => { await wait(1); expect(waiting()).toBe(own.signal); }); await whileWaited(null, async () => { await wait(1); expect(waiting()).toBeNull(); });
    const asked = end(ask("s1", long("beta"))); await until(() => working("beta")); page.abort(); expect(await asked).toBe("AbortError"); expect(await working("beta")).toBe(0);
  });
});

describe("on a service", () => {
  beforeEach(() => hostedOn());
  it("goes on when others wait for the same answer, or when it has to be done", async () => {
    await makeSite("s1", { workspace_id: await workspaceIn("open") }); const gone = new AbortController(); let begun = 0;
    const load = () => kept("s1", "slow", 60, async () => { begun++; return ask<{ n: number }>("s1", "/* gamma */ select pg_sleep(0.3), 1 as n"); }), first = end(whileWaited(gone.signal, load)), second = load();
    const chore = whileWaited(gone.signal, () => patiently(() => ask<{ n: number }>("s1", "select pg_sleep(0.2), 2 as n"))), step = whileWaited(gone.signal, () => alone("s1", async () => { await wait(100); return "done"; }));
    await until(() => working("gamma")); gone.abort();
    expect(await second).toMatchObject([{ n: 1 }]); expect(await first).toBe("answered"); expect(begun).toBe(1); expect(await chore).toMatchObject([{ n: 2 }]); expect(await step).toBe("done");
  });
  it("leaves the line of its workspace", async () => {
    await makeSite("s1", { workspace_id: await workspaceIn("open") }); const gone = new AbortController();
    const mine = Array.from({ length: 6 }, (_, i) => end(whileWaited(i < 3 ? new AbortController().signal : gone.signal, () => ask("s1", `/* delta */ select pg_sleep(${i < 3 ? .5 : 60})`)))); await until(async () => await working("delta") === 3);
    gone.abort(); expect(await Promise.all(mine)).toEqual(["answered", "answered", "answered", "AbortError", "AbortError", "AbortError"]); expect(await working("delta")).toBe(0);
  });
});

describe("a question that takes too long", () => {
  it("says what one can do about it", async () => {
    await makeSite("s1"); const asked = ask("s1", long("epsilon")).catch(error => error); await until(() => working("epsilon"));
    // The database gives up in the same way when the time is over.
    await sql("select pg_cancel_backend(pid) from pg_stat_activity where datname = current_database() and query like '/* epsilon */%' and pid <> pg_backend_pid()");
    const error = await asked; expect(isTooMuch(error)).toBe(true); expect(busyText(error)).toBe("This period has too much to look through at once. Choose a shorter one, or take away a filter.");
    expect(busyText({ digest: "too-much" })).toBe(busyText(error)); expect(busyText(new Error("x"))).toBeNull(); expect(busyText({ digest: "busy" })).toContain("busy");
  });
});

describe("a page that somebody leaves", () => {
  const page = (who: string, address: string) => { const made = new AbortController(), render = new AbortController(); making(who, address, made, render.signal); return { ended: () => made.signal.aborted, over: () => render.abort() }; };
  it("ends for the person who left it, and only when it is clear which one it was", () => {
    const mine = page("ann", "/s1?range=12m&page=%2Fa+b"), hers = page("bob", "/s1?range=12m&page=%2Fa+b"), other = page("ann", "/s1?range=7d");
    leave("ann", "/s1"); leave("eve", "/s1?range=12m&page=%2Fa+b"); expect([mine, hers, other].map(one => one.ended())).toEqual([false, false, false]);
    leave("ann", "/s1?range=12m&page=/a%20b"); expect([mine, hers, other].map(one => one.ended())).toEqual([true, false, false]);
    const twice = [page("ann", "/s1?range=7d")]; leave("ann", "/s1?range=7d"); expect([other, ...twice].map(one => one.ended())).toEqual([false, false]);
    // One of them is there, so the other one can be told apart again.
    twice[0].over(); leave("ann", "/s1?range=7d"); expect(other.ended()).toBe(true); other.over(); mine.over(); hers.over();
    expect((world.__frondsightPages as Map<string, unknown>).size).toBe(0);
  });
  it("is told by the browser, about one's own pages of a site that is one's own", async () => {
    await makeSite("s1"); const ann = await makeMember("ann@example.com"), me = await signedIn(ann), eve = await signedIn(await makeMember("eve@example.com", "admin", null)), mine = page(ann.id, "/s1?range=12m");
    const tell = (who: typeof me, body: unknown, site = "s1") => who.ask(LEAVE, `/api/app/${site}/leave`, { site }, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }).then(answer => answer.status);
    for (const site of ["s1", "nowhere"]) expect(await tell(eve, { address: "/s1?range=12m" }, site)).toBe(404); for (const body of ["", "{", "5", "null", {}, { address: 5 }, { address: "http://[" }, { address: `/${"x".repeat(21_000)}` }]) expect(await tell(me, body), JSON.stringify(body).slice(0, 40)).toBe(400);
    expect(mine.ended()).toBe(false); expect(await tell(me, { address: "/s1?range=12m" })).toBe(204); expect(mine.ended()).toBe(true); expect(await tell(me, { address: "/s1?range=12m" })).toBe(204); mine.over();
  });
});

it("a list that comes after its page says why there is none, and a fault is still one", async () => {
  const come = <T>(work: Promise<T>) => { const list = later({ address: "/s1?range=7d" }, work); expect(list.address).toBe("/s1?range=7d"); return list.come; };
  expect(await come(Promise.resolve([1]))).toEqual({ list: [1] }); expect(await come(Promise.reject(new Busy()))).toEqual({ said: busyText(new Busy()) });
  await expect(come(Promise.reject(new Error("x")))).rejects.toThrow("x");
});

it("a list ends with the request that asks for it", async () => {
  await makeSite("s1"); const me = await signedIn(await makeMember("ann@example.com")), gone = new AbortController(), blocker = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await blocker.connect();
  await blocker.query("begin"); await blocker.query("lock table frondsight.events in access exclusive mode");
  const stuck = async () => (await blocker.query("select count(*)::int as n from pg_locks where not granted and relation = 'frondsight.events'::regclass")).rows[0].n;
  const answer = me.ask(LIST, "/api/app/s1/breakdown?by=event", { site: "s1" }, { signal: gone.signal }); await until(stuck); gone.abort(); expect((await answer).status).toBe(499); expect(await stuck()).toBe(0);
  await blocker.query("rollback"); await blocker.end();
});
