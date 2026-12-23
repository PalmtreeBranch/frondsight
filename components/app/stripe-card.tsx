"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { askStripe, linkStripe, unlinkStripe } from "@/app/actions/payments";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { count } from "@/lib/format.ts";
import { useAct } from "./act";
import { ConfirmDialog } from "./confirm";
import { LinkButton } from "./link-button";
import { useService, useToast } from "./providers";
import { cx, Table, ui } from "./ui";

export interface StripeRow { key: string; test: boolean; /** Still reading what happened before today. */ reading: boolean; /** Asked for, and its turn has not come yet. */ waiting: boolean; said: string; error: string | null; /** Nothing is wrong with the key. The workspace takes nothing in, and `error` says why. */ stopped: boolean; lines: { label: string; count: number | null; note?: string }[] }

/** One page in Stripe, one field here. */
export function ConnectStripe({ siteId, keyPage, rights, again, onDone }: { siteId: string; keyPage: string; rights: string[]; again?: boolean; onDone?: () => void }) {
  const { busy, error, act } = useAct(), toast = useToast();
  return <form className={cx(ui.card, ui.form)} onSubmit={event => {
    event.preventDefault(); const form = event.currentTarget, data = new FormData(form);
    act(() => linkStripe(siteId, data), () => { toast("Stripe is connected", "Reading what happened so far."); form.reset(); onDone?.(); });
  }}>
    <ol className={ui.numbered}>
      <li><strong>Make a key that can only read</strong>
        <p className={ui.hint}>The page in Stripe opens with the eight permissions it needs already ticked. Change nothing, and press Create key.</p>
        <div className={ui.row}><LinkButton href={keyPage} external variant="secondary" size="md">Open Stripe</LinkButton></div>
        <details><summary className={ui.link}>Nothing is ticked?</summary><p className={ui.hint}>Then set these to Read by hand, and leave everything else at None: {new Intl.ListFormat("en").format(rights)}.</p></details>
      </li>
      <li><strong>Paste it here</strong><PasswordField label="Restricted key" name="key" placeholder="rk_live_..." autoComplete="off" description="It is stored encrypted, and not shown again." required /></li>
    </ol>
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy}>{again ? "Use this key" : "Connect Stripe"}</Button>{again && <Button variant="ghost" disabled={busy} onClick={onDone}>Cancel</Button>}</div>
  </form>;
}

/** How the connection is doing, and how far the first read has come. */
export function StripeCard({ siteId, state, keyPage, rights }: { siteId: string; state: StripeRow; keyPage: string; rights: string[] }) {
  const { busy, act } = useAct(), toast = useToast(), router = useRouter(), [changing, setChanging] = useState(false), [leaving, setLeaving] = useState(false), moving = (state.reading || state.waiting) && !state.error, { hosted } = useService();
  useEffect(() => { if (!moving) return; // A service gives everybody a turn after the other, so there is nothing new more often than that.
    const timer = setInterval(() => router.refresh(), hosted ? 5000 : 2000); return () => clearInterval(timer); }, [moving, hosted, router]);
  const ask = () => act(() => askStripe(siteId), result => toast(result.later ? "Stripe is asked in a moment" : result.busy ? "It is being read right now" : "Up to date"), reason => { toast("Stripe could not be read", reason); router.refresh(); });
  return <div className={ui.stack}>
    <div className={ui.group}>
      <div className={ui.item}><div className={ui.itemText}><strong>{state.test ? "Stripe sandbox" : "Stripe"}</strong><span className={ui.hint}>{state.said}</span></div>
        <div className={ui.itemActions}>{state.stopped ? <Badge tone="warning">Waiting</Badge> : state.error ? <Badge tone="danger">Failing</Badge> : <Badge tone="success">On</Badge>}
          <Button variant="secondary" size="sm" loading={busy} onClick={ask}>Ask now</Button>
          <DropdownMenu label="Manage" name="Manage Stripe" items={[{ label: "Use another key", disabled: changing, onSelect: () => setChanging(true) }, { label: "Disconnect", destructive: true, separatorBefore: true, onSelect: () => setLeaving(true) }]} /></div></div>
      <details className={cx(ui.item, ui.reads)} open={state.reading || undefined}><summary className={ui.link}>What it read</summary><Table label="What was read from Stripe" head={[{ label: "What" }, { label: "How many", num: true }]}>{state.lines.map(line => <tr key={line.label}><td>{line.label}{line.note && <span className={ui.cellSub}>{line.note}</span>}</td><td className={ui.num}>{line.count === null ? "Not yet" : count(line.count)}</td></tr>)}</Table></details>
    </div>
    {state.error && (state.stopped ? <Alert tone="warning" title="Nothing is read from Stripe right now">{state.error}</Alert> : <Alert tone="danger" title="Stripe could not be read">{state.error} It is tried again by itself.</Alert>)}
    {changing && <ConnectStripe siteId={siteId} keyPage={keyPage} rights={rights} again onDone={() => setChanging(false)} />}
    <ConfirmDialog open={leaving} onOpenChange={setLeaving} title="Disconnect Stripe?" confirm="Disconnect" done="Stripe disconnected" action={() => unlinkStripe(siteId)}
      text={state.test ? "The key is removed, and so are the payments and subscriptions from the sandbox." : "The key is removed. Payments and refunds that were read stay. Subscriptions leave, because nobody would say when one ends. Connecting again brings them back."} />
  </div>;
}
