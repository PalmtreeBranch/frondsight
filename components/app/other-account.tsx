"use client";
import { useState } from "react";
import type { Result } from "@/app/actions/run";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import type { Old, Others } from "@/lib/payments/held.ts";
import { otherWords } from "@/lib/payments/words.ts";
import { useAct } from "./act";
import { useFocusBack } from "./focus-back";
import { ui } from "./ui";

/**
 * Sends a pasted key. When the payments that are here belong to another account, nothing has happened yet, and somebody says
 * first what becomes of them. `question` belongs into the page next to the form, not into it.
 */
export function useKey(name: string, link: (form: FormData) => Promise<Result<Partial<Others>>>, done: () => void) {
  const { busy, error, setError, act } = useAct(), [asked, setAsked] = useState<{ form: FormData } & Others | null>(null), [open, setOpen] = useState(false), { focus, left } = useFocusBack();
  const send = (form: FormData) => act(() => link(form), ({ others, mixes, keeps }) => { if (others) { setAsked({ form, others, mixes: !!mixes, keeps }); setOpen(true); } else { left(); setOpen(false); done(); } });
  const answer = (old: Old) => { asked!.form.set("old", old); send(asked!.form); }, words = asked && otherWords(name, asked), one = asked?.others === 1;
  // What was asked stays until the next time, so the words do not change while the window closes.
  const question = <Dialog open={open} onOpenChange={next => { setOpen(next); setError(undefined); }}>
    <DialogContent title={words?.title ?? ""} description={words?.text} {...focus}>
      <div className={ui.form}>{error && <Alert tone="danger" title={error} />}
        <div className={ui.row}>{!asked?.mixes && <Button disabled={busy} onClick={() => answer("keep")}>{one ? "Keep it" : "Keep them"}</Button>}
          {!asked?.keeps && <Button variant="danger" disabled={busy} onClick={() => answer("drop")}>{one ? "Take it out" : "Take them out"}</Button>}<DialogClose asChild><Button variant="secondary" disabled={busy}>{asked?.mixes && asked.keeps ? "Close" : "Cancel"}</Button></DialogClose></div></div>
    </DialogContent>
  </Dialog>;
  return { busy, /** What stands in the window is not said a second time below it. */ error: open ? undefined : error, send, question };
}
