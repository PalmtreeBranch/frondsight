"use client";
import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { Result } from "@/app/actions/run";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { useAct } from "./act";
import { useToast } from "./providers";
import { ui } from "./ui";

interface Question { title: string; text: string; confirm: string; action: () => Promise<Result>; /** Said in a toast once it is done. */ done?: string; /** Whom to ask, for somebody who may see what would go and not do it. */ ask?: ReactNode }

/** Where the focus goes when a dialog closes. The button that opened it has often left with its row (`gone`), so the page itself takes the focus. The item of a menu has left as well, and there the button of the menu is still where it was. A dialog without a trigger of its own knows nothing of the button that opened it, so that one is kept here too. */
export function useWayBack() {
  const gone = useRef(false), from = useRef<HTMLElement | null>(null);
  return { gone, way: {
    onOpenAutoFocus: () => { const at = document.activeElement; from.current = document.getElementById(at?.closest("[role=menu]")?.getAttribute("aria-labelledby") ?? "") ?? (at instanceof HTMLElement && at !== document.body ? at : null); },
    onCloseAutoFocus: (event: Event) => { const to = gone.current ? document.querySelector("main") : from.current; gone.current = false; if (!to?.isConnected) return; event.preventDefault(); to.focus({ preventScroll: true }); },
  } };
}

/** What is about to go, what that means, and two buttons. */
export function ConfirmDialog({ title, text, confirm, action, done, ask, open, onOpenChange, trigger, children }: Question & { open: boolean; onOpenChange: (open: boolean) => void; trigger?: ReactNode; children?: ReactNode }) {
  const { busy, error, setError, act } = useAct(), toast = useToast(), { gone, way } = useWayBack();
  return <Dialog open={open} onOpenChange={next => { onOpenChange(next); setError(undefined); }}>
    {trigger}
    <DialogContent title={title} description={text} {...way}>
      <div className={ui.form}>{ask ? <p>{ask}</p> : children}{error && <Alert tone="danger" title={error} />}
        <div className={ui.row}>{ask ? <DialogClose asChild><Button variant="secondary">Close</Button></DialogClose> : <><Button variant="danger" loading={busy} onClick={() => act(action, () => { gone.current = true; onOpenChange(false); if (done) toast(done); })}>{confirm}</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></>}</div>
      </div>
    </DialogContent>
  </Dialog>;
}

/** A button that asks before it does something that cannot be taken back. */
export function ConfirmButton({ children, variant = "ghost", size = "sm", iconOnly, label, disabled, ...question }: Question & { children: ReactNode; variant?: ComponentProps<typeof Button>["variant"]; size?: "sm" | "md"; iconOnly?: boolean; label?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return <ConfirmDialog {...question} open={open} onOpenChange={setOpen} trigger={<DialogTrigger asChild><Button variant={variant} size={size} iconOnly={iconOnly} aria-label={label} disabled={disabled}>{children}</Button></DialogTrigger>} />;
}
