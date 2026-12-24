"use client";
import { SankeyFlow } from "@/components/arc-pro/sankey-flow/sankey-flow";
import { count } from "@/lib/format.ts";
import type { JourneyResult } from "@/lib/query/journeys.ts";
import { ui } from "./ui";
export const JourneyView = ({ result, unit, back = false }: { result: JourneyResult; /** The picture ends at something, so its steps are counted from there. */ back?: boolean; unit: [one: string, many: string] }) => {
  const columns = Math.max(...result.nodes.map(node => node.column)) + 1;
  return <div className={ui.card}><div className={ui.tableScroll}><div style={{ minWidth: columns * 170 }}>
    <SankeyFlow label={back ? "What happened before" : "What happens next"} unit={unit} nodes={result.nodes} links={result.links} columns={Array.from({ length: columns }, (_, i) => back ? (i === columns - 1 ? "End" : `${columns - 1 - i} before`) : i ? `Step ${i + 1}` : "Start")} height={Math.max(320, Math.min(560, 70 * Math.max(...Array.from({ length: columns }, (_, i) => result.nodes.filter(node => node.column === i).length))))} particles={false} defaultParticles={false} particleToggle={false} formatValue={count} emptyLabel="No journeys in this period" />
  </div></div></div>;
};
