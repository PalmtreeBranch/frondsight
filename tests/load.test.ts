import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { from, hostedOn, insert, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { Gate } from "../lib/core/gate.ts";
import { recordBrowserHit } from "../lib/ingest/record.ts";
import { ask, askOne, patiently, workOut } from "../lib/query/ask.ts";
import { BUSY, busyText } from "../lib/query/busy.ts";
import { runBefore, runFunnel } from "../lib/query/funnels.ts";
import { resolveRange } from "../lib/query/range.ts";

const world = globalThis as unknown as Record<string, unknown>;
/** Every test begins with empty lines, and with gates made for the settings it has. */
const forgetGates = () => { delete world.__frondsightAsk; delete world.__frondsightFunnel; };
beforeEach(async () => { forgetGates(); await reset(); });
afterAll(stop);

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** Waits for what has to happen, however long this computer takes for it. */
async function until(what: () => Promise<unknown> | unknown) { for (;;) { if (await what()) return; await wait(5); } }

/**
 * Questions that stay at the database until the test lets them go. Each names who asks in a comment, so the server can say
 * how many of whom it holds. The lock belongs to this database alone, so other tests on the same server are not touched.
 */
async function held() {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect(); await client.query("select pg_advisory_lock(4140)");
  return {
    text: (who: string) => `/* ${who} */ select pg_advisory_xact_lock_shared(4140), 1 as n`,
    /** Who is at the database now, such as { a: 3, b: 3 }. */
    async inside() {
      const { rows } = await client.query("select substring(query from '^/\\* (\\w+) \\*/') as who, count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event = 'advisory' and query like '/* %' group by 1 order by 1");
      return Object.fromEntries(rows.map(row => [row.who, row.n]));
    },
    async letGo() { await client.query("select pg_advisory_unlock_all()"); await client.end(); },
  };
}
/** Asks so many at once, and says what became of each. */
const many = (n: number, run: () => Promise<unknown>) => Array.from({ length: n }, () => run().then(() => "answered", error => (error as Error).message));

describe("questions of reports with many customers in one place", () => {
  beforeAll(() => hostedOn());

  it("lets three of a workspace through and seven in all, and page views find a connection all the while", async () => {
    const [a, b, c] = [await workspaceIn("open"), await workspaceIn("open"), await workspaceIn("open")];
    // Two sites of one workspace share its three places.
    const [a1, a2, b1, c1] = [await makeSite("a1", { workspace_id: a }), await makeSite("a2", { workspace_id: a }), await makeSite("b1", { workspace_id: b }), await makeSite("c1", { workspace_id: c })];
    const { text, inside, letGo } = await held(), all: Promise<string>[] = [];
    try {
      for (const site of [a1, a2]) all.push(...many(15, () => ask(site.id, text("a"))));
      await until(async () => (await inside()).a === 3);
      all.push(...many(15, () => ask(b1.id, text("b"))));
      await until(async () => (await inside()).b === 3);
      all.push(...many(15, () => ask(c1.id, text("c"))));
      await until(async () => (await inside()).c === 1);
      const began = performance.now();
      for (let i = 0; i < 20; i++) expect(await recordBrowserHit(a1, { n: "$pageview", u: `https://x.example.com/${i}` }, from(`1.2.3.${i}`))).toBe("ok");
      // Without the gate they would wait for ten seconds for a connection, and then be lost.
      expect(performance.now() - began).toBeLessThan(5_000);
      expect(await inside()).toEqual({ a: 3, b: 3, c: 1 });
    } finally { await letGo(); }
    expect(new Set(await Promise.all(all))).toEqual(new Set(["answered"]));
  });

  it("counts pages and the API together, although each has a copy of the file", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held(), all: Promise<string>[] = [];
    vi.resetModules();
    const other = await import("../lib/query/ask.ts");
    expect(other.ask).not.toBe(ask);
    try {
      all.push(...many(5, () => ask(site.id, text("page"))), ...many(5, () => other.ask(site.id, text("api"))));
      await until(async () => (await inside()).page === 3);
      await wait(100);
      expect(await inside()).toEqual({ page: 3 });
    } finally { await letGo(); }
    expect(await Promise.all(all)).toEqual(Array.from({ length: 10 }, () => "answered"));
  });

  it("takes its size from the pool, and leaves room even in a small one", async () => {
    const sizes: number[] = [];
    for (const size of ["1", "2", "10", "40"]) {
      const back = hostedOn({ DATABASE_POOL_SIZE: size }); forgetGates();
      try { await ask("nobody", "select 1"); sizes.push((world.__frondsightAsk as unknown as { options: { all: number } }).options.all); } finally { back(); }
    }
    expect(sizes).toEqual([1, 1, 7, 28]);
  });

  it("says after half a minute that the reports are busy, and nobody waits for a question any more that is not wanted", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held(), late = vi.fn();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const all = many(3, () => ask(site.id, text("a")));
      const tooMany = ask(site.id, "select 1 as n").catch(error => { late(); return error as Error; });
      // The lookup of the site and the way into the line take a moment that no clock measures.
      while ((await inside()).a !== 3) await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(29_900);
      expect(late).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      const error = await tooMany;
      expect(error).toMatchObject({ message: BUSY, digest: "busy" });
      expect(busyText(error)).toBe(BUSY); expect(busyText({ digest: "busy" })).toBe(BUSY); expect(busyText(new Error("x"))).toBeNull(); expect(busyText(undefined)).toBeNull();
      vi.useRealTimers(); await letGo();
      expect(await Promise.all(all)).toEqual(["answered", "answered", "answered"]);
      // Everything is free again.
      expect(await askOne(site.id, "select 2 as n")).toEqual({ n: 2 });
    } finally { vi.useRealTimers(); }
  });

  it("lets work that nobody waits for wait as long as it takes, in a line of its own", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held(), begun = vi.fn();
    // Impatient on purpose: whoever waits longer than 20 ms is turned away.
    world.__frondsightAsk = new Gate({ each: 1, all: 2, line: 1, patience: 20 });
    const pages = many(3, () => ask(site.id, text("page")));
    await until(async () => (await inside()).page === 1);
    const work = patiently(async () => { begun(); return Promise.all(many(4, () => ask(site.id, text("work")))); });
    // The background is not behind the pages of its workspace, and what is over the line there asks again.
    await until(async () => (await inside()).work === 1);
    expect(await inside()).toEqual({ page: 1, work: 1 });
    await wait(1_200); await letGo();
    expect((await Promise.all(pages)).sort()).toEqual(["answered", BUSY, BUSY].sort());
    expect(await work).toEqual(["answered", "answered", "answered", "answered"]); expect(begun).toHaveBeenCalledTimes(1);
  });

  it("passes on what the database says, and frees the place", async () => {
    const site = await makeSite();
    for (let i = 0; i < 4; i++) await expect(ask(site.id, "select 1 / 0")).rejects.toThrow(/division by zero/);
    await expect(patiently(() => ask(site.id, "select 1 / 0"))).rejects.toThrow(/division by zero/);
    expect(await askOne(site.id, "select $1::int as n", [7])).toEqual({ n: 7 });
    expect(await askOne(site.id, "select 1 where false")).toBeUndefined();
  });

  it("works out one funnel at a time for a workspace and two in all, also when a page asks for each of them twice", async () => {
    const [a, b, c] = [await makeSite("a"), await makeSite("b"), await makeSite("c")], going: string[] = [], together: string[] = [];
    const work = (who: string) => async () => { going.push(who); together.push([...going].sort().join("")); await wait(5); going.splice(going.indexOf(who), 1); };
    await Promise.all([a, b, c].flatMap(site => Array.from({ length: 8 }, () => workOut(site.id, work(site.id)))));
    expect(together).toHaveLength(24);
    expect(new Set(together)).not.toContain("aa"); expect(Math.max(...together.map(text => text.length))).toBe(2);

    // The real one stands in both lines, one inside the other, and must not wait for itself.
    const funnel = { entity: "account" as const, ordering: "sequential" as const, window_hours: 24, steps: [{ event: "signup" }, { event: "paid" }] }, range = resolveRange({ range: "7d" }, a.timezone);
    await insert("accounts", { site_id: "a", id: "acme" });
    for (const [name, minutes] of [["signup", 50], ["paid", 10]] as const) await insert("events", { site_id: "a", account_id: "acme", name, source: "server", ts: new Date(Date.now() - minutes * 60_000) });
    const results = await Promise.all(Array.from({ length: 6 }, () => Promise.all([runFunnel(a, funnel, range), runBefore(a, funnel, range)])));
    for (const [now, past] of results) { expect(now.steps.map(step => step.count)).toEqual([1, 1]); expect(past.entered).toBe(0); }
  });
});

