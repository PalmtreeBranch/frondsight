"use client";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { countEvents, deleteEvents } from "@/app/actions/exclusions";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import styles from "./delete.module.css";

/** Takes an event out between two days, such as one that was only a test. First how many there are, then its name. */
export function DeleteEvents({ siteId, name, days, open, onOpenChange, way, ask }: { siteId: string; name: string; days: { from: string; to: string }; open: boolean; onOpenChange: (open: boolean) => void; way: object; ask?: ReactNode }) {
  const [between, setBetween] = useState(days), [found, setFound] = useState<string>(), [typed, setTyped] = useState(""), counting = useAct(), deleting = useAct(), toast = useToast(), router = useRouter();
  const set = (change: Partial<typeof days>) => { setBetween(before => ({ ...before, ...change })); setFound(undefined); counting.setError(undefined); deleting.setError(undefined); }, given = { name, ...between };
  return <Dialog open={open} onOpenChange={next => { if (deleting.busy) return; onOpenChange(next); setTyped(""); set(days); }}>
    <DialogContent title="Delete this event" description="It goes from every report, on the days that you choose. To keep it and only take it out of the lists, hide it." {...way}>
      <form className={ui.form} onSubmit={event => {
        event.preventDefault();
        if (found === undefined) counting.act(() => countEvents(siteId, given), ({ said }) => setFound(said));
        else if (!ask) deleting.act(() => deleteEvents(siteId, given, typed), () => { onOpenChange(false); toast("The events are being deleted", "Settings, Exclusions says how far it is."); router.push(`/${encodeURIComponent(siteId)}/events`); });
      }}>
        <div className={styles.days}><Input label="First day" type="date" required value={between.from} onChange={event => set({ from: event.target.value })} /><Input label="Last day" type="date" required value={between.to} onChange={event => set({ to: event.target.value })} /></div>
        {counting.error && <Alert tone="danger" title={counting.error} />}
        {found !== undefined && <><Alert tone="warning" title={found}>Nothing brings them back. Visits and accounts stay.</Alert>
          {ask ? <p>{ask}</p> : <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus />}</>}
        {deleting.error && <Alert tone="danger" title={deleting.error} />}
        <div className={ui.row}>{found === undefined ? <Button type="submit" loading={counting.busy}>Count them first</Button> : !ask && <Button type="submit" variant="danger" loading={deleting.busy} disabled={typed.trim() !== name}>Delete them</Button>}<DialogClose asChild><Button variant="secondary" disabled={deleting.busy}>{ask && found !== undefined ? "Close" : "Cancel"}</Button></DialogClose></div>
      </form>
    </DialogContent>
  </Dialog>;
}
