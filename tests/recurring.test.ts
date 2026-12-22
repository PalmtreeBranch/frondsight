import { describe, expect, it } from "vitest";
import { average, figuresOf, lifetime, lossRate, MONTH, movesOf, pointsOf, splitLines, stretches, total, withoutShort, type Line } from "../lib/query/recurring-math.ts";

const DAY = 86_400_000, day = (n: number, hour = 12) => Date.UTC(2026, 0, 1 + n, hour), sameDay = (a: number, b: number) => Math.floor(a / DAY) === Math.floor(b / DAY);
const line = (id: string, payer: string, ...worth: [at: number, monthly: number, plan?: string][]): Line => ({ id, payer, worth: worth.map(([at, monthly, plan]) => ({ at, monthly, plan: plan ?? null })) });
const kinds = (lines: Line[]) => Object.fromEntries([...movesOf(lines, sameDay)].map(([payer, moves]) => [payer, moves.map(move => `${move.kind} ${move.before}>${move.after}`)]));

describe("what changed for a customer", () => {
  it("tells new, upgraded, downgraded, lost and came back apart", () => {
    expect(kinds([line("s", "a", [day(0), 49], [day(10), 129], [day(20), 99], [day(30), 0], [day(60), 49])])).toEqual({ a: ["new 0>49", "upgraded 49>129", "downgraded 129>99", "lost 99>0", "returned 0>49"] });
  });
  it("counts a second location as an upgrade, and closing one as a downgrade", () => {
    expect(kinds([line("one", "a", [day(0), 100]), line("two", "a", [day(5), 100], [day(40), 0])])).toEqual({ a: ["new 0>100", "upgraded 100>200", "downgraded 200>100"] });
  });
  it("does not take a swap within one day for a loss and a new customer", () => {
    expect(kinds([line("old", "a", [day(0), 49], [day(30, 9), 0]), line("new", "a", [day(30, 15), 129])])).toEqual({ a: ["new 0>49", "upgraded 49>129"] });
    expect(kinds([line("old", "a", [day(0), 49], [day(30, 9), 0]), line("new", "a", [day(30, 15), 49])])).toEqual({ a: ["new 0>49"] });
  });
  it("says nothing about a day that ends where it began, a free plan or a trial", () => {
    expect(kinds([line("s", "a", [day(3, 8), 49], [day(3, 9), 0]), line("free", "b", [day(0), 0]), line("trial", "c", [day(0), 0], [day(14), 49])])).toEqual({ c: ["new 0>49"] });
  });
  it("names the plan that was left and the one that came", () => {
    const [moves] = movesOf([line("s", "a", [day(0), 49, "Starter"], [day(9), 129, "Pro"], [day(20), 0, "Pro"])], sameDay).values();
    expect(moves.map(({ from, to }) => [from, to])).toEqual([[null, "Starter"], ["Starter", "Pro"], ["Pro", null]]);
  });
  it("adds amounts with decimals up to exactly nothing", () => {
    expect(kinds([line("x", "a", [day(0), .1], [day(9), 0]), line("y", "a", [day(1), .2], [day(9), 0]), line("z", "a", [day(2), 33.3333], [day(9), 0])]).a.at(-1)).toBe("lost 33.6333>0");
  });
});

describe("a period", () => {
  const all = movesOf([
    line("a", "a", [day(-90), 100]), line("b", "b", [day(-60), 100], [day(10), 0]), line("c", "c", [day(-60), 100], [day(5), 150]), line("d", "d", [day(-60), 100], [day(5), 40]), line("e", "e", [day(20), 100]), line("f", "f", [day(-90), 100], [day(-30), 0], [day(25), 60]), line("g", "g", [day(31), 500]),
  ], sameDay), from = Date.UTC(2026, 0, 1), to = Date.UTC(2026, 0, 31), sum = total(all.values(), from, to);
  it("adds up: what there was, and everything that changed, is what there is", () => {
    expect(sum).toMatchObject({ opening: 400, openingPayers: 4, closing: 450, payers: 5, moves: { new: { payers: 1, monthly: 100 }, returned: { payers: 1, monthly: 60 }, upgraded: { payers: 1, monthly: 50 }, downgraded: { payers: 1, monthly: -60 }, lost: { payers: 1, monthly: -100 } } });
    expect(Object.values(sum.moves).reduce((all, move) => all + move.monthly, sum.opening)).toBe(sum.closing);
    expect(sum.openingPayers + sum.moves.new.payers + sum.moves.returned.payers - sum.moves.lost.payers).toBe(sum.payers);
  });
  it("says how much of the revenue at the beginning is still there, without new customers", () => {
    expect([sum.kept, sum.grown]).toEqual([100 + 100 + 40, 100 + 150 + 40]);
  });
  it("draws the same numbers over time", () => {
    const slots = Array.from({ length: 30 }, (_, i) => ({ at: `day ${i}`, start: from + i * DAY })), points = pointsOf(all.values(), slots, from, to);
    expect(points[0]).toMatchObject({ monthly: 400, payers: 4 });
    expect(points.at(-1)).toMatchObject({ monthly: sum.closing, payers: sum.payers });
    expect(points[5].moves).toEqual({ new: 0, returned: 0, upgraded: 50, downgraded: -60, lost: 0 });
    expect(points.reduce((all, point) => all + point.moves.lost, 0)).toBe(sum.moves.lost.monthly);
  });
  it("counts a change at the first moment of a period in, and one at its end not", () => {
    const moves = movesOf([line("s", "a", [from, 10], [to, 0])], sameDay).get("a")!;
    expect(figuresOf(moves, from, to)).toMatchObject({ opening: 0, closing: 10, moves: { new: { payers: 1 }, lost: { payers: 0 } } });
    expect(figuresOf(moves, to, to + DAY)).toMatchObject({ opening: 10, closing: 0, moves: { new: { payers: 0 }, lost: { payers: 1 } } });
  });
});

