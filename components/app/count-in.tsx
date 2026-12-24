"use client";
import { useState } from "react";
import { countedAnew, countIn, keepCurrency } from "@/app/actions/site";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { several } from "@/lib/format.ts";
import { useAct } from "./act";
import { useToast } from "./providers";
import { ui } from "./ui";

export interface Anew { payments: number; subscriptions: number; costs: number }
/** What a change of the currency does to what is there already. With `off` other currencies are no longer converted. */
export function anewText({ payments, subscriptions, costs }: Anew, off = false): string {
  const parts = [...(payments ? [several(payments, "payment")] : []), ...(subscriptions ? [several(subscriptions, "subscription")] : []), ...(costs ? [several(costs, "ad cost")] : [])];
  return `${new Intl.ListFormat("en-GB", { type: "conjunction" }).format(parts)} ${payments + subscriptions + costs === 1 ? "is" : "are"} counted anew${off ? "" : ", each by the rate of its day"}. What they were is kept, so you can go back.`;
}

/** The buttons beside amounts that stand apart. `sells` is the currency of nearly all payments, when that is not the one of the site. */
export function CountIn({ siteId, own, sells, converts }: { siteId: string; own: string; sells?: string; converts: boolean }) {
  const { busy, error, setError, act } = useAct(), toast = useToast(), [to, setTo] = useState<{ code: string; anew: Anew }>(), look = (code: string) => act(() => countedAnew(siteId), ({ amounts }) => setTo({ code, anew: amounts }));
  const stays = to?.code === own;
  return <div className={ui.stack} style={{ gap: 8 }}>
    {sells && <p>You sell in {sells}. Show this site in {sells}?</p>}
    <div className={ui.row}>
      {sells && <Button size="sm" variant="secondary" loading={busy && !to} onClick={() => look(sells)}>Show in {sells}</Button>}
      {!converts ? <Button size="sm" variant={sells ? "ghost" : "secondary"} loading={busy && !to && !sells} disabled={busy} onClick={() => look(own)}>Convert to {own}</Button> : <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => keepCurrency(siteId))}>Keep {own}</Button>}
    </div>
    {error && !to && <Alert tone="danger" title={error} />}
    <Dialog open={!!to} onOpenChange={open => { if (!open) { setTo(undefined); setError(undefined); } }}>
      {to && <DialogContent title={stays ? `Convert other currencies to ${own}?` : `Show this site in ${to.code}?`} description={anewText(to.anew)}><div className={ui.form}>
        {error && <Alert tone="danger" title={error} />}
        <div className={ui.row}><Button loading={busy} onClick={() => act(() => countIn(siteId, to.code), () => { setTo(undefined); toast(stays ? "Other currencies are converted now" : `This site counts in ${to.code} now`); })}>{stays ? "Convert them" : `Show in ${to.code}`}</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div>
      </div></DialogContent>}
    </Dialog>
  </div>;
}