describe("on an install of your own", () => {
  it("asks the database directly, as many at once as there are connections", async () => {
    const site = await makeSite(), { text, inside, letGo } = await held();
    const all = many(6, () => ask(site.id, text("own")));
    await until(async () => (await inside()).own === 6);
    await letGo();
    expect(new Set(await Promise.all(all))).toEqual(new Set(["answered"]));
    expect(world.__frondsightAsk).toBeUndefined();
    let going = 0, most = 0;
    await Promise.all(Array.from({ length: 5 }, () => workOut(site.id, async () => { most = Math.max(most, ++going); await wait(5); going--; })));
    expect(most).toBe(5); expect(world.__frondsightFunnel).toBeUndefined();
  });
});

it("has no question of a report that goes past the line", () => {
  const files = readdirSync("lib/query").filter(name => name !== "ask.ts");
  expect(files.length).toBeGreaterThan(15);
  for (const name of files) {
    const text = readFileSync(`lib/query/${name}`, "utf8"), taken = [...text.matchAll(/import \{([^}]*)\} from "\.\.\/core\/db\.ts"/g)].flatMap(([, names]) => names.split(",").map(part => part.trim().replace(/^type /, "")));
    expect([name, taken.filter(part => !["Params", "isUuid"].includes(part))]).toEqual([name, []]);
    expect([name, /from "pg"|core\/db\.ts"\)/.test(text)]).toEqual([name, false]);
  }
});
