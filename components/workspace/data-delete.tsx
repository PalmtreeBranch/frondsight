"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { deleteWorkspace, removeSite } from "@/app/actions/workspace";
import type { Result } from "@/app/actions/run";
import { useAct } from "@/components/app/act";
import { useService, useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { ALONE_DAYS, CLOSE_DAYS } from "@/lib/billing/plans.ts";
import { several } from "@/lib/format.ts";
import styles from "./data.module.css";

interface Gone { id: string; name: string; /** For how many days there are copies, when there are any. */ backups?: number; /** What stays behind at the domain of its owner. */ left?: string }

/** `plan` says whether the workspace has one that goes on. */
export function DeleteSite({ id, name, backups, plan, left }: Gone & { plan: boolean }) {
  return <Delete what="site" name={name} backups={backups} lead="It closes at once. Nobody can open it any more, and it takes in nothing." points={[plan && "The workspace keeps its plan, at the same price.", !!left && left]} action={typed => removeSite(id, typed)} />;
}
/** `paid` is what becomes of the money, when there is a plan. */
export function DeleteWorkspace({ id, name, email, backups, paid, left }: Gone & { email: string; paid?: string }) {
  const router = useRouter();
  return <Delete what="workspace" name={name} email={email} backups={backups} lead="It closes at once, with all of its sites. Nobody can open it any more, and it takes in nothing."
    points={[paid !== undefined && `Its plan ends too, and nothing more is charged. ${paid}`, `People keep their own accounts. Whoever is in no other workspace for ${ALONE_DAYS} days loses theirs.`, !!left && left]} action={(typed, password) => deleteWorkspace(id, typed, password)} then={() => router.replace("/")} />;
}

/** Says what goes and when, and asks for its name. With an address also for the password of whoever has it, because that ends everything. */
function Delete({ what, name, email, backups, lead, points, action, then }: { what: "site" | "workspace"; name: string; email?: string; backups?: number; lead: string; points: (string | false)[]; action: (typed: string, password: string) => Promise<Result>; then?: () => void }) {
  const [open, setOpen] = useState(false), [typed, setTyped] = useState(""), { busy, error, setError, act } = useAct(), { support } = useService(), toast = useToast(), gone = useRef(false);
  return <Dialog open={open} onOpenChange={next => { if (busy) return; setOpen(next); setTyped(""); setError(undefined); }}>
    <DialogTrigger asChild><Button variant={email ? "danger" : "secondary"} size="sm" aria-label={`Delete ${email ? "this workspace" : name}`}>Delete</Button></DialogTrigger>
    {/* Its button leaves with the row, so the page itself takes the focus. */}
    <DialogContent title={`Delete the ${what} ${name}?`} description={lead} onCloseAutoFocus={event => { if (!gone.current) return; event.preventDefault(); document.querySelector("main")?.focus({ preventScroll: true }); }}>
      <form className={cx(ui.form, styles.names)} onSubmit={event => { event.preventDefault(); const given = String(new FormData(event.currentTarget).get("password") ?? ""); act(() => action(typed, given), () => { gone.current = true; setOpen(false); toast(`The ${what} ${name} is deleted`); then?.(); }); }}>
        <ul className={ui.bullets} style={{ paddingTop: 0 }}>{[`${several(CLOSE_DAYS, "day")} later its data is deleted for good.${support ? ` Until then you can write to ${support} to get it back.` : ""}`, !!backups && `Copies in our backups are gone ${several(backups, "day")} after that at the latest.`, ...points].map(point => point && <li key={point}>{point}</li>)}</ul>
        <Input label={`Write "${name}" to confirm`} value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
        {/* Without the address a browser takes the name above for that of the user, and keeps the password with it. */}
        {email && <><input className={ui.unseen} type="email" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" /><PasswordField label="Current password" name="password" autoComplete="current-password" required /></>}
        {error && <Alert tone="danger" title={error} />}
        <div className={ui.row}><Button type="submit" variant="danger" loading={busy} disabled={typed.trim() !== name}>Delete this {what}</Button><DialogClose asChild><Button variant="secondary" disabled={busy}>Cancel</Button></DialogClose></div>
      </form>
    </DialogContent>
  </Dialog>;
}
