"use client";
import { several } from "@/lib/format.ts";
import type { LivePerson, LivePlace } from "@/lib/query/live.ts";
import { useMemo } from "react";
import { CountryMap, type MapDot, type MapRow } from "./country-map";
import type { Standing } from "./crowd";
import { Globe } from "./globe";
import { middleOf } from "./shapes.ts";

/** A page for strangers does not say when somebody did something last. */
type Place = Omit<LivePlace, "last"> & Partial<Pick<LivePlace, "last">>;
export type LiveShape = "map" | "globe";
/** Something done less than ten seconds ago makes its place pulse. */
const FRESH = 10_000;
const said = (n: number) => several(n, "visitor");
const spotOf = (country: string | null, place: string) => `${country} ${place}`;
/** Everybody who is there, for the globe. `did` says in a few words what each of them did last. */
export const standing = (people: LivePerson[], did: (person: LivePerson) => string | undefined): Standing[] => people.map(person => ({ id: person.id, at: spotOf(person.country, person.place), look: person.look, name: person.account?.name ?? person.name, did: did(person) }));

/** A dot for each place, and the shade of a country from everybody in it. Where only the country is known, the dot stands in its middle. */
export function liveDots(places: Place[], at: string): { dots: MapDot[]; rows: MapRow[] } {
  const countries = new Map<string, number>();
  for (const { country, visitors } of places) if (country) countries.set(country, (countries.get(country) ?? 0) + visitors);
  return {
    dots: places.flatMap(({ country, name, lat, lon, visitors, last }) => { const middle = lat === undefined || lon === undefined ? country && middleOf(country) : ([lon, lat] as const); return middle ? [{ id: spotOf(country, name), ...(country ? { code: country } : {}), lon: middle[0], lat: middle[1], n: visitors, name, said: said(visitors), ...(last && Date.parse(at) - Date.parse(last) < FRESH ? { fresh: last } : {}) }] : []; }),
    rows: [...countries].map(([country, value]) => ({ country, value, said: said(value) })),
  };
}

/** Where people are at a moment, flat or as a ball. It only draws what it is given, so it does as well on a page that somebody shared. */
export function LiveMap({ places, people, at, shape, picked, onPick, onPerson, tools }: { places: Place[]; /** Whoever has a face on the globe. */ people?: Standing[]; at: string; shape: LiveShape; picked?: string[]; onPick?: (country: string) => void; onPerson?: (visit: string) => void; tools?: boolean }) {
  const { dots, rows } = useMemo(() => liveDots(places, at), [places, at]), label = places.length ? "Where they are" : "Nobody is on the map";
  return shape === "globe" ? <Globe label={label} dots={dots} rows={rows} people={people} picked={picked} onPick={onPick} onPerson={onPerson} tools={tools} /> : <CountryMap label={label} rows={rows} dots={dots} picked={picked} onPick={onPick} tools={tools} />;
}
