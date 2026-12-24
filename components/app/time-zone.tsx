"use client";
import { useMemo, useState } from "react";
import { Combobox } from "@/components/arc/combobox/combobox";

/** The time zone of this browser. Where the computer does not say it, Chrome answers "Etc/Unknown", which no clock knows. */
export const zoneHere = (): string => { const { timeZone } = Intl.DateTimeFormat().resolvedOptions(); return timeZone && timeZone !== "Etc/Unknown" ? timeZone : "UTC"; };

/** The time zones that this browser knows, with a search, because nobody can be asked to write one down. The form sends the name, such as Europe/Stockholm. */
export function TimeZone({ value, name = "timezone", description }: { value: string; name?: string; description?: string }) {
  const [zone, setZone] = useState(value), options = useMemo(() => [...new Set([value, "UTC", ...Intl.supportedValuesOf("timeZone")])].sort().map(id => ({ value: id, label: id.replaceAll("_", " "), keywords: [id] })), [value]);
  return <><Combobox label="Time zone" options={options} value={zone} placeholder="Search for a city" emptyMessage="No time zone has that name. Try the largest city near you." autoComplete="off" description={description}
    // Emptying the field only begins a new search. Without a time zone no day would have a beginning.
    onValueChange={next => { if (next) setZone(next); }} /><input type="hidden" name={name} value={zone} /></>;
}
