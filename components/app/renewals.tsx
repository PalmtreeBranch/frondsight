"use client";
import { Switch } from "@/components/arc/switch/switch";
import { WITHOUT } from "@/lib/query/money.ts";
import { useQuery } from "./use-query.ts";
import { useKeep } from "./use-view";
import styles from "./renewals.module.css";
import { ui } from "./ui";

/** Leaves renewals out of every sum of money. It goes along to other pages, and is there again the next time. `on` is what the page was made with. */
export function WithoutRenewals({ on }: { on: boolean }) {
  const { search, set, pending } = useQuery(), keep = useKeep(), checked = pending ? search.get("renewals") === "without" : on;
  return <Switch className={styles.switch} label="Without renewals" title="Judge by first payments alone: renewals, upgrades and other later payments are left out." checked={checked} onCheckedChange={next => { const renewals = next ? "without" as const : null; set({ renewals }); keep({ renewals }); }} />;
}
/** Says it where sums are read. `aside` is what was left out because nobody knows who paid it, as text. */
export function RenewalsNote({ aside }: { aside?: string | null }) { return <p className={ui.hint} role="status">{WITHOUT}{aside && ` ${aside} that no customer is linked to is left out too.`}</p>; }
