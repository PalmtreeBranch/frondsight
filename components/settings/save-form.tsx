"use client";
import { useRef, type ReactNode } from "react";
import type { Result } from "@/app/actions/run";
import { useAct } from "@/components/app/act";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";

/** A form that saves in place: a toast when it worked, the reason next to the button when it did not. */
export function SaveForm({ action, done, submit = "Save changes", variant = "primary", reset, children, extra, onDirty }: { action: (form: FormData) => Promise<Result<any>>; done: string; submit?: string; variant?: "primary" | "secondary"; reset?: boolean; children: ReactNode; extra?: ReactNode; onDirty?: (dirty: boolean) => void }) {
  const { busy, error, act } = useAct(), toast = useToast(), form = useRef<HTMLFormElement>(null);
  return <form ref={form} className={cx(ui.card, ui.form)} onChange={() => onDirty?.(true)} onSubmit={event => {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    act(() => action(data), () => { toast(done); onDirty?.(false); if (reset) form.current?.reset(); });
  }}>
    {children}{error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" variant={variant} loading={busy}>{submit}</Button>{extra}</div>
  </form>;
}
