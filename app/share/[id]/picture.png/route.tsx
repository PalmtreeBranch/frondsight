import { ImageResponse } from "next/og";
import { middleOf, onBall, type Turn } from "@/components/map/shapes.ts";
import { canDraw, Picture, SIZE, type Pictured } from "@/components/share/picture";
import { kept } from "@/lib/core/kept.ts";
import { count, money } from "@/lib/format.ts";
import { periodOf } from "@/lib/query/period.ts";
import type { Opened } from "@/lib/share/links.ts";
import { sharedCards, sharedOverview } from "@/lib/share/overview.ts";
import { isCrowded, opened } from "../open.ts";

export const dynamic = "force-dynamic";
const NOTHING = { figures: [], days: [], countries: [] };

/** Towards most of the visitors, and from a little above the equator, as people know the world. */
function towards(rows: { country: string; value: number }[]): Turn {
  const sum = rows.reduce(([x, y], { country, value }) => { const middle = middleOf(country); if (!middle) return [x, y]; const [a, b] = onBall(middle); return [x + a * value, y + b * value]; }, [0, 0]);
  return { lon: Math.hypot(...sum) < 1e-6 ? 10 : (Math.atan2(sum[1], sum[0]) * 180) / Math.PI, lat: 24 };
}
async function pictured(it: Opened): Promise<Pictured> {
  const { site } = it, name = [site.name, site.hostnames[0] ?? ""].find(canDraw) ?? "A shared page";
  if (!it.shows.includes("web")) return { name, about: "Who is there right now", ...NOTHING, turn: towards([]) };
  const cards = await sharedCards(it), shown = await sharedOverview(it, await periodOf(site, { range: "30d" }), cards);
  if (!shown.any || shown.few) return { name, about: "Shared numbers", ...NOTHING, turn: towards([]) };
  const { board: { totals, points }, results, lists, seen } = shown, revenue = results.find(({ key }) => key === "revenue") && totals.revenue, countries = (lists[cards.findIndex(card => card.name === "places")] ?? []).flatMap(({ value, visitors }) => (/^[A-Z]{2}$/.test(value) ? [{ country: value, value: visitors }] : []));
  const figures = [...(seen ? [{ value: count(totals.visitors), label: totals.visitors === 1 ? "Visitor" : "Visitors" }] : []), ...(revenue ? [{ value: money(Math.round(revenue), site.currency), label: "Revenue" }] : [])];
  return { name, about: "Last 30 days", figures: figures.filter(({ value }) => canDraw(value)), days: seen ? points.map(({ values }) => values.visitors) : [], countries, turn: towards(countries) };
}

/** What a chat shows of the link. It is drawn once a day for a site, and not at all behind a password. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const it = await opened((await params).id), none = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store", ...(status === 503 ? { "retry-after": "60" } : {}) } });
  if (!it?.open || it.secret) return none(404);
  try {
    const drawn = await kept(it.site.id, JSON.stringify(["share picture", it.shows]), 86_400, async () => Buffer.from(await new ImageResponse(<Picture {...await pictured(it)} />, SIZE).arrayBuffer()).toString("base64"));
    return new Response(Buffer.from(drawn, "base64"), { headers: { "content-type": "image/png", "cache-control": "private, max-age=3600", "x-robots-tag": "noindex" } });
  } catch (error) {
    if (!isCrowded(error)) console.error("[frondsight] the picture of a shared page could not be drawn:", (error as Error).message);
    return none(503);
  }
}
