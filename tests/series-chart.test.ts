import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { apart, barPaths, gather, linePaths, scaleOf, together, type Mark, type SeriesPoint } from "../components/app/series-math.ts";
import { SeriesChart } from "../components/app/series-chart.tsx";
import { written } from "../components/app/written.ts";

const slots = (...values: (number | null)[][]): SeriesPoint[] => values.map((all, i) => ({ label: `${i + 1} Nov`, long: `Day ${i + 1}`, values: all }));
/** The corners of every bar in a path: from the first M to the last V. */
const tops = (path: string) => [...path.matchAll(/M([\d.-]+) ([\d.-]+)V([\d.-]+)(?:Q\S+ ([\d.-]+))?/g)].map(([, x, from, to, round]) => ({ x: +x, from: +from, to: +(round ?? to) }));

describe("the scale", () => {
  it("leaves as little empty as round numbers allow", () => {
    expect(scaleOf("lines", slots([95], [12]), [0], "count")).toMatchObject({ min: 0, max: 100 });
    expect(scaleOf("bars", slots([900, -180], [400, 0]), [0, 1], "money")).toMatchObject({ min: -250, max: 1000 });
  });
  it("counts what stands on each other together, and only what is shown", () => {
    const points = slots([60, 50, -20, -10]);
    expect(scaleOf("bars", points, [0, 1, 2, 3], "count").max).toBeGreaterThanOrEqual(110); expect(scaleOf("bars", points, [0, 1, 2, 3], "count").min).toBeLessThanOrEqual(-30);
    expect(scaleOf("bars", points, [1], "count")).toMatchObject({ min: 0 }); expect(scaleOf("bars", points, [1], "count").max).toBeLessThan(80);
  });
  it("has room for the time before, and begins at nothing for bars that show a share", () => {
    expect(scaleOf("lines", [{ ...slots([10])[0], before: [90] }], [0], "count").max).toBeGreaterThanOrEqual(90);
    expect(scaleOf("bars", slots([.9], [.8]), [0], "percent").min).toBe(0);
  });
  it("reaches up to a line across, and shows a line far below it as what it is", () => {
    expect(scaleOf("lines", slots([10], [40]), [0], "count", 100)).toMatchObject({ min: 0, max: 100 }); expect(scaleOf("lines", slots([10], [400]), [0], "count", 100)).toEqual(scaleOf("lines", slots([10], [400]), [0], "count"));
  });
  it("is empty when there is nothing", () => { expect(scaleOf("lines", slots([0]), [0], "count", 100).ticks).toEqual([0]); expect(scaleOf("lines", slots([null], [0]), [0], "money").ticks).toEqual([0]); expect(scaleOf("bars", [], [], "count").ticks).toEqual([0]); });
});

describe("lines", () => {
  const x = (i: number) => i * 10, y = (value: number) => 100 - value;
  it("stop where nothing is known, and a lonely point stays a point", () => {
    const { done, open, alone } = linePaths([10, 20, null, 30, null, 5, 6, 7], x, y);
    expect(done.match(/M/g)).toHaveLength(2); expect(open).toBe(""); expect(alone).toEqual([[30, 70]]); expect(done).toContain("M0.0 90.0"); expect(done).toContain("70.0 93.0");
  });
  it("go on from the last settled point, and are never drawn twice", () => {
    const { done, open } = linePaths([1, 2, 3, 4], x, y, 3);
    expect(done).toMatch(/20\.0 97\.0$/); expect(open).toMatch(/^M20\.0 97\.0 C.*30\.0 96\.0$/);
    expect(linePaths([1, 2, 3], x, y, 0)).toMatchObject({ done: "" }); expect(linePaths([1, 2, 3], x, y, 0).open).toMatch(/^M0\.0 99\.0/);
    // Only the first point is settled: there is no line to it yet.
    expect(linePaths([1, 2, 3], x, y, 1)).toMatchObject({ done: "", open: expect.stringMatching(/^M0\.0 99\.0/) });
  });
});

describe("bars", () => {
  const scale = { min: -100, max: 100, ticks: [] }, box = { width: 100, height: 200 };
  it("stand on each other with a gap, hang down below nothing, and keep the order", () => {
    const { parts } = barPaths(slots([50, 30, -40, -20]), [0, 1, 2, 3], scale, box);
    expect(parts.map(part => tops(part.done)[0])).toEqual([{ x: 38, from: 100, to: 50 }, { x: 38, from: 48, to: 20 }, { x: 38, from: 100, to: 140 }, { x: 38, from: 142, to: 160 }]);
  });
  it("are 24 pixels wide at most, and never wider than their room", () => {
    expect(barPaths(slots([1], [1]), [0], scale, { width: 600, height: 200 }).wide).toBe(24);
    const { wide, parts } = barPaths(slots(...Array.from({ length: 50 }, () => [1])), [0], scale, box); expect(wide).toBeLessThan(2); expect(tops(parts[0].done)).toHaveLength(50);
  });
  it("draw next to nothing as something, and nothing as nothing", () => {
    const { parts } = barPaths(slots([.001, 0, null]), [0, 1, 2], scale, box);
    expect(tops(parts[0].done)[0]).toMatchObject({ from: 100, to: 98.5 }); expect(parts[1].done + parts[2].done).toBe("");
  });
  it("mark what all of it was before, as far as it is shown", () => {
    const points = [{ ...slots([10, 10])[0], before: [40, 20] }];
    expect(barPaths(points, [0, 1], scale, box).before).toBe("M37.0 40.0H63.0"); expect(barPaths(points, [1], scale, box).before).toBe("M37.0 80.0H63.0"); expect(together([null, null], [0, 1])).toBeNull();
  });
  it("tell apart what is not over yet", () => { const { parts } = barPaths(slots([10], [20]), [0], scale, box, 1); expect([tops(parts[0].done).length, tops(parts[0].open).length]).toEqual([1, 1]); });
});

