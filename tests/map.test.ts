import { describe, expect, it } from "vitest";
import { HEIGHT, WIDTH, dotAt, flat, inSight, isIn, middleOf, onBall, outlines, shapes, turner, under, unpack, type Point, type Spot } from "@/components/map/shapes.ts";
import { MIDDLES } from "@/components/map/world.ts";
import { LOOKS, visitorLook, visitorName } from "@/lib/visitor.ts";

const shapeOf = (code: string) => outlines().get(code)!;
/** The same row of numbers in every run. */
const numbers = (seed: number) => () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) / 2 ** 24; };

describe("the outlines", () => {
  it("unpacks steps in both directions, and numbers that need several letters", () => {
    // 1800 is written as 3600, so in letters of five bits: 16 and more follows, 16 and more follows, 3.
    expect(unpack("mm3mm3 11")).toEqual([[[180, 180]], [[-.1, -.1]]]);
    expect(unpack("2120")).toEqual([[[.1, -.1], [.2, -.1]]]);
  });
  it("puts places into the right countries", () => {
    const places: [string, number, number][] = [["SE", 18.1, 59.6], ["US", -100, 40], ["US", -150, 65], ["NZ", 176, -38.5], ["LS", 28.2, -29.5], ["ZA", 25, -29], ["GF", -53, 4], ["FR", 2.4, 47], ["RU", 38, 56], ["RU", -175, 67], ["AQ", 0, -80]];
    for (const [code, lon, lat] of places) expect([...outlines()].filter(([, rings]) => isIn([lon, lat], rings)).map(([other]) => other), `${lon}, ${lat}`).toEqual([code]);
  });
  it("draws four places as the United Nations see them", () => {
    for (const [code, lon, lat] of [["UA", 34.2, 45.3], ["CY", 33.5, 35.25], ["SO", 45, 9.5], ["EH", -13, 24.6]] as const) expect(isIn([lon, lat], shapeOf(code)), code).toBe(true);
    expect(isIn([34.2, 45.3], shapeOf("RU"))).toBe(false); expect(isIn([-13, 24.6], shapeOf("MA"))).toBe(false);
  });
  it("has a point for every country, and it lies inside the outline", () => {
    const codes = Array.from({ length: 676 }, (_, i) => String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26))), names = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
    // What Intl knows besides countries: regions of the world, countries that are gone, and test codes.
    const none = new Set(["AC", "AN", "BU", "CP", "CQ", "CS", "DD", "DG", "DY", "EA", "EU", "EZ", "FX", "HV", "IC", "NH", "NT", "PC", "PZ", "QO", "RH", "SU", "TA", "TP", "UK", "UM", "UN", "VD", "XA", "XB", "YD", "YU", "ZR", "ZZ", "FQ", "JT", "MI", "NQ", "PU", "PY".slice(0, 0), "WK", "CT"]);
    expect(codes.filter(code => names.of(code) && !none.has(code) && !middleOf(code))).toEqual([]);
    // Two islands with the point between them, a coast with an island far away, and one that is too small for its rounded outline.
    expect([...outlines()].filter(([code, rings]) => !isIn(middleOf(code)!, rings)).map(([code]) => code).sort()).toEqual(["GQ", "NZ", "TT"]);
    expect(middleOf("constructor")).toBeNull(); expect(middleOf("")).toBeNull();
  });
  it("leaves no country cut in two at the date line", () => {
    for (const [code, rings] of outlines()) if (code !== "AQ") for (const ring of rings) expect(ring.filter(([lon], i) => Math.abs(lon) === 180 && Math.abs(ring[(i + 1) % ring.length][0]) === 180).length, code).toBe(0);
    expect(shapeOf("RU").some(ring => ring.some(([lon]) => lon > 185))).toBe(true);
  });
});

describe("the flat map", () => {
  it("keeps the size of a country true, wherever it lies", () => {
    const area = (lat: number) => { const [a, b, c, d] = ([[20, lat], [21, lat], [21, lat + 1], [20, lat + 1]] as Point[]).map(point => flat(point)); return Math.abs((a[0] - c[0]) * (b[1] - d[1]) - (b[0] - d[0]) * (a[1] - c[1])) / 2; };
    const true_ = (lat: number) => Math.sin(((lat + 1) * Math.PI) / 180) - Math.sin((lat * Math.PI) / 180);
    for (const lat of [20, 45, 60, 75]) expect(area(lat) / area(0)).toBeCloseTo(true_(lat) / true_(0), 2);
  });
  it("fits into its frame, with every dot inside", () => {
    for (const { code, box } of shapes()) { expect(box[0], code).toBeGreaterThanOrEqual(0); expect(box[1], code).toBeGreaterThanOrEqual(0); expect(box[2], code).toBeLessThanOrEqual(WIDTH); expect(box[3], code).toBeLessThanOrEqual(HEIGHT); }
    for (const code of Object.keys(MIDDLES)) { const [x, y] = dotAt(middleOf(code)!); expect(x >= 4 && x <= WIDTH - 4 && y >= 0 && y <= HEIGHT, `${code} ${x} ${y}`).toBe(true); }
    expect(shapes().find(shape => shape.code === "AQ")).toBeUndefined();
  });
  it("draws Russia in one piece, and nothing across the whole map", () => {
    const wide = (code: string) => { const { box } = shapes().find(shape => shape.code === code)!; return box[2] - box[0]; };
    expect(wide("RU")).toBeLessThan(400); expect(wide("FJ")).toBeLessThan(12);
    for (const { path, code } of shapes()) for (const ring of path.split("Z")) { const xs = [...ring.matchAll(/(-?[\d.]+),/g)].map(match => Number(match[1])); for (let i = 1; i < xs.length; i++) expect(Math.abs(xs[i] - xs[i - 1]), code).toBeLessThan(90); }
  });
});

