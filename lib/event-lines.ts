import { IN_ORDER, type Color } from "./colors.ts";

/** One event that can be drawn. `place` is its number in the order in which the events first came. */
export interface EventLine { name: string; title: string; color: Color | null; place: number; trend: number[] }
export const MOST_LINES = IN_ORDER.length, FIRST_LINES = 5;

/** What is drawn: what somebody ticked, as far as it stands in the list, or else the first five of it. The lines come in the order of the list. */
export const drawnOf = (lines: EventLine[], ticked: string[] | null): EventLine[] => (ticked ? lines.filter(({ name }) => ticked.includes(name)).slice(0, MOST_LINES) : lines.slice(0, FIRST_LINES));

/** A colour for each: its own, else the one of its place. Where that one is taken already, the next that is free, because two lines of one colour cannot be told apart. */
export function colorsOf(lines: EventLine[]): Map<string, Color> {
  const found = new Map<string, Color>(), taken = new Set<Color>();
  const give = (name: string, color: Color) => { found.set(name, color); taken.add(color); };
  for (const { name, color } of lines) if (color) give(name, color);
  for (const { name, place } of lines.filter(line => !line.color).sort((a, b) => a.place - b.place)) {
    const at = place % IN_ORDER.length;
    give(name, IN_ORDER.map((_, i) => IN_ORDER[(at + i) % IN_ORDER.length]).find(color => !taken.has(color)) ?? IN_ORDER[at]);
  }
  return found;
}
