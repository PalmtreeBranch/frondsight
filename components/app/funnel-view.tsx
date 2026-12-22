"use client";
import { useState } from "react";
import { FunnelChart } from "@/components/arc-pro/funnel-chart/funnel-chart";
import { count } from "@/lib/format.ts";
import type { FunnelResult } from "@/lib/query/funnels.ts";
import { useQuery } from "./controls";
import { ui } from "./ui";

/** Choosing a step in the chart opens the list of who stopped there. */
export function FunnelView({ name, unit, steps }: { name: string; unit: [one: string, many: string]; steps: FunnelResult["steps"] }) {
  const [active, setActive] = useState<number | null>(null), { set } = useQuery();
  return <div className={ui.card} onClick={() => { if (active !== null && active < steps.length - 1) set({ step: String(active + 1) }); }}>
    <FunnelChart label={name} unit={unit} height={240} flow={false} stages={steps.map((step, i) => ({ key: String(i), label: step.label, value: step.count }))} activeIndex={active} onActiveChange={setActive} formatValue={count} emptyLabel="Nobody started in this period" />
  </div>;
}
