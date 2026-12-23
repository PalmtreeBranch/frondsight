"use client";
import { useState, type ReactNode } from "react";
import { countImport, goOnImport, undoImport } from "@/app/actions/imports";
import { useAct } from "@/components/app/act";
import { ConfirmButton } from "@/components/app/confirm";
import { useToast } from "@/components/app/providers";
import { cx, ui } from "@/components/app/ui";
import { useRefresh } from "@/components/app/use-refresh";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { Textarea } from "@/components/arc/textarea/textarea";

export interface ImportRow {
  id: number; title: string; said: string; notes: string[]; state: "ready" | "moving" | "waiting" | "stopped" | "leaving"; error: string | null;
  /** What happens when nobody does anything. */ ends: string | null; /** Whether it can count with what is there. */ enough: boolean; byKey: boolean; google: boolean; /** What the question before taking it back says. */ goes: string;
}
const BADGES = { ready: ["success", "In"], moving: ["info", "On its way"], waiting: ["warning", "Not complete"], stopped: ["danger", "Stopped"], leaving: ["warning", "Going"] } as const;

/** Everything that was brought in, how far it is, and what can be done with it. */
export function ImportList({ siteId, editable, ask, rows }: { siteId: string; editable: boolean; /** Whom to ask, for somebody who may not take away what counts already. */ ask?: ReactNode; rows: ImportRow[] }) {
  useRefresh(rows.some(({ state }) => state === "moving" || state === "leaving") ? 5_000 : null);
  return <div className={ui.stack}>{rows.map(row => <One key={row.id} siteId={siteId} editable={editable} ask={ask} row={row} />)}</div>;
}

function One({ siteId, editable, ask, row }: { siteId: string; editable: boolean; ask?: ReactNode; row: ImportRow }) {
  const { busy, error, act } = useAct(), toast = useToast(), [key, setKey] = useState(""), [tone, label] = BADGES[row.state];
  return <div className={ui.stack}>
    <div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>{row.title}</strong><span className={ui.hint}>{row.said}</span></div>
      <div className={ui.itemActions}><Badge tone={tone}>{label}</Badge>
        {editable && row.state !== "leaving" && <ConfirmButton ask={row.state === "ready" ? ask : undefined} title={`Take ${row.title} back?`} text={row.goes} confirm="Take it back" done="It is out of your reports" action={() => undoImport(siteId, row.id)}>Take back</ConfirmButton>}</div></div></div>
    {row.notes.map(text => <p key={text} className={ui.hint}>{text}</p>)}
    {row.error && row.state === "moving" && <p className={ui.hint}>{row.error} It tries again by itself.</p>}
    {row.state === "stopped" && <Alert tone="danger" title={row.error ?? "It cannot go on by itself."}>{row.ends}</Alert>}
    {editable && row.state === "stopped" && <form className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); act(() => goOnImport(siteId, row.id, key), () => { setKey(""); toast("It goes on"); }); }}>
      {row.byKey && (row.google ? <Textarea label="Another key, if this one no longer works" rows={3} value={key} onChange={event => setKey(event.target.value)} spellCheck={false} autoComplete="off" style={{ fontFamily: "var(--font-code)" }} /> : <PasswordField label="Another token, if this one no longer works" value={key} onChange={event => setKey(event.target.value)} autoComplete="off" />)}
      {error && <Alert tone="danger" title={error} />}
      <div className={ui.row}><Button type="submit" loading={busy}>{key.trim() ? "Go on with this key" : "Try again"}</Button>{row.enough && <Button variant="secondary" disabled={busy} onClick={() => act(() => countImport(siteId, row.id), () => toast("What is there counts now"))}>Use what is there</Button>}</div>
    </form>}
  </div>;
}
