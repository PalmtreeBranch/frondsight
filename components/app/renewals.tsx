"use client";
import { Switch } from "@/components/arc/switch/switch";
import { money } from "@/lib/format.ts";
import { WITHOUT } from "@/lib/query/money.ts";
import { useQuery } from "./use-query.ts";
import { useKeep } from "./use-view";
import styles from "./renewals.module.css";
import { ui } from "./ui";

/** Leaves renewals out of every sum of money. It goes along to other pages, and is there again the next time. `on` is what the page was made with. */
export function WithoutRenewals({ on }: { on: boolean }) {
  const { search, set, pending } = useQuery(), keep = useKeep(), checked = pending ? search.get("renewals") === "without" : on;
  return <Switch className={styles.switch} label="Without renewals" title="Judge by new payments alone: renewals, upgrades and other later payments are left out." checked={checked} onCheckedChange={next => { const renewals = next ? "without" as const : null; set({ renewals }); keep({ renewals }); }} />;
}
/** Says it where sums are read. `aside` is what was left out because nobody knows who paid it, and it is said from half of one on. */
export function RenewalsNote({ aside = 0, currency }: { aside?: number; currency?: string }) { return <p className={ui.hint} role="status">{WITHOUT}{currency && Math.abs(aside) >= .5 && ` ${money(Math.round(aside), currency)} that no customer is linked to is left out too.`}</p>; }
