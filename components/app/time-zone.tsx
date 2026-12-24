"use client";
import { useEffect, useMemo, useState } from "react";
import { Combobox } from "@/components/arc/combobox/combobox";
import { clock } from "@/lib/format.ts";
import { zoneChoices } from "@/lib/zones.ts";

/** The time zone of this browser. Where the computer does not say it, Chrome answers "Etc/Unknown", which no clock knows. */
export const zoneHere = (): string => { const { timeZone } = Intl.DateTimeFormat().resolvedOptions(); return timeZone && timeZone !== "Etc/Unknown" ? timeZone : "UTC"; };

/** What time it is in a time zone right now, so that somebody sees whether it is theirs. Nothing on the server, whose clock says nothing about the reader, nor for a name that this browser does not know. */
function useThere(zone: string): string {
  const [there, setThere] = useState("");
  useEffect(() => { const look = () => { try { setThere(clock(new Date(), zone)); } catch { setThere(""); } }; look(); const timer = setInterval(look, 5000); return () => clearInterval(timer); }, [zone]);
  return there;
}

/** The time zones that this browser knows, with a search, because nobody can be asked to write one down. The form sends the name, such as Europe/Stockholm. */
export function TimeZone({ value, name = "timezone", description }: { value: string; name?: string; description?: string }) {
  const [zone, setZone] = useState(value), options = useMemo(() => zoneChoices(value, Intl.supportedValuesOf("timeZone")), [value]), there = useThere(zone);
  return <><Combobox label="Time zone" options={options} value={zone} placeholder="Search for a city or a country" emptyMessage="No time zone has that name. Try the country." autoComplete="off" description={[description, there && `It is ${there} there now.`].filter(Boolean).join(" ") || undefined}
    // Emptying the field only begins a new search. Without a time zone no day would have a beginning.
    onValueChange={next => { if (next) setZone(next); }} /><input type="hidden" name={name} value={zone} /></>;
}
