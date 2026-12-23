"use client";
import { useState, type CSSProperties } from "react";
import { wantThisMail } from "@/app/actions/mails";
import { useToast } from "@/components/app/providers";
import { SavedSwitch } from "@/components/app/saved-switch";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import type { MyMail } from "@/lib/alerts/mine.ts";
import styles from "./mails.module.css";

type Row = Omit<MyMail, "workspace"> & { workspace?: string };
const KINDS = { alerts: "Alerts", weekly: "Every Monday", monthly: "On the first of a month" } satisfies Record<Row["kinds"][number]["kind"], string>;
/** The sites that write to somebody, with a switch for each kind of mail. The same kind stands in one column for all of them. */
export function Messages({ sites }: { sites: Row[] }) {
  const used = (Object.keys(KINDS) as (keyof typeof KINDS)[]).filter(kind => sites.some(site => site.kinds.some(one => one.kind === kind)));
  return <div className={`${ui.group} ${styles.list}`} style={{ "--kinds": used.length } as CSSProperties}>{sites.map(site => <SiteMails key={site.id} site={site} used={used} />)}</div>;
}
function SiteMails({ site: { id, name, workspace, kinds }, used }: { site: Row; used: string[] }) {
  const toast = useToast(), [problem, setProblem] = useState<string>();
  return <div className={styles.site}>
    <div className={ui.itemText}><strong>{name}</strong>{workspace && <span className={ui.hint}>In {workspace}</span>}</div>
    {kinds.map(({ kind, stopped }) => <div key={kind} className={styles.kind} style={{ "--column": used.indexOf(kind) + 2 } as CSSProperties}>
      <SavedSwitch label={KINDS[kind]} name={`${KINDS[kind]}: mails about ${name}`} on={!stopped} save={wanted => wantThisMail(id, kind, wanted)} done={wanted => toast(wanted ? "Switched on" : "Switched off", `${KINDS[kind]}, ${name}`)} failed={setProblem} />
    </div>)}
    {problem && <div className={styles.whole}><Alert tone="danger" title={problem} /></div>}
  </div>;
}
