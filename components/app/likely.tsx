import { money } from "@/lib/format.ts";
import type { Chance } from "@/lib/insights/chances.ts";
import { stepName } from "@/lib/insights/score.ts";
import { ui } from "./ui";

/** How likely an account is to pay, in five steps. The word says it, and the bars help to find it in a list. */
export function LikelyStep({ score }: { score: number }) {
  return <span className={ui.nowrap}><span aria-hidden="true" style={{ display: "inline-flex", gap: 2, marginRight: 8, verticalAlign: "-1px" }}>{[1, 2, 3, 4, 5].map(step => <i key={step} style={{ width: 4, height: 12, borderRadius: 1, background: step <= score ? "var(--accent)" : "var(--border)" }} />)}</span>{stepName(score)}</span>;
}

/** The same for somebody in a list of visits. A visitor without an account has a word and no step, because only their visit is known. */
export function ChanceOf({ chance, currency }: { chance: Chance; currency: string }) {
  return <span title={chance.signs.join(" ")}>{chance.score ? <LikelyStep score={chance.score} /> : chance.name}{chance.couldBring !== null && <span className={ui.cellSub}>could bring about {money(chance.couldBring, currency)}</span>}</span>;
}
