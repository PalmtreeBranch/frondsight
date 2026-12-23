import { stepName } from "@/lib/insights/score.ts";
import { ui } from "./ui";

/** How likely an account is to pay, in five steps. The word says it, and the bars help to find it in a list. */
export function LikelyStep({ score }: { score: number }) {
  return <span className={ui.nowrap}><span aria-hidden="true" style={{ display: "inline-flex", gap: 2, marginRight: 8, verticalAlign: "-1px" }}>{[1, 2, 3, 4, 5].map(step => <i key={step} style={{ width: 4, height: 12, borderRadius: 1, background: step <= score ? "var(--accent)" : "var(--border)" }} />)}</span>{stepName(score)}</span>;
}