describe("the globe", () => {
  const next = numbers(7), turns = Array.from({ length: 16 }, () => ({ lon: next() * 720 - 360, lat: next() * 160 - 80 }));
  const within = ([x, y]: [number, number], ring: [number, number][]) => { let inside = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [a, b] = ring[i], [c, d] = ring[j]; if (b > y !== d > y && x < a + ((c - a) * (y - b)) / (d - b)) inside = !inside; } return inside; };

  it("shows what faces the reader in the middle, east to the right and north up", () => {
    const turned = turner({ lon: 18, lat: 59 }), close = (spot: Spot, to: number[]) => to.forEach((value, i) => expect(spot[i]).toBeCloseTo(value, 5));
    close(turned(onBall([18, 59])), [0, 0, 1]); expect(turned(onBall([28, 59]))[0]).toBeGreaterThan(.05); expect(turned(onBall([18, 69]))[1]).toBeGreaterThan(.1); expect(turned(onBall([-162, -59]))[2]).toBeCloseTo(-1, 5);
  });
  it("finds the place under the pointer again", () => {
    for (const turn of turns) for (let i = 0; i < 20; i++) {
      const spot = onBall([next() * 360 - 180, next() * 170 - 85]), [x, y, depth] = turner(turn)(spot);
      if (depth < .05) continue;
      onBall(under(x, y, turn)!).forEach((value, at) => expect(value).toBeCloseTo(spot[at], 4));
    }
    expect(under(.8, .8, { lon: 0, lat: 0 })).toBeNull();
  });
  it("fills each country where it is, and only there, however the ball is turned", () => {
    // Drawn rings against a plain count on the outlines. They may differ within a hair of a border, because one draws straight lines and the other parallels.
    let asked = 0, wrong = 0;
    for (const turn of turns) {
      const turned = turner(turn), drawn = [...outlines()].map(([code, rings]) => ({ code, rings: rings.map(ring => inSight(ring.map(point => turned(onBall(point))))) }));
      for (let i = 0; i < 60; i++) {
        const angle = next() * 2 * Math.PI, away = Math.sqrt(next()) * .995, x = Math.cos(angle) * away, y = Math.sin(angle) * away, place = under(x, y, turn)!;
        const filled = drawn.filter(({ rings }) => rings.filter(ring => within([x, y], ring)).length % 2 === 1).map(({ code }) => code), real = [...outlines()].filter(([code, rings]) => (code === "AQ" ? place[1] < -84.7 || isIn(place, rings) : isIn(place, rings))).map(([code]) => code);
        asked++; if (filled.join() !== real.join()) wrong++;
      }
    }
    expect(asked).toBe(960); expect(wrong / asked).toBeLessThan(.02);
  });
  it("fills a large country at the edge up to the rim, wherever its outline begins", () => {
    // Everything within 60 degrees of a place on the equator, seen from a quarter round the ball: half of it is behind.
    const round = Array.from({ length: 360 }, (_, i): Spot => { const angle = (i * Math.PI) / 180, away = Math.PI / 3; return [Math.cos(away), Math.sin(away) * Math.cos(angle), Math.sin(away) * Math.sin(angle)]; });
    const area = (ring: [number, number][]) => Math.abs(ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return sum + x * v - u * y; }, 0)) / 2;
    // Its border is then seen from the side, as a straight line half way to the rim. What lies between the two is a segment of the disc.
    const segment = Math.PI / 3 - Math.sin(Math.PI / 3) * Math.cos(Math.PI / 3);
    for (const start of [0, 45, 90, 180, 270, 300]) for (const back of [false, true]) {
      const ring = [...round.slice(start), ...round.slice(0, start)].map(turner({ lon: 90, lat: 0 }));
      expect(area(inSight(back ? ring.reverse() : ring)), `from ${start}`).toBeCloseTo(segment, 2);
    }
  });
  it("draws nothing outside the ball, and nothing of what is behind it", () => {
    for (const turn of turns) { const turned = turner(turn); for (const rings of outlines().values()) for (const ring of rings) for (const [x, y] of inSight(ring.map(point => turned(onBall(point))))) expect(Math.hypot(x, y)).toBeLessThan(1.0001); }
    expect(inSight(shapeOf("AU")[0].map(point => turner({ lon: -46, lat: 25 })(onBall(point))))).toEqual([]);
  });
});

describe("made-up names", () => {
  it("are the same for the same id, differ between ids and read well", () => {
    expect(visitorName("d1")).toBe(visitorName("d1")); expect(visitorLook("d1")).toEqual(visitorLook("d1"));
    const names = Array.from({ length: 300 }, (_, i) => visitorName(`d${i}`));
    expect(new Set(names).size).toBeGreaterThan(290);
    for (const name of names) expect(name).toMatch(/^[A-Z][a-z]+ [a-z]+( [a-z]+)?$/);
  });
  it("use every face, and a violet one is violet", () => {
    const looks = Array.from({ length: 2_000 }, (_, i) => ({ look: visitorLook(`p${i}`), name: visitorName(`p${i}`) }));
    for (const [part, of] of Object.entries(LOOKS)) expect([...new Set(looks.map(({ look }) => look[part as keyof typeof LOOKS]))].sort()).toEqual(Array.from({ length: of }, (_, i) => i));
    const violet = looks.filter(({ name }) => /^(Violet|Lilac|Indigo) /.test(name));
    expect(violet.length).toBeGreaterThan(20); for (const { look } of violet) expect(look.hue).toBe(6);
  });
});
