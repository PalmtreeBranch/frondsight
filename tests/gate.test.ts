import { describe, expect, it } from "vitest";
import { Busy, Gate, isBusy } from "../lib/core/gate.ts";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** What a gate still remembers. */
const left = (gate: Gate) => { const { lines, rested, running, waiting } = gate as unknown as { lines: Map<string, unknown>; rested: Map<string, unknown>; running: number; waiting: number }; return { lines: lines.size, rested: rested.size, running, waiting }; };
const NOTHING = { lines: 0, rested: 0, running: 0, waiting: 0 };
/** Notes who works and how many did at once, for each key and in all. */
function watch() {
  const began: string[] = [], now = new Map<string, number>(), most = new Map<string, number>(); let all = 0, together = 0;
  const work = (key: string, ms = 5) => async () => {
    began.push(key); together = Math.max(together, ++all); now.set(key, (now.get(key) ?? 0) + 1); most.set(key, Math.max(most.get(key) ?? 0, now.get(key)!));
    await wait(ms);
    all--; now.set(key, now.get(key)! - 1);
    return key;
  };
  return { began, most, work, together: () => together };
}

describe("whose turn it is", () => {
  it("lets somebody with one question in before the long lines of three others", async () => {
    const gate = new Gate({ each: 3, all: 3 }), { began, work } = watch(), all: Promise<string>[] = [];
    for (const key of ["a", "b", "c"]) for (let i = 0; i < 20; i++) all.push(gate.run(key, work(key)));
    await wait(12);
    const before = began.length; all.push(gate.run("d", work("d")));
    await Promise.all(all);
    // Everybody who was waiting had been served before, and d never was. So it is the very next one.
    expect(began.indexOf("d")).toBe(before);
    expect(began).toHaveLength(61); expect(left(gate)).toEqual(NOTHING);
  });
  it("takes turns between long lines, whoever filled them first", async () => {
    const gate = new Gate({ each: 5, all: 1 }), { began, work } = watch(), all: Promise<string>[] = [];
    for (const key of ["a", "b", "c"]) for (let i = 0; i < 4; i++) all.push(gate.run(key, work(key, 1)));
    await Promise.all(all);
    expect(began.join("")).toBe("abcabcabcabc");
  });
  it("does not let two that ask one by one starve a long line", async () => {
    const gate = new Gate({ each: 1, all: 1 }), { began, work } = watch(); let more = true;
    const chatty = async (key: string) => { while (more) await gate.run(key, work(key, 1)); };
    const both = [chatty("a"), chatty("b")]; await wait(5);
    await Promise.all(Array.from({ length: 10 }, () => gate.run("long", work("long", 1))));
    more = false; await Promise.all(both);
    // Each of the ten waited for at most one of each of the others.
    const span = began.slice(began.indexOf("long"), began.lastIndexOf("long") + 1);
    expect(span.filter(key => key !== "long").length).toBeLessThanOrEqual(18);
    expect(left(gate)).toEqual(NOTHING);
  });
  it("keeps the order within one key", async () => {
    const gate = new Gate({ each: 1, all: 4 }), seen: number[] = [];
    await Promise.all(Array.from({ length: 20 }, (_, i) => gate.run("a", async () => { await wait(i % 3); seen.push(i); })));
    expect(seen).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });
});

