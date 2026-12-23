"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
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
import { Notice } from "./notice";
import { useKey } from "./other-account";
import { useService, useToast } from "./providers";
import { cx, Table, ui } from "./ui";
import { useRefresh } from "./use-refresh";

export interface StripeRow { key: string; test: boolean; /** Still reading what happened before today. */ reading: boolean; /** Asked for, and its turn has not come yet. */ waiting: boolean; said: string; error: string | null; /** Nothing is wrong with the key. The workspace takes nothing in, and `error` says why. */ stopped: boolean; /** What becomes of a failure. */ again: string; lines: { label: string; count: number | null; note?: string }[] }

/** One page in Stripe, one field here. */
export function ConnectStripe({ siteId, keyPage, rights, again, onDone }: { siteId: string; keyPage: string; rights: string[]; again?: boolean; onDone?: () => void }) {
  const { hosted } = useService(), toast = useToast(), form = useRef<HTMLFormElement>(null);
  const { busy, error, send, question } = useKey("Stripe", data => linkStripe(siteId, data), () => {
    // A service may have to wait until there is room, and the card says which it is.
    toast("Stripe is connected", hosted ? undefined : "Reading what happened so far."); form.current?.reset(); if (onDone) onDone(); else document.getElementById("content")?.focus({ preventScroll: true });
  });
  return <>{question}<form ref={form} className={cx(ui.card, ui.form)} onSubmit={event => { event.preventDefault(); send(new FormData(event.currentTarget)); }}>
    <ol className={ui.numbered}>
      <li><strong>Make a key that can only read</strong>
        <p className={ui.hint}>The page in Stripe opens with the permissions it needs already ticked. Change nothing, and press Create key.</p>
        <div className={ui.row}><LinkButton href={keyPage} external variant="secondary" size="md">Open Stripe</LinkButton></div>
        <details><summary className={ui.link}>Nothing is ticked?</summary><p className={ui.hint}>Then set these to Read by hand, and leave everything else at None: {new Intl.ListFormat("en").format(rights)}.</p></details>
      </li>
      <li><strong>Paste it here</strong><PasswordField label="Restricted key" name="key" placeholder="rk_live_..." autoComplete="off" description="It is stored encrypted, and not shown again." required /></li>
    </ol>
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy}>{again ? "Use this key" : "Connect Stripe"}</Button>{again && <Button variant="ghost" disabled={busy} onClick={onDone}>Cancel</Button>}</div>
  </form></>;
}

/** How the connection is doing, and how far the first read has come. */
export function StripeCard({ siteId, state, keyPage, rights, locked, plan }: { siteId: string; state: StripeRow; keyPage: string; rights: string[]; /** The workspace is closed for now, so nothing but disconnecting is left. */ locked?: boolean; /** Where a plan is chosen, when that would help. */ plan?: string }) {
  const { busy, act } = useAct(), { hosted } = useService(), toast = useToast(), router = useRouter(), [changing, setChanging] = useState(false), [leaving, setLeaving] = useState(false), [watched] = useState(hosted && state.reading && !state.stopped), actions = useRef<HTMLDivElement>(null);
  // A service gives everybody a turn after the other, so there is nothing new more often than that. After a failure somebody can ask again there, and the old error stands until the answer is here.
  const moving = !state.stopped && (hosted && state.waiting || (state.reading || state.waiting) && !state.error);
  useRefresh(moving ? (hosted ? 5_000 : 2_000) : hosted && !locked && state.error ? 30_000 : null);
  const ask = () => act(() => askStripe(siteId), result => toast(result.later ? "Stripe is asked in a moment" : result.busy ? "It is being read right now" : "Up to date"), reason => { toast(hosted ? "Stripe cannot be asked right now" : "Stripe could not be read", reason); router.refresh(); });
  return <div className={ui.stack}>
    <div className={ui.group}>
      <div className={ui.item}><div className={ui.itemText}><strong>{state.test ? "Stripe sandbox" : "Stripe"}</strong><span className={ui.hint}>{state.said}</span></div>
        <div ref={actions} className={ui.itemActions}>{state.stopped ? <Badge tone="warning">Waiting</Badge> : state.error ? <Badge tone="danger">Failing</Badge> : <Badge tone="success">On</Badge>}
          {!locked && <Button variant="secondary" size="sm" loading={busy} onClick={ask}>Ask now</Button>}
          <DropdownMenu label="Manage" name="Manage Stripe" items={[...(locked ? [] : [{ label: "Use another key", disabled: changing, onSelect: () => setChanging(true) }]), { label: "Disconnect", destructive: true, separatorBefore: !locked, onSelect: () => setLeaving(true) }]} /></div></div>
      <details className={cx(ui.item, ui.reads)} open={(state.reading && !state.stopped) || watched || undefined}><summary className={ui.link}>What it read</summary><Table label="What was read from Stripe" head={[{ label: "What" }, { label: "How many", num: true }]}>{state.lines.map(line => <tr key={line.label}><td>{line.label}{line.note && <span className={ui.cellSub}>{line.note}</span>}</td><td className={ui.num}>{line.count === null ? "Not yet" : count(line.count)}</td></tr>)}</Table></details>
    </div>
    {state.error && (state.stopped ? <Notice tone="warning" title="Nothing is read from Stripe right now" action={plan && <LinkButton href={plan} variant="secondary">See the plans</LinkButton>}>{state.error}</Notice> : <Alert tone="danger" title="Stripe could not be read">{state.error} {state.again}</Alert>)}
    {changing && <ConnectStripe siteId={siteId} keyPage={keyPage} rights={rights} again onDone={() => { setChanging(false); actions.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus(); }} />}
    <ConfirmDialog open={leaving} onOpenChange={setLeaving} title="Disconnect Stripe?" confirm="Disconnect" done="Stripe disconnected" action={() => unlinkStripe(siteId)}
      text={state.test ? "The key is removed, and so are the payments and subscriptions from the sandbox." : "The key is removed. Payments and refunds that were read stay. Subscriptions leave, because nobody would say when one ends. Connecting again brings them back."} />
  </div>;
}
