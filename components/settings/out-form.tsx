"use client";
import { useState, type ReactNode } from "react";
import { countAllPaymentsAgain, countPaymentAgain, countPayments, removePayments, type WhichPayments } from "@/app/actions/remove-payments";
import { useAct } from "@/components/app/act";
import { useWayBack } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { Select } from "@/components/arc/select/select";
import { several } from "@/lib/format.ts";
import { RunningRemoval, type Running } from "./shield";

/** The button leaves with its row, so the page itself takes the focus. */
export function CountAgain({ siteId, event, label }: { siteId: string; event: string; label: string }) {
  const { busy, act } = useAct(), toast = useToast();
  return <Button variant="secondary" size="sm" loading={busy} aria-label={label} onClick={() => act(() => countPaymentAgain(siteId, event), () => { toast("It counts again"); document.querySelector("main")?.focus({ preventScroll: true }); }, toast)}>Count it again</Button>;
}

/** For whoever took out too many. A long list goes in steps, and the button says how many are left. */
export function CountAllAgain({ siteId, n }: { siteId: string; n: number }) {
  const [open, setOpen] = useState(false), [left, setLeft] = useState<number>(), { busy, error, act } = useAct(), toast = useToast(), { gone, way } = useWayBack();
  const next = () => act(() => countAllPaymentsAgain(siteId), result => { if (result.left) { setLeft(result.left); next(); return; } gone.current = true; setOpen(false); toast("They count again"); });
  return <><Button variant="secondary" size="sm" onClick={() => setOpen(true)}>Count all of them again</Button>
    <Dialog open={open} onOpenChange={to => { if (!busy) setOpen(to); }}><DialogContent title={`Count ${several(n, "payment")} again`} description="They come back into every report on the day on which they were made, with what was given back." {...way}>
      {error && <Alert tone="danger" title={error} />}
      <div className={ui.row}><Button loading={busy} onClick={next}>{busy && left ? `${several(left, "payment")} left` : "Count them again"}</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div>
    </DialogContent></Dialog></>;
}

/** Takes payments out, such as those of a test: first how many they are and what they come to, then the name of the site. */
export function RemovePayments({ siteId, name, account, origins, running, ask }: { siteId: string; name: string; account: string; origins: { value: string; label: string }[]; running: Running | null; ask?: ReactNode }) {
  const [which, setWhich] = useState<WhichPayments>({ from: "", to: "", source: "", account }), [found, setFound] = useState<string>(), [typed, setTyped] = useState(""), counting = useAct(), removing = useAct();
  const busy = !!running && !running.over, set = (change: Partial<WhichPayments>) => { setWhich(before => ({ ...before, ...change })); setFound(undefined); counting.setError(undefined); removing.setError(undefined); };
  return <Section id="take-out" title="Take payments out" hint="For tests, and for payments that should not count here. Their refunds go with them. Fill in at least one of these.">
    <RunningRemoval siteId={siteId} running={running} stops={!ask} />
    {!busy && <form className={ui.form} onSubmit={event => { event.preventDefault(); if (found === undefined) counting.act(() => countPayments(siteId, which), ({ said }) => setFound(said)); else if (!ask) removing.act(() => removePayments(siteId, which, typed)); }}>
      <div className={ui.fields}><Input label="First day" type="date" required={!!which.to} value={which.from} onChange={event => set({ from: event.target.value })} /><Input label="Last day" type="date" required={!!which.from} value={which.to} onChange={event => set({ to: event.target.value })} /></div>
      <div className={ui.fields}><Select label="From" value={which.source || "all"} onValueChange={value => set({ source: value === "all" ? "" : value })} options={[{ value: "all", label: "Wherever they come from" }, ...origins]} /><Input label="Account" placeholder="Any" description="The id of one, as it stands on its page." value={which.account} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={event => set({ account: event.target.value })} /></div>
      {counting.error && <Alert tone="danger" title={counting.error} />}
      {found === undefined ? <div><Button type="submit" variant="secondary" loading={counting.busy}>Count them first</Button></div> : <>
        <Alert tone="warning" title={found}>What your server sent is deleted, and counts again only when it is sent again. What a payment company or your database tells of stops counting here, and nothing changes there.</Alert>
        {ask ? <p>{ask}</p> : <><Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" autoFocus />{removing.error && <Alert tone="danger" title={removing.error} />}
          <div><Button type="submit" variant="danger" loading={removing.busy} disabled={typed.trim() !== name}>Take these payments out</Button></div></>}</>}
    </form>}
  </Section>;
}
