import type { ReactElement } from "react";
import { inSight, onBall, outlines, turner, type Turn } from "@/components/map/shapes.ts";

/** What a chat shows of a link. The colours are those of the dark theme. */
export const SIZE = { width: 1200, height: 630 };
const INK = { back: "#090c0a", text: "#f1f2f1", soft: "#b2b5b2", line: "#3c413d", accent: "#49d063", land: "#2e312e", water: "#121714" };
const BALL = 246, CHART = { width: 560, height: 130 };

/**
 * The font that comes along knows Latin letters. For anything else, such as Chinese or an emoji, the drawing program would ask
 * a server of somebody else, which must not hear of the names of our customers.
 */
export const canDraw = (text: string) => /^[\u0020-\u007e\u00a0-\u017f\u2013\u2014\u2018-\u201d\u2026\u20ac]+$/.test(text);

/** The half of the world that faces the reader, one path for each shade. A country with more visitors is greener. */
function world(rows: { country: string; value: number }[], turn: Turn): { shade: number; path: string }[] {
  const turned = turner(turn), most = Math.max(...rows.map(({ value }) => value), 1), shades = new Map(rows.map(({ country, value }) => [country, Math.round(4 * Math.sqrt(value / most)) + 1])), paths = new Map<number, string>();
  for (const [code, rings] of outlines()) {
    const shade = shades.get(code) ?? 0;
    for (const ring of rings) {
      const seen = inSight(ring.map(point => turned(onBall(point)))); if (seen.length < 3) continue;
      paths.set(shade, `${paths.get(shade) ?? ""}M${seen.map(([x, y]) => `${(BALL + x * (BALL - 2)).toFixed(1)} ${(BALL - y * (BALL - 2)).toFixed(1)}`).join("L")}Z`);
    }
  }
  return [...paths].sort(([a], [b]) => a - b).map(([shade, path]) => ({ shade, path }));
}

export interface Pictured { name: string; /** What stands below the name, such as the period. */ about: string; figures: { value: string; label: string }[]; /** Visitors for each day. */ days: number[]; countries: { country: string; value: number }[]; turn: Turn }
export function Picture({ name, about, figures, days, countries, turn }: Pictured): ReactElement {
  const most = Math.max(...days, 1), step = CHART.width / Math.max(1, days.length - 1), points = days.map((value, i) => `${(i * step).toFixed(1)} ${(CHART.height - 4 - (value / most) * (CHART.height - 12)).toFixed(1)}`);
  // Long amounts have to stay beside the ball.
  const signs = figures.reduce((sum, { value }) => sum + value.length, 0), size = signs <= 13 ? 76 : signs <= 17 ? 60 : 46;
  return <div style={{ display: "flex", width: "100%", height: "100%", background: INK.back, color: INK.text }}>
    <div style={{ display: "flex", flexDirection: "column", width: 690, padding: "62px 0 56px 72px" }}>
      <div style={{ display: "flex", fontSize: name.length > 20 ? 44 : 60, letterSpacing: "-0.03em", lineHeight: 1.15 }}>{name.length > 40 ? `${name.slice(0, 39).trim()}…` : name}</div>
      <div style={{ display: "flex", marginTop: 8, fontSize: 28, color: INK.soft }}>{about}</div>
      <div style={{ display: "flex", marginTop: 44, gap: size * 0.75 }}>{figures.map(({ value, label }) => <div key={label} style={{ display: "flex", flexDirection: "column" }}><div style={{ display: "flex", fontSize: size, letterSpacing: "-0.04em", lineHeight: 1 }}>{value}</div><div style={{ display: "flex", marginTop: 10, fontSize: 26, color: INK.soft }}>{label}</div></div>)}</div>
      <div style={{ display: "flex", flex: 1 }} />
      {days.length > 1 && <svg width={CHART.width} height={CHART.height} viewBox={`0 0 ${CHART.width} ${CHART.height}`}><path d={`M0 ${CHART.height}L${points.join("L")}L${CHART.width} ${CHART.height}Z`} fill={INK.accent} fillOpacity={0.16} /><path d={`M${points.join("L")}`} fill="none" stroke={INK.accent} strokeWidth={4} strokeLinejoin="round" /></svg>}
      <div style={{ display: "flex", alignItems: "center", marginTop: 34, fontSize: 26, color: INK.soft }}>
        <svg width={28} height={28} viewBox="0 0 56 56" style={{ marginRight: 12 }}><path d="M0 0H18V38C18 48 10 56 0 56Z" fill={INK.text} /><path d="M24 0H56C56 10 48 18 38 18H24Z" fill={INK.accent} /><path d="M24 24H46C46 34 38 42 28 42H24Z" fill={INK.accent} /></svg>FrondSight</div>
    </div>
    <div style={{ display: "flex", alignItems: "center", width: 510 }}>
      <svg width={2 * BALL} height={2 * BALL} viewBox={`0 0 ${2 * BALL} ${2 * BALL}`}>
        <circle cx={BALL} cy={BALL} r={BALL - 2} fill={INK.water} stroke={INK.line} strokeWidth={2} />
        {world(countries, turn).map(({ shade, path }) => <path key={shade} d={path} fill={shade ? INK.accent : INK.land} fillOpacity={shade ? 0.25 + 0.15 * shade : 1} stroke={INK.water} strokeWidth={1} fillRule="evenodd" />)}
      </svg>
    </div>
  </div>;
}