describe("rates", () => {
  const customers = (count: number, leave: number, after: number) => movesOf(Array.from({ length: count }, (_, i) => line(`s${i}`, `p${i}`, [day(-400), 50], ...(i < leave ? [[day(after), 0] as [number, number]] : []))), sameDay);
  it("reads the same for a month and for a year", () => {
    const month = total(customers(100, 5, 15).values(), day(0), day(0) + MONTH), all = movesOf(Array.from({ length: 100 }, (_, i) => line(`s${i}`, `p${i}`, [day(-400), 50], ...(i < 60 ? [[day(0) + Math.floor(i / 5) * MONTH + 15 * DAY, 0] as [number, number]] : []))), sameDay), year = total(all.values(), day(0), day(0) + 12 * MONTH);
    expect(lossRate(month)).toBeCloseTo(.0513, 3);
    expect(lossRate(year)).toBeCloseTo(60 / (100 * 12 - 60 * 6.5), 1);
  });
  it("says what a customer brings before leaving only when enough have left", () => {
    expect(lifetime(total(customers(100, 4, 15).values(), day(0), day(30)))).toBeNull();
    const figures = total(customers(100, 5, 15).values(), day(0), day(0) + MONTH), life = lifetime(figures)!;
    expect(life.value).toBeCloseTo(50 / lossRate(figures)!, 5); expect(life.months).toBeCloseTo(19.5, 1);
  });
  it("has no answer without customers", () => {
    const none = total([], day(0), day(30));
    expect([lossRate(none), average(none), lifetime(none)]).toEqual([null, null, null]);
  });
});

describe("mistakes", () => {
  const lines = [line("wrong", "a", [day(0), 49], [day(1), 0]), line("right", "a", [day(4), 129]), line("short", "b", [day(0), 49], [day(13), 0]), line("real", "c", [day(0), 49], [day(15), 0]), line("swap", "d", [day(0), 49], [day(2, 9), 0]), line("after", "d", [day(2, 10), 49])];
  it("leaves out who stopped within the days that were chosen, and only those", () => {
    expect(kinds(withoutShort(lines, 0, sameDay).lines).a).toEqual(["new 0>49", "lost 49>0", "returned 0>129"]);
    const { lines: rest, short } = withoutShort(lines, 14, sameDay);
    expect(short).toEqual([[day(0), day(1)], [day(0), day(13)]]);
    expect(kinds(rest)).toEqual({ a: ["new 0>129"], c: ["new 0>49", "lost 49>0"], d: ["new 0>49"] });
  });
  it("knows how long everybody paid who has stopped", () => {
    const all = movesOf(lines, sameDay);
    expect([...all.values()].flatMap(moves => stretches(moves).map(([from, to]) => Math.round((to - from) / DAY)))).toEqual([1, 13, 15]);
  });
});

describe("split by plan", () => {
  const lines = [line("s", "a", [day(-40), 49, "Starter"], [day(5), 129, "Pro"]), line("t", "b", [day(-40), 49, "Starter"], [day(9), 0, "Starter"]), line("u", "c", [day(-40), 129, "Pro"]), line("v", "c", [day(3), 49, "Starter"])], moves = movesOf(lines, sameDay), from = day(0), to = day(30);
  const rows = splitLines(lines, moves, (_, plan) => plan ?? "", from, to, sameDay);
  it("gives every plan what it is worth now, and tells each change once", () => {
    expect(rows.get("Pro")).toMatchObject({ closing: 258, payers: 2, opening: 129, moves: { upgraded: { payers: 1, monthly: 80 }, lost: { payers: 0 } } });
    expect(rows.get("Starter")).toMatchObject({ closing: 49, payers: 1, opening: 98, moves: { upgraded: { payers: 1, monthly: 49 }, lost: { payers: 1, monthly: -49 } } });
  });
  it("adds up to the whole", () => {
    const sum = total(moves.values(), from, to), parts = [...rows.values()];
    expect(parts.reduce((all, row) => all + row.closing, 0)).toBe(sum.closing);
    for (const kind of ["new", "returned", "upgraded", "downgraded", "lost"] as const) expect(parts.reduce((all, row) => all + row.moves[kind].monthly, 0)).toBe(sum.moves[kind].monthly);
  });
});
