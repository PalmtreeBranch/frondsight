/**
 * Eight colours for whatever people want to tell apart: a site, an event, a line in a chart. The order is fixed, because
 * neighbours in it stay apart for colour-blind eyes as well, on light and on dark ground. What they look like stands in
 * app/theme.css.
 */
export const COLORS = { blue: "Blue", orange: "Orange", teal: "Teal", yellow: "Yellow", pink: "Pink", green: "Green", purple: "Purple", red: "Red" } as const;
export type Color = keyof typeof COLORS;
export const isColor = (value: unknown): value is Color => typeof value === "string" && Object.hasOwn(COLORS, value);
/** For several lines or parts of one chart, in this order. What would be the ninth goes into "Everything else". */
export const IN_ORDER = Object.keys(COLORS) as Color[];
export const paint = (color: Color) => `var(--color-${color})`;
