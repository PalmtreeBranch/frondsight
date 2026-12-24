"use client";
import { useState, type ReactNode } from "react";
import { countBothAgain, countOnlyTheirs, keepBoth } from "@/app/actions/payments";
import { useAct } from "@/components/app/act";
import { useFocusBack } from "@/components/app/focus-back";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { useRefresh } from "@/components/app/use-refresh";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Checkbox } from "@/components/arc/checkbox/checkbox";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import styles from "./twice.module.css";

/** Payments that nobody but the shop itself tells of. */
interface Alone { title: string; sum: string }

/** Some payments count twice. Nothing changes until somebody says what they are. */
export function CountOnce({ siteId, editable, title, text, payments, days, from, whose, providers, alone, children }: { siteId: string; editable: boolean; title: string; text: string; payments: string; days: number; from: string; whose: string; providers: string; alone: Alone | null; children: ReactNode }) {
  const { busy, error, setError, act } = useAct(), toast = useToast(), [open, setOpen] = useState(false), [past, setPast] = useState(true), { focus, left } = useFocusBack();
  return <div className={styles.found}>
    <Alert tone="warning" title={title}>{text}</Alert>
    {children && <details><summary className={ui.link}>Look at the newest ones</summary>{children}</details>}
    {error && !open && <Alert tone="danger" title={error} />}
    {editable && <div className={ui.row}><Button size="sm" disabled={busy} onClick={() => { setError(undefined); setOpen(true); }}>Count only {whose} from now on</Button>
      <Button size="sm" variant="secondary" loading={busy && !open} onClick={() => act(() => keepBoth(siteId), () => toast("Both go on counting", "You hear about it when it happens with later payments."))}>They are different payments</Button></div>}
    <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); }}>
      <DialogContent title={`Count only ${whose} payments?`} description={`What ${from} ${from.includes(" and ") ? "tell" : "tells"} still arrives with everything but its amount, because ${providers} ${providers.includes(" and ") ? "tell" : "tells"} of the same payment. You can count both again at any time.`} {...focus}>
        <div className={ui.form}>
          <Checkbox label={`Also take the amount off the ${payments} that ${payments === "1" ? "is" : "are"} here`} description={`And off those that are older than ${days} days and count twice as well.`} checked={past} onCheckedChange={on => setPast(on === true)} />
          {alone && <Alert tone="info" title={alone.title}>{`${alone.sum ? `They came to ${alone.sum}, and` : "And"} ${providers} ${providers.includes(" and ") ? "do" : "does"} not know them. Those that are here stay as they are. Later ones like them, such as bank transfers, would not be counted any more.`}</Alert>}
          {error && <Alert tone="danger" title={error} />}
          <div className={ui.row}><Button loading={busy} onClick={() => act(() => countOnlyTheirs(siteId, past), () => { left(); setOpen(false); toast(`Only ${whose} payments count`); })}>Count only {whose}</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}

/** Somebody has said that only the provider's count, or has just taken that back. */
export function CountedOnce({ siteId, editable, title, text, working, left, alone, days, providers }: { siteId: string; editable: boolean; title: string; text: string; /** What the background is doing. */ working: "off" | "back" | null; /** Earlier ones that still count twice. */ left: { payments: string; sum: string } | null; alone: Alone | null; days: number; providers: string }) {
  const { busy, error, act } = useAct(), toast = useToast(), one = left?.payments === "1";
  useRefresh(working ? 3_000 : null);
  return <div className={ui.stack}>
    <div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>{title}</strong><span className={ui.hint}>{text}</span></div>
      {editable && working !== "back" && <div className={ui.itemActions}><Button size="sm" variant="secondary" loading={busy} onClick={() => act(() => countBothAgain(siteId), () => toast("Your own payments count again"))}>Count both again</Button></div>}</div></div>
    {left && !working && <div className={styles.found}><Alert tone="warning" title={`${one ? "One earlier payment still counts" : `${left.payments} earlier payments still count`} twice`}>{left.sum ? `Revenue of the last ${days} days is ${left.sum} too high.` : null}</Alert>
      {editable && <div className={ui.row}><Button size="sm" variant="secondary" loading={busy} onClick={() => act(() => countOnlyTheirs(siteId, true), () => toast(one ? "Its amount is taken off" : "Their amounts are taken off"))}>Take {one ? "its amount" : "their amounts"} off too</Button></div>}</div>}
    {alone && <Alert tone="info" title={`${alone.title}, so nobody counts them`}>{`${alone.sum ? `They came to ${alone.sum} in the last ${days} days. ` : ""}To have such payments counted, count both again, and leave the amount out on your side for what is paid through ${providers}.`}</Alert>}
    {error && <Alert tone="danger" title={error} />}
  </div>;
}
