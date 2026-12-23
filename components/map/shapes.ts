import { MIDDLES, OUTLINES } from "./world.ts";

export type Point = [lon: number, lat: number];

const VALUE = new Map([..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"].map((letter, i) => [letter, i]));

/** Reads the rings that scripts/make-world.mjs wrote: steps in tenths of a degree, five bits to a letter. */
export function unpack(text: string): Point[][] {
  return text.split(" ").map(ring => {
    const steps: number[] = [], points: Point[] = [];
    let value = 0, shift = 0, lon = 0, lat = 0;
    for (const letter of ring) {
      const bits = VALUE.get(letter)!;
      value |= (bits & 31) << shift;
      if (bits & 32) { shift += 5; continue; }
      steps.push(value & 1 ? -(value + 1) / 2 : value / 2);
      value = shift = 0;
    }
    for (let i = 0; i < steps.length; i += 2) points.push([(lon += steps[i]) / 10, (lat += steps[i + 1]) / 10]);
    return points;
  });
}

let read: Map<string, Point[][]> | undefined;
/** Every country that has an outline. What lies beyond the date line has a longitude above 180. */
export const outlines = () => (read ??= new Map(Object.entries(OUTLINES).map(([code, text]) => [code, unpack(text)])));

/** Where a country is, for a dot or a label. Null for a code that is none. */
export const middleOf = (code: string): Point | null => (Object.hasOwn(MIDDLES, code) ? [MIDDLES[code][0] / 10, MIDDLES[code][1] / 10] : null);

/* ------------------------------------------------------------------ The flat map */

const RADIAN = Math.PI / 180, SHAPE = [1.340264, -.081106, .000893, .003796], M = Math.sqrt(3) / 2;
/** The Bering Strait is the edge, so that Russia is in one piece. The other two numbers fit all land into the width. */
const CENTRE = 11, SCALE = 200, MIDDLE = 498;
const height = (lat: number) => { const t = Math.asin(M * Math.sin(lat * RADIAN)), t2 = t * t, t6 = t2 ** 3; return t * (SHAPE[0] + SHAPE[1] * t2 + t6 * (SHAPE[2] + SHAPE[3] * t2)); };
/** From the north of Greenland to Cape Horn. Antarctica is left out, or it would take a quarter of the space. */
const TOP = height(84), BOTTOM = height(-57);
export const WIDTH = 1000, HEIGHT = Math.round((TOP - BOTTOM) * SCALE);

/** Equal Earth, a projection in which a country is as large as it really is. In others the far north looks like more than it is. */
export function flat([lon, lat]: Point, turned = lon - CENTRE): [x: number, y: number] {
  const t = Math.asin(M * Math.sin(lat * RADIAN)), t2 = t * t, t6 = t2 ** 3;
  return [MIDDLE + SCALE * turned * RADIAN * Math.cos(t) / (M * (SHAPE[0] + 3 * SHAPE[1] * t2 + t6 * (7 * SHAPE[2] + 9 * SHAPE[3] * t2))), (TOP - height(lat)) * SCALE];
}
/** A dot anywhere, also beyond the edge and in Antarctica: it then stands at the edge. */
export function dotAt([lon, lat]: Point): [x: number, y: number] {
  const [x, y] = flat([lon, Math.max(-57, Math.min(84, lat))], ((lon - CENTRE + 540) % 360 + 360) % 360 - 180);
  return [Math.max(4, Math.min(WIDTH - 4, x)), y];
}

export interface Shape { code: string; path: string; /** Left, top, right, bottom. */ box: [number, number, number, number]; middle: [number, number] }
let drawn: Shape[] | undefined;
/** The countries as paths for an SVG of WIDTH by HEIGHT. Worked out once, when a page first shows the map. */
export function shapes(): Shape[] {
  return (drawn ??= [...outlines()].filter(([code]) => code !== "AQ").map(([code, rings]) => {
    const box: Shape["box"] = [Infinity, Infinity, -Infinity, -Infinity];
    const path = rings.map(ring => {
      return `M${ring.map(point => {
        const [x, y] = flat(point);
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join("L")}Z`;
    }).join("");
    return { code, path, box, middle: dotAt(middleOf(code)!) };
  }));
}

/* ------------------------------------------------------------------ The globe */

/** A point on a ball with a radius of one. */
export type Spot = [x: number, y: number, z: number];
export function onBall([lon, lat]: Point): Spot { const across = Math.cos(lat * RADIAN); return [across * Math.cos(lon * RADIAN), across * Math.sin(lon * RADIAN), Math.sin(lat * RADIAN)]; }

/** How the ball is turned: the longitude and latitude that face the reader. */
export interface Turn { lon: number; lat: number }
/** Turns points so that the one that faces the reader lies in front. The answer goes to the right, up, and towards the reader. */
export function turner({ lon, lat }: Turn): (spot: Spot) => Spot {
  const a = lon * RADIAN, b = lat * RADIAN, cosA = Math.cos(a), sinA = Math.sin(a), cosB = Math.cos(b), sinB = Math.sin(b);
  return ([x, y, z]) => { const front = x * cosA + y * sinA; return [y * cosA - x * sinA, z * cosB - front * sinB, front * cosB + z * sinB]; };
}

/**
 * The part of a ring that can be seen, as points to the right and up. Where it goes behind the ball it follows the rim to
 * the place where it comes back, so that a country at the edge is filled up to the edge.
 */
export function inSight(ring: Spot[]): [number, number][] {
  const seen: [number, number][] = []; let left: [number, number] | null = null, first: [number, number] | null = null;
  const along = ([x, y]: [number, number], [u, v]: [number, number]) => {
    const from = Math.atan2(y, x); let way = Math.atan2(v, u) - from;
    if (way > Math.PI) way -= 2 * Math.PI; else if (way < -Math.PI) way += 2 * Math.PI;
    for (let i = 1, steps = Math.ceil(Math.abs(way) / .1); i < steps; i++) seen.push([Math.cos(from + (way * i) / steps), Math.sin(from + (way * i) / steps)]);
  };
  for (let i = 0; i < ring.length; i++) {
    const here = ring[i], next = ring[(i + 1) % ring.length];
    if (here[2] >= 0) seen.push([here[0], here[1]]);
    if (here[2] >= 0 === next[2] >= 0) continue;
    const part = here[2] / (here[2] - next[2]), x = here[0] + (next[0] - here[0]) * part, y = here[1] + (next[1] - here[1]) * part, size = Math.hypot(x, y) || 1, rim: [number, number] = [x / size, y / size];
    if (here[2] >= 0) { seen.push(rim); left = rim; }
    else { if (left) along(left, rim); else first = rim; seen.push(rim); }
  }
  // It began behind the ball: the last way out leads to the first way in.
  if (first && left) along(left, first);
  return seen;
}

/** The point under the pointer, as longitude and latitude. Null beside the ball. */
export function under(x: number, y: number, { lon, lat }: Turn): Point | null {
  const apart = x * x + y * y;
  if (apart > 1) return null;
  const z = Math.sqrt(1 - apart), b = lat * RADIAN, front = z * Math.cos(b) - y * Math.sin(b);
  return [((lon + Math.atan2(x, front) / RADIAN + 540) % 360 + 360) % 360 - 180, Math.asin(Math.max(-1, Math.min(1, y * Math.cos(b) + z * Math.sin(b)))) / RADIAN];
}
/** Whether a point lies in a country, by counting how often a line to the west crosses its outline. */
export function isIn([lon, lat]: Point, rings: Point[][]): boolean {
  let inside = false;
  for (const at of [lon, lon + 360]) for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x, y] = ring[i], [u, v] = ring[j];
    if (y > lat !== v > lat && at > x + ((u - x) * (lat - y)) / (v - y)) inside = !inside;
  }
  return inside;
}
