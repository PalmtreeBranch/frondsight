"use client";
import { Select } from "@/components/arc/select/select";
import { eventTitle } from "@/lib/query/conditions.ts";
import { useQuery } from "./controls";
import { useTitles } from "./event-titles";
import { ui } from "./ui";

export function RetentionControls({ entity, period, start, back, mode, events, noun, nouns }: { entity: string; period: string; start: string; back: string; mode: string; events: string[]; noun: string; nouns: string }) {
  const { set } = useQuery(), titles = useTitles(), names = events.map(name => ({ value: name, label: eventTitle(name, titles) }));
  return <div className={ui.stats}>
    <Select label="Who" value={entity} onValueChange={value => set({ entity: value === "account" ? null : value, start: null })} options={[{ value: "account", label: nouns.charAt(0).toUpperCase() + nouns.slice(1) }, { value: "user", label: "Users" }]} />
    <Select label="Starts with" value={start} onValueChange={value => set({ start: value })} options={[...(entity === "account" ? [{ value: "created", label: `The ${noun} is created` }] : []), { value: "$any", label: "The first event" }, ...names]} />
    <Select label="Comes back with" value={back} onValueChange={value => set({ back: value === "$any" ? null : value })} options={[{ value: "$any", label: "Any event" }, ...names]} />
    <Select label="Counted" value={mode} onValueChange={value => set({ mode: value === "on" ? null : value })} options={[{ value: "on", label: "In that period" }, { value: "after", label: "In that period or later" }]} />
    <Select label="Grouped by" value={period} onValueChange={value => set({ period: value === "week" ? null : value })} options={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }]} />
  </div>;
}
