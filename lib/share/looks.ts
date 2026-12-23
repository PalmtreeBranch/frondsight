import { COLORS, isColor, type Color } from "../colors.ts";

/** What a widget can look like. Nothing here reaches the database, so the form in the browser uses it as well. */
export const LOOKS = {
  live: { label: "Who is here now", hint: "A dot, and how many people are on your site.", most: 0 },
  minutes: { label: "The last 30 minutes", hint: "How many visitors came, with a bar for each minute.", most: 0 },
  week: { label: "The last 7 days", hint: "Up to three figures in a small list.", most: 3 },
  chart: { label: "The last 30 days", hint: "One figure, with a bar for each day.", most: 1 },
} as const;
export type Look = keyof typeof LOOKS;
export const SIZES = { "13": "Small", "16": "Medium", "20": "Large", "28": "Very large" } as const;
export const THEMES = { auto: "As the visitor's device", light: "Light", dark: "Dark" } as const;
export type Theme = keyof typeof THEMES;

export interface Wish { look: Look; figures: string[]; /** One of the eight, or one's own such as #1F7A4D. */ color: string; theme: Theme; size: number; round: boolean }
/** A figure that a widget can show. Who pays, and how much, is marked, because strangers will read it. */
export interface Choice { key: string; label: string; money: boolean }

const has = (names: object, value: unknown) => typeof value === "string" && Object.hasOwn(names, value);
/** Reads what somebody chose. Throws a sentence that can be shown. */
export function readWish(given: Partial<Record<keyof Wish, unknown>> | null | undefined, choices: Choice[]): Wish {
  if (!has(LOOKS, given?.look)) throw new Error("Choose what the widget shows.");
  const look = given!.look as Look, { most } = LOOKS[look], wanted = Array.isArray(given!.figures) ? given!.figures : [];
  const figures = most ? choices.filter(({ key }) => wanted.includes(key)).map(({ key }) => key) : [];
  if (most && !figures.length) throw new Error(most > 1 ? "Choose at least one figure." : "Choose the figure for the chart.");
  if (figures.length > most) throw new Error(`Choose ${most} figures at most.`);
  if (!isColor(given!.color) && !/^#[0-9a-f]{6}$/i.test(String(given!.color))) throw new Error("Write a colour like #1F7A4D.");
  if (!has(THEMES, given!.theme) || !Object.hasOwn(SIZES, String(given!.size))) throw new Error("Choose a size and a theme.");
  return { look, figures, color: String(given!.color), theme: given!.theme as Theme, size: Number(given!.size), round: given!.round !== false };
}

/** How many pixels it takes, so that nothing inside has to scroll. */
export function roomOf({ look, figures, size }: Pick<Wish, "look" | "figures" | "size">): { width: number; height: number } {
  const [width, height] = look === "live" ? [16, 2.9] : look === "week" ? [18, 4 + 1.7 * figures.length] : [22, 8.6];
  return { width: Math.round(width * size), height: Math.ceil(height * size) };
}
const attribute = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
/** The one line for somebody's own page. Without `color-scheme` a dark page would get a white box around the round corners. */
export function codeOf(origin: string, id: string, wish: Wish, site: string): string {
  const { width, height } = roomOf(wish);
  return `<iframe src="${origin}/widget/${id}" title="${attribute(`${site}: ${LOOKS[wish.look].label.toLowerCase()}`)}" width="${width}" height="${height}" style="border:0;max-width:100%;color-scheme:normal" loading="lazy"></iframe>`;
}
// The same as in app/theme.css, for light and for dark. A widget loads nothing, so it has to bring its colours along.
const PAINTS: Record<Color, [string, string]> = { blue: ["#257de0", "#338ced"], orange: ["#f47230", "#e76624"], teal: ["#00b894", "#00a888"], yellow: ["#f2a600", "#d28e05"], pink: ["#ee7fac", "#e24d8b"], green: ["#008a17", "#0aac23"], purple: ["#6a4ce2", "#9887ef"], red: ["#ec4647", "#eb6263"] };
export const paintsOf = (color: string): [string, string] => (isColor(color) ? PAINTS[color] : [color, color]);
export const COLOR_NAMES = { ...COLORS, own: "A colour of your own" } as const;