describe("names and marks", () => {
  it("move names apart only as far as they must, and never out of the picture", () => {
    expect(apart([10, 100, 50], 15, 200)).toEqual([10, 100, 50]);
    expect(apart([100, 102, 99], 15, 200)).toEqual([114, 129, 99]);
    const low = apart([198, 199, 200], 15, 200); expect(low).toEqual([170, 185, 200]);
  });
  const mark = (at: number, kind: Mark["kind"], count = 1): Mark => ({ at, kind, count, lines: [`${kind} ${at}`] });
  it("bring neighbours together where they have no room, and take the shape of the most", () => {
    const some = [mark(9, "release", 4), mark(3, "note"), mark(10, "mention", 2)];
    expect(gather(some, at => at * 30)).toHaveLength(3);
    expect(gather(some, at => at * 9)).toEqual([{ from: 3, to: 3, left: 27, kind: "note", count: 1, lines: ["note 3"], mixed: false }, { from: 9, to: 10, left: 85.5, kind: "release", count: 6, lines: ["release 9", "mention 10"], mixed: true }]);
    const crowd = gather(Array.from({ length: 365 }, (_, i) => mark(i, "note")), at => at * 3);
    expect(crowd.reduce((all, group) => all + group.count, 0)).toBe(365); for (let i = 1; i < crowd.length; i++) expect(crowd[i].left - crowd[i - 1].left).toBeGreaterThanOrEqual(22);
  });
});

describe("the chart as a page", () => {
  const props = { label: "Revenue", unit: "money" as const, currency: "EUR", series: [{ key: "new", name: "New" }, { key: "back", name: "Refunds", color: "red" as const }], points: slots([100, 0], [250, -50]) };
  it("has a name, a way to hear it, its parts as buttons, and one scale", () => {
    const html = renderToStaticMarkup(createElement(SeriesChart, { kind: "bars", total: "Revenue", openFrom: 1, ...props }));
    expect(html).toContain('role="img"'); expect(html).toContain("Revenue over time. The arrow keys read out one point after the other."); expect(html.match(/aria-pressed="true"/g)).toHaveLength(2); expect(html).toContain("var(--color-red)"); expect(html).not.toContain("Enter opens it");
  });
  it("is a table as well, with what nobody knows as a dash and never as nothing", () => {
    const html = renderToStaticMarkup(createElement(SeriesChart, { kind: "lines", table: true, ...props, points: slots([1, null], [2, 0]) }));
    expect(html).toContain("<th scope=\"col\">When</th>"); expect(html.match(/<tr/g)).toHaveLength(3); expect(html).toContain("–"); expect(html).toContain("EUR 0"); expect(html).not.toContain('role="img"');
  });
  it("draws a line across with its name, says it to whoever hears the chart, and leaves it out where nothing is drawn", () => {
    const more = { label: "Events in March", unit: "count" as const, series: [{ key: "sum", name: "Since the 1st" }], limit: { value: 500_000, text: "Your plan: 500,000" } }, html = renderToStaticMarkup(createElement(SeriesChart, { kind: "lines", ...more, points: slots([100_000], [250_000]) }));
    expect(html).toContain("Events in March over time. Your plan: 500,000. The arrow keys read out one point after the other."); expect(html).toMatch(/style="top:0%" aria-hidden="true"><span>Your plan: 500,000<\/span>/);
    expect(renderToStaticMarkup(createElement(SeriesChart, { kind: "lines", ...more, points: slots([0], [0]) }))).not.toContain("<span>Your plan: 500,000</span>");
  });
  it("tells what is there, what is not over yet and what is only expected, with another number beside each", () => {
    const html = renderToStaticMarkup(createElement(SeriesChart, { kind: "lines", table: true, label: "Events", unit: "count", series: [{ key: "sum", name: "Since the 1st" }], points: slots([10], [25], [40]), openFrom: 1, expectedFrom: 2, aside: { name: "That day", values: [10, 15, null] } }));
    expect(html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")).toContain("|When|Since the 1st|That day|Day 1|10|10|Day 2, not over yet|25|15|Day 3, expected|40|–|");
  });
  it("says so when there is nothing", () => { expect(renderToStaticMarkup(createElement(SeriesChart, { kind: "bars", ...props, points: slots([0, 0]) }))).toContain("Nothing in this period"); });
  it("writes each unit as people read it", () => {
    expect(["count", "number", "percent", "seconds"].map(unit => written(unit as "count").format(unit === "percent" ? .0312 : 90.25))).toEqual(["90", "90.25", "3.1%", "1m 30s"]);
    expect(written("money", "SEK").format(12.5)).toMatch(/^SEK\s12\.50$/); expect(written("percent").axis(.025)).toBe("2.5%");
  });
});
