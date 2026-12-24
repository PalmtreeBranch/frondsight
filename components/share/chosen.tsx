"use client";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import { useQuery } from "@/components/app/controls";
import { ui } from "@/components/app/ui";

/** What a shared page is narrowed to, each to be taken away again. */
export function Chosen({ filters }: { filters: { key: string; label: string; values: { value: string; label: string }[] }[] }) {
  const { search, set } = useQuery();
  if (!filters.length) return null;
  return <div className={ui.row} role="group" aria-label="Filters">
    {filters.flatMap(({ key, label, values }) => values.map(({ value, label: named }) => <Button key={`${key} ${value}`} variant="secondary" size="sm" aria-label={`Remove ${label}: ${named}`} onClick={() => set({ [key]: search.getAll(key).filter(item => item !== value) })}>{label}: {named}<Icon icon={Cancel01Icon} /></Button>))}
    {filters.flatMap(({ values }) => values).length > 1 && <Button variant="ghost" size="sm" onClick={() => set(Object.fromEntries(filters.map(({ key }) => [key, null])))}>Remove all</Button>}
  </div>;
}
