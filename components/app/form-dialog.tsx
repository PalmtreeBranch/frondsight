"use client";
import { useRef, type ReactNode } from "react";
import type { Result } from "@/app/actions/run";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import { useAct } from "./act";
import { useWayBack } from "./confirm";
import styles from "./form-dialog.module.css";
import { ui } from "./ui";

/** The end of a form in a dialog. It stays in sight, however long the form is, and why nothing was saved stands in it: above a long list nobody would see that. */
export const Foot = ({ submit, danger, busy, error }: { submit: string; danger?: boolean; busy: boolean; error?: string }) => <div className={styles.foot}>
  {error && <Alert tone="danger" title={error} />}
  <div className={ui.row}><Button type="submit" variant={danger ? "danger" : "primary"} loading={busy}>{submit}</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div>
</div>;

/**
 * A dialog with a form. `action` gets what stands in its fields. Once that is done the dialog closes, unless `then` does
 * something else with the answer. `trigger` is the button that opens it, when that stands beside it. It `leaves` when it goes
 * with what was done, and then the page itself takes the focus.
 */
export function FormDialog<T extends object>({ title, text, submit, danger, action, then, trigger, leaves = false, open, onOpenChange, children }: { title: string; text?: string; submit: string; danger?: boolean; action: (form: FormData) => Promise<Result<T>>; then?: (result: T) => void; trigger?: ReactNode; leaves?: boolean; open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  const { busy, error, setError, act } = useAct(), { gone, way } = useWayBack(), form = useRef<HTMLFormElement>(null);
  // The cursor begins with what there is to choose, to type or to press first, and not with the cross that closes it. A box to tick has a second, hidden input beside it.
  const begin = (event: Event) => { way.onOpenAutoFocus(); const first = form.current?.querySelector<HTMLElement>("input:checked:not([aria-hidden])") ?? form.current?.querySelector<HTMLElement>("input:not([readonly], [aria-hidden]), button[data-first]"); if (first) { event.preventDefault(); first.focus(); } };
  return <Dialog open={open} onOpenChange={next => { onOpenChange(next); setError(undefined); }}>
    {trigger}
    <DialogContent title={title} description={text} {...way} onOpenAutoFocus={begin}>
      <form ref={form} className={ui.form} onSubmit={event => { event.preventDefault(); const given = new FormData(event.currentTarget); act(() => action(given), result => { if (then) return then(result); gone.current = leaves; onOpenChange(false); }); }}>
        {children}<Foot submit={submit} danger={danger} busy={busy} error={error} />
      </form>
    </DialogContent>
  </Dialog>;
}
