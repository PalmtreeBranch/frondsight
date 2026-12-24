import { COLORS, isColor, type Color } from "../colors.ts";

/** What a widget can look like. Nothing here reaches the database, so the form in the browser uses it as well. */
export const LOOKS = {
  live: { label: "Who is here now", hint: "A dot, and how many people are on your site.", most: 0, usual: null },
  minutes: { label: "The last 30 minutes", hint: "How many visitors came, with a bar for each minute.", most: 0, usual: null },
  /** Both had one period of their own at first, and those from then have none in their settings. */
  week: { label: "A list", hint: "Up to three figures, each in a line.", most: 3, usual: "7d" },
  chart: { label: "A chart", hint: "One figure in bars, or two below each other.", most: 2, usual: "30d" },
} as const;
export type Look = keyof typeof LOOKS;
/** How far back a list or a chart goes. The longer it is, the wider are the bars. */
export const PERIODS = { "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", "12m": "Last 12 months" } as const;
export type Period = keyof typeof PERIODS;
export const SIZES = { "13": "Small", "16": "Medium", "20": "Large", "28": "Very large" } as const;
export const THEMES = { auto: "As the visitor's device", light: "Light", dark: "Dark" } as const;
export type Theme = keyof typeof THEMES;

export interface Wish { look: Look; figures: string[]; /** One of the eight, or one's own such as #1F7A4D. */ color: string; theme: Theme; size: number; round: boolean; /** Of a list or a chart, when it is not the usual one. */ period?: Period; /** With the name of the site in it. */ named?: boolean }
/** The period that a widget shows, or nothing for one that shows the present. */
export const periodOfWish = ({ look, period }: Pick<Wish, "look" | "period">): Period | null => LOOKS[look].usual && (period ?? LOOKS[look].usual);
export const periodIn = (wish: Pick<Wish, "look" | "period">) => { const period = periodOfWish(wish); return period ? PERIODS[period] : ""; };
/** A figure that a widget can show. Who pays, and how much, is marked, because strangers will read it. */
export interface Choice { key: string; label: string; money: boolean }

const has = (names: object, value: unknown) => typeof value === "string" && Object.hasOwn(names, value);
/** Reads what somebody chose. Throws a sentence that can be shown. */
export function readWish(given: Partial<Record<keyof Wish, unknown>> | null | undefined, choices: Choice[]): Wish {
  if (!has(LOOKS, given?.look)) throw new Error("Choose what the widget shows.");
  const look = given!.look as Look, { most, usual } = LOOKS[look], wanted: unknown[] = Array.isArray(given!.figures) ? given!.figures : [];
  // The first of a chart stands on top. A list has the order of the overview.
  const known = choices.filter(({ key }) => wanted.includes(key)).map(({ key }) => key), figures = !most ? [] : look === "chart" ? known.sort((a, b) => wanted.indexOf(a) - wanted.indexOf(b)) : known;
  if (most && !figures.length) throw new Error("Choose at least one figure.");
  if (usual && given!.period != null && !has(PERIODS, given!.period)) throw new Error("Choose a period.");
  if (figures.length > most) throw new Error(`Choose ${most} figures at most.`);
  if (!isColor(given!.color) && !/^#[0-9a-f]{6}$/i.test(String(given!.color))) throw new Error("Write a colour like #1F7A4D.");
  if (!has(THEMES, given!.theme) || !Object.hasOwn(SIZES, String(given!.size))) throw new Error("Choose a size and a theme.");
  return { look, figures, color: String(given!.color), theme: given!.theme as Theme, size: Number(given!.size), round: given!.round !== false, ...(usual && given!.period && given!.period !== usual ? { period: given!.period as Period } : {}), ...(usual && given!.named === true ? { named: true } : {}) };
}

/** How many pixels it takes, so that nothing inside has to scroll. */
export function roomOf({ look, figures, size, named }: Pick<Wish, "look" | "figures" | "size" | "named">): { width: number; height: number } {
  const [width, height] = look === "live" ? [16, 2.9] : look === "week" ? [18, 4 + 1.7 * figures.length] : look === "chart" ? [22, (figures.length > 1 ? 13.4 : 8.6) + (named ? 2 : 0)] : [22, 8.6];
  return { width: Math.round(width * size), height: Math.ceil(height * size) };
}
const attribute = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
/** The one line for somebody's own page. Without `color-scheme` a dark page would get a white box around the round corners. */
export function codeOf(origin: string, id: string, wish: Wish, site: string): string {
  const { width, height } = roomOf(wish);
  return `<iframe src="${origin}/widget/${id}" title="${attribute(`${site}: ${(periodIn(wish) || LOOKS[wish.look].label).toLowerCase()}`)}" width="${width}" height="${height}" style="border:0;max-width:100%;color-scheme:normal" loading="lazy"></iframe>`;
}
// The same as in app/theme.css, for light and for dark. A widget loads nothing, so it has to bring its colours along.
const PAINTS: Record<Color, [string, string]> = { blue: ["#257de0", "#338ced"], orange: ["#f47230", "#e76624"], teal: ["#00b894", "#00a888"], yellow: ["#f2a600", "#d28e05"], pink: ["#ee7fac", "#e24d8b"], green: ["#008a17", "#0aac23"], purple: ["#6a4ce2", "#9887ef"], red: ["#ec4647", "#eb6263"] };
export const paintsOf = (color: string): [string, string] => (isColor(color) ? PAINTS[color] : [color, color]);
/** The colour of a second figure, far from that of the first for every kind of eye: orange beside what is more blue than anything else, and blue beside the rest. */
export function besideOf(color: string): [string, string] {
  const [red, green, blue] = [1, 3, 5].map(at => parseInt(paintsOf(color)[0].slice(at, at + 2), 16));
  return PAINTS[blue >= Math.max(red, green) || color === "teal" ? "orange" : "blue"];
}
export const COLOR_NAMES = { ...COLORS, own: "A colour of your own" } as const;