describe("limits", () => {
  it("holds the one for each key and the one in all, and uses every place it has", async () => {
    const gate = new Gate({ each: 2, all: 5 }), { most, together, work } = watch();
    await Promise.all(["a", "b", "c", "d"].flatMap(key => Array.from({ length: 15 }, () => gate.run(key, work(key, 1 + Math.random() * 4)))));
    expect(together()).toBe(5); expect([...most.values()]).toEqual([2, 2, 2, 2]); expect(left(gate)).toEqual(NOTHING);
  });
  it("leaves places empty rather than give one key too many", async () => {
    const gate = new Gate({ each: 2, all: 10 }), { most, together, work } = watch();
    await Promise.all(Array.from({ length: 10 }, () => gate.run("a", work("a"))));
    expect([together(), most.get("a")]).toEqual([2, 2]);
  });
  it("turns away at once whoever finds the line of a key full, and goes on for the others", async () => {
    const gate = new Gate({ each: 1, all: 2, line: 2 }), { began, work } = watch(), inside = [1, 2, 3].map(() => gate.run("a", work("a", 20)));
    await expect(gate.run("a", work("a"))).rejects.toBeInstanceOf(Busy);
    // The first of the three is still at work.
    expect(began).toEqual(["a"]);
    await expect(gate.run("b", work("b"))).resolves.toBe("b");
    await expect(Promise.all(inside)).resolves.toEqual(["a", "a", "a"]);
    // The line is short again, so the next one waits.
    await expect(gate.run("a", work("a"))).resolves.toBe("a"); expect(left(gate)).toEqual(NOTHING);
  });
  it("counts the lines of all keys together as well", async () => {
    const gate = new Gate({ each: 1, all: 1, line: 5, lineAll: 3 }), { work } = watch(), inside = ["a", "a", "b", "c"].map(key => gate.run(key, work(key)));
    await expect(gate.run("d", work("d"))).rejects.toBeInstanceOf(Busy);
    await Promise.all(inside); expect(left(gate)).toEqual(NOTHING);
  });
});

describe("patience", () => {
  it("ends for whoever waited too long, who then no longer stands in the way", async () => {
    const gate = new Gate({ each: 1, all: 1, patience: 30 }), { began, work } = watch(), started = performance.now(); let done = false;
    const long = gate.run("a", work("a", 60)).then(() => { done = true; });
    await expect(gate.run("b", work("b"))).rejects.toBeInstanceOf(Busy);
    expect(performance.now() - started).toBeGreaterThan(25); expect(done).toBe(false);
    const later = gate.run("c", work("c"));
    // c came later and may still wait when a is done.
    await wait(10); await long; await expect(later).resolves.toBe("c");
    expect(began).toEqual(["a", "c"]); expect(left(gate)).toEqual(NOTHING);
  });
  it("is over once the work has begun, however long that takes", async () => {
    const gate = new Gate({ each: 1, all: 1, patience: 20 }), { work } = watch(), first = gate.run("a", work("a", 5)), second = gate.run("a", work("a", 60));
    await expect(Promise.all([first, second])).resolves.toEqual(["a", "a"]);
  });
});

describe("what goes wrong", () => {
  it("passes on an error of the work, and gives the place to the next one", async () => {
    const gate = new Gate({ each: 1, all: 1 }), { work } = watch();
    const failed = gate.run("a", async () => { await wait(5); throw new Error("no such table"); }), next = gate.run("a", work("a"));
    await expect(failed).rejects.toThrow("no such table"); await expect(next).resolves.toBe("a");
    // The same for work that fails before it has waited for anything.
    await expect(gate.run("a", () => { throw new Error("at once"); })).rejects.toThrow("at once");
    await expect(gate.run("a", work("a"))).resolves.toBe("a"); expect(left(gate)).toEqual(NOTHING);
  });
  it("is known by its digest, because the pages and the API each have a class of their own", () => {
    expect(isBusy(new Busy())).toBe(true); expect(isBusy(Object.assign(new Error("x"), { digest: "busy" }))).toBe(true);
    for (const other of [new Error("busy"), undefined, null, "busy", {}]) expect(isBusy(other)).toBe(false);
    expect(new Busy().message).toMatch(/Try again/);
  });
});

describe("memory", () => {
  it("keeps nothing of a key that is quiet, however many came by", async () => {
    const gate = new Gate({ each: 1, all: 10, line: 1, patience: 5 }), { work } = watch();
    await Promise.allSettled(Array.from({ length: 5_000 }, (_, i) => gate.run(`k${i % 2_500}`, work("x", 0))));
    expect(left(gate)).toEqual(NOTHING);
    // While somebody waits, the turns of quiet keys are remembered, but not without an end.
    const slow = new Gate({ each: 1, all: 2 }), held = [slow.run("a", work("a", 400)), slow.run("a", work("a", 0))];
    for (let i = 0; i < 12_000; i++) await slow.run(`k${i}`, async () => {});
    expect(left(slow)).toEqual({ lines: 1, rested: 10_000, running: 1, waiting: 1 });
    await Promise.all(held); expect(left(slow)).toEqual(NOTHING);
  });
});
