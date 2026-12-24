"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { Titles } from "@/lib/query/conditions.ts";

const Context = createContext<Titles>({});
/** What people call the events of the site, for everything below it that writes the name of one. */
export function EventTitles({ titles, children }: { titles: Titles; children: ReactNode }) { return <Context.Provider value={titles}>{children}</Context.Provider>; }
/** To be given to `eventTitle`, `conditionLabel` or `filterWords`. Outside of a site it is empty, and an event reads as before. */
export const useTitles = (): Titles => useContext(Context);
