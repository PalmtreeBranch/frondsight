"use client";
import { several } from "@/lib/format.ts";
import type { LivePlace } from "@/lib/query/live.ts";
import { CountryMap, type MapDot, type MapRow } from "./country-map";
import { Globe } from "./globe";
import { middleOf } from "./shapes.ts";

export type LiveShape = "map" | "globe";
/** Something done less than ten seconds ago makes its place pulse. */
const FRESH = 10_000;
const said = (n: number) => several(n, "visitor");

/** A dot for each place, and the shade of a country from everybody in it. Where only the country is known, the dot stands in its middle. */
export function liveDots(places: LivePlace[], at: string): { dots: MapDot[]; rows: MapRow[] } {
  const countries = new Map<string, number>();
  for (const { country, visitors } of places) if (country) countries.set(country, (countries.get(country) ?? 0) + visitors);
  return {
    dots: places.flatMap(({ country, name, lat, lon, visitors, last }) => { const middle = lat === undefined || lon === undefined ? country && middleOf(country) : ([lon, lat] as const); return middle ? [{ id: `${country} ${name}`, lon: middle[0], lat: middle[1], n: visitors, name, said: said(visitors), ...(Date.parse(at) - Date.parse(last) < FRESH ? { fresh: last } : {}) }] : []; }),
    rows: [...countries].map(([country, value]) => ({ country, value, said: said(value) })),
  };
}

/** Where people are at a moment, flat or as a ball. It only draws what it is given, so it does as well on a page that somebody shared. */
export function LiveMap({ places, at, shape, picked, onPick, tools }: { places: LivePlace[]; at: string; shape: LiveShape; picked?: string[]; onPick?: (country: string) => void; tools?: boolean }) {
  const { dots, rows } = liveDots(places, at), label = places.length ? "Where they are" : "Nobody is on the map";
  return shape === "globe" ? <Globe label={label} dots={dots} rows={rows} tools={tools} /> : <CountryMap label={label} rows={rows} dots={dots} picked={picked} onPick={onPick} tools={tools} />;
}
