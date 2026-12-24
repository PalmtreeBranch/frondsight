"use client";
import { useImperativeHandle, useMemo, useRef, type Ref } from "react";
import { Face } from "@/components/app/face";
import { count } from "@/lib/format.ts";
import type { Look } from "@/lib/visitor.ts";
import type { MapDot } from "./country-map";
import { onBall, type Spot } from "./shapes.ts";
import styles from "./map.module.css";

/** Somebody who can be seen on the globe. */
export interface Standing { /** Their visit. */ id: string; /** The dot at which they stand. */ at: string; look: Look; name: string; /** What they did last, in a few words. */ did?: string }
/** The globe calls this for each picture it draws, and everybody stands where their place has turned to. */
export interface Mover { move: (turned: (spot: Spot) => Spot, middle: number, radius: number) => void }

/** So many faces stand together, for the others there is a number. A face is `WIDE` across, and the next one covers part of it. */
const FACES = 3, WIDE = 28, STEP = 18, GROUPS = 40, HIGH = 22;
/** What stands at the rim is seen from the side, so there all would lie on top of each other. */
const RIM = .22;

export interface Group { dot: MapDot; people: Standing[]; /** Everybody there, also those who have no face here. */ n: number }
interface Placed extends Group { spot: Spot }
/** Whoever did something last comes first. Places that are too close to tell their faces apart are one group, at the place where something happened last. `radius` is that of the ball. */
export function groupsOf(dots: MapDot[], people: Standing[], radius: number): Group[] {
  const where = new Map(dots.map(dot => [dot.id, dot])), found: Placed[] = [], of = new Map<string, Placed | undefined>(), close = Math.cos(Math.min(1, (WIDE + 2 * STEP) / Math.max(1, radius)));
  for (const one of people) {
    if (!of.has(one.at)) {
      const dot = where.get(one.at), spot = dot && onBall([dot.lon, dot.lat]);
      let group = spot && found.find(other => other.spot[0] * spot[0] + other.spot[1] * spot[1] + other.spot[2] * spot[2] > close);
      if (dot && !group && found.length < GROUPS) found.push((group = { dot, people: [], n: 0, spot: spot! }));
      if (dot && group) group.n += dot.n;
      of.set(one.at, group);
    }
    of.get(one.at)?.people.push(one);
  }
  return found;
}

/** Everybody who is on the site, with a face, and what those who did something last did. The list next to the globe says the same, so nobody has it read out. */
export function Crowd({ ref, dots, people, radius, said, onPerson, onHover }: { ref: Ref<Mover>; dots: MapDot[]; people: Standing[]; radius: number; /** How many of them say what they did. */ said: number; onPerson?: (visit: string) => void; onHover: (tip: { group: Group; person: Standing } | null) => void }) {
  const groups = useMemo(() => groupsOf(dots, people, radius), [dots, people, radius]), nodes = useRef(new Map<string, HTMLElement>());
  useImperativeHandle(ref, () => ({
    move(turned, middle, radius) {
      const taken: [left: number, top: number, right: number, bottom: number][] = [], free = ([a, b, c, d]: (typeof taken)[number]) => !taken.some(([left, top, right, bottom]) => a < right && c > left && b < bottom && d > top);
      let told = 0;
      for (const { dot, people } of groups) {
        const node = nodes.current.get(dot.id), words = node?.lastElementChild as HTMLElement | null;
        if (!node || !words) continue;
        const [x, y, depth] = turned(onBall([dot.lon, dot.lat])), left = middle + x * radius, top = middle - y * radius, half = (WIDE + (Math.min(FACES, people.length) - 1) * STEP) / 2, own: (typeof taken)[number] = [left - half, top - WIDE / 2, left + half, top + WIDE / 2];
        const seen = depth > RIM && Math.abs(left - middle) < middle && Math.abs(top - middle) < middle && free(own);
        node.style.visibility = seen ? "visible" : "hidden";
        if (!seen) { words.dataset.shown = "no"; continue; }
        taken.push(own); node.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
        const wide = words.offsetWidth / 2, below: (typeof taken)[number] = [left - wide, top + WIDE / 2 + 1, left + wide, top + WIDE / 2 + HIGH], shown = !!words.textContent && told < said && left - wide > 0 && left + wide < 2 * middle && free(below);
        words.dataset.shown = shown ? "yes" : "no";
        if (shown) { taken.push(below); told++; }
      }
    },
  }), [groups, said]);
  return <div className={styles.crowd} aria-hidden="true">{groups.map(group => {
    const [first] = group.people, faces = group.people.slice(0, FACES);
    return <div key={group.dot.id} ref={node => { if (node) nodes.current.set(group.dot.id, node); else nodes.current.delete(group.dot.id); }} className={styles.group}>
      <div className={styles.faces}>{faces.map(person => {
        const over = { onPointerEnter: () => onHover({ group, person }), onPointerLeave: () => onHover(null) }, face = <Face look={person.look} size={WIDE} />;
        return onPerson ? <button key={person.id} type="button" tabIndex={-1} {...over} onClick={() => onPerson(person.id)}>{face}</button> : <span key={person.id}>{face}</span>;
      })}{group.n > faces.length && <b>+{count(group.n - faces.length)}</b>}</div>
      <span key={`${first.id} ${first.did}`} className={styles.did}>{first.did}</span>
    </div>;
  })}</div>;
}
