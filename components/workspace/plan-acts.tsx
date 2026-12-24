"use client";
import { unstable_rethrow } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { askChange, goToCheckout, goToPortal, resumePlan, stopPlan, switchPlan } from "@/app/actions/plan";
import type { Result } from "@/app/actions/run";
import { useAct } from "@/components/app/act";
import { LinkButton } from "@/components/app/link-button";
import { useService, useToast } from "@/components/app/providers";
import { cx, Section, ui } from "@/components/app/ui";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import type { Change } from "@/lib/billing/billing.ts";
import type { Offer, Step } from "@/lib/billing/plan-view.ts";
import type { Interval } from "@/lib/billing/plans.ts";
import { count, money } from "@/lib/format.ts";
import styles from "./plan-offers.module.css";
import { Price } from "./plan-price";

/** Says in the address that somebody comes from Stripe. With it the page asks there how things stand before it shows anything. */
const fromStripe = (yes: boolean) => { const address = new URL(location.href); if (yes) address.searchParams.set("from", "stripe"); else address.searchParams.delete("from"); if (address.href !== location.href) history.replaceState(null, "", address); };
/** Goes to a page of Stripe. The button stays busy until this page is gone, and the back button leads to one that asks Stripe. */
function useLeave() {
  const [leaving, setLeaving] = useState(false);
  return [leaving, (address: string) => { setLeaving(true); fromStripe(true); location.assign(address); }] as const;
}
/** For the way back. The first look has asked Stripe, and without this every other tab and every reload would ask again. Some browsers show the page as it was left, with a button that is busy for ever, so that one is loaded again. */
export function BackFromStripe() {
  useEffect(() => {
    // The router of a page that was just loaded listens to the address only after this.
    const timer = setTimeout(() => fromStripe(false)), back = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    addEventListener("pageshow", back);
    return () => { clearTimeout(timer); removeEventListener("pageshow", back); };
  }, []);
  return null;
}
/** Leads to the page of Stripe where an invoice is paid. */
export const PayLink = ({ address }: { address: string }) => <span onClickCapture={() => fromStripe(true)}><LinkButton plain href={address}>Pay</LinkButton></span>;

/** Is busy until there is an answer, and no longer. The page that is drawn again after a refusal can take as long as Stripe does, and beside "Stripe does not answer" nothing should look as if it did. */
function useAnswer() {
  const { error, setError, act } = useAct(), [busy, setBusy] = useState(false);
  return { busy, error, setError, act: <T extends object>(call: () => Promise<Result<T>>, then: (result: T) => void, failed: (error: string) => void = setError) => {
    setBusy(true); setError(undefined); act(call, result => { setBusy(false); then(result); }, problem => { setBusy(false); failed(problem); });
  } };
}
/** An answer that got lost says nothing about what was done, and here that can be a payment. */
const sure = <R,>(work: () => Promise<R>) => () => work().catch(problem => { unstable_rethrow(problem); return { ok: false as const, error: "The server did not answer. Look at the plan again before you try once more." }; });

/** Asks once before something happens to the plan. The way out is not called "Cancel", because beside "Cancel the plan" nobody could tell the two apart. */
function Ask({ title, text, confirm, danger, busy, held, error, done, onConfirm, children }: { title: string; text?: string; /** Without it there is nothing to agree to. */ confirm?: string; danger?: boolean; busy: boolean; /** It is being done, so this stays open until the end is known. */ held: boolean; error?: string; done: boolean; onConfirm: () => void; children?: ReactNode }) {
  const [open, setOpen] = useState(true), from = useRef<Element | null>(null), says = useId();
  return <Dialog open={open && !done} onOpenChange={next => { if (!held) setOpen(next); }}>
    <DialogContent title={title} description={text} {...(text ? {} : { "aria-describedby": says })} onOpenAutoFocus={() => { from.current = document.activeElement; }}
      // The button that opened this has often left with the old plan, and then the page itself takes the focus.
      onCloseAutoFocus={event => { event.preventDefault(); for (const target of [done ? null : from.current, document.querySelector("main")]) if (target instanceof HTMLElement) { target.focus({ preventScroll: true }); if (document.activeElement === target) return; } }}>
      <div className={ui.form}>
        {children && <div id={says} className={ui.stack} aria-live="polite">{children}</div>}
        {error && <Alert tone="danger" title={error} />}
        <div className={ui.row}>{confirm && <Button variant={danger ? "danger" : "primary"} loading={busy} onClick={onConfirm}>{confirm}</Button>}<DialogClose asChild><Button variant="secondary" disabled={held}>Go back</Button></DialogClose></div>
      </div>
    </DialogContent>
  </Dialog>;
}

const DOES = { cancel: { act: stopPlan, done: "Plan cancelled" }, end: { act: stopPlan, done: "Plan ended" }, keep: { act: resumePlan, done: "Plan kept" } };
interface Asked { does: keyof typeof DOES; label: string; asks?: string }

/** What can be done besides choosing another plan. */
export function PlanSteps({ workspaceId, steps }: { workspaceId: string; steps: Step[] }) {
  const { busy, error, act } = useAnswer(), [leaving, leave] = useLeave(), { support } = useService(), [asked, setAsked] = useState<Asked & { turn: number }>();
  return <>
    {steps.length > 0 && <div className={ui.row}>{steps.map(({ does, label, asks }) =>
      does === "write" ? <LinkButton key={does} plain size="md" href={`mailto:${support}`}>{label}</LinkButton>
        : does === "portal" ? <Button key={does} variant="secondary" loading={busy || leaving} onClick={() => act(() => goToPortal(workspaceId), ({ address }) => leave(address))}>{label}</Button>
        : <Button key={does} variant={does === "keep" ? "primary" : "secondary"} onClick={() => setAsked(last => ({ does, label, asks, turn: (last?.turn ?? 0) + 1 }))}>{label}</Button>)}</div>}
    {error && <Alert tone="danger" title={error} />}
    {asked && <StepDialog key={asked.turn} workspaceId={workspaceId} {...asked} />}
  </>;
}
function StepDialog({ workspaceId, does, label, asks }: Asked & { workspaceId: string }) {
  const { busy, error, act } = useAnswer(), [done, setDone] = useState(false), toast = useToast();
  return <Ask title={`${label}?`} text={asks} confirm={label} danger={does !== "keep"} busy={busy} held={busy} error={error} done={done} onConfirm={() => act(sure(() => DOES[does].act(workspaceId)), () => { setDone(true); toast(DOES[does].done); })} />;
}

/** Every size with its price, by the month or by the year. `costs` is what the one that runs costs, which can be another price than the one of today. */
export function PlanOffers({ workspaceId, offers, costs, needed, children }: { workspaceId: string; offers: Offer[]; costs: ReactNode; /** What there is now does not do any more. */ needed: boolean; /** What holds for every price. */ children: ReactNode }) {
  const { busy, error, setError, act } = useAnswer(), [leaving, leave] = useLeave(), { support } = useService(), now = offers.find(offer => offer.current), can = (does: Offer["does"]) => offers.some(offer => offer.does === does);
  const [interval, choose] = useState<Interval>(now?.interval ?? "month"), [pressed, setPressed] = useState<Offer>(), [asked, setAsked] = useState<{ turn: number; offer: Offer; label: string }>();
  const shown = offers.filter(offer => offer.interval === interval), open = shown.filter(offer => offer.does && offer.does !== "write");
  // What holds for every size that is not theirs stands once, above the table. On a phone it would push the buttons out of sight.
  const notes = new Set(shown.filter(offer => !offer.current && offer.does !== "write").map(offer => offer.note)), [same] = notes.size === 1 ? notes : [];
  // One button stands out: the smallest size that is enough.
  const fits = can("buy") || needed ? open.find(offer => !offer.small) : undefined;
  const press = (offer: Offer, label: string) => {
    if (offer.does === "change") return setAsked(last => ({ turn: (last?.turn ?? 0) + 1, offer, label }));
    setPressed(offer); act(() => goToCheckout(workspaceId, offer.plan, offer.interval), ({ address }) => leave(address));
  };
  return <>
    {/* It can say that there is something to pay first, and then the plans have gone. */}
    {error && !shown.length && <Alert tone="danger" title={error} />}
    {shown.length > 0 && <Section title={can("buy") ? "Choose a plan" : can("change") ? "Change the plan" : "Plans"} hint={same} action={<SegmentedControl label="How to pay" value={interval} onValueChange={value => { choose(value as Interval); setError(undefined); }} options={[{ value: "month", label: "By the month" }, { value: "year", label: "By the year" }]} />}>
      <div className={cx(ui.card, ui.flush, ui.tableScroll)} tabIndex={0} role="region" aria-label="Plans and prices"><table className={cx(ui.table, styles.offers)}>
        <thead><tr><th scope="col">Events a month</th><th scope="col">Price</th><th scope="col" aria-label="What you can do" /></tr></thead>
        <tbody>{shown.map(offer => {
          const { plan, events, does, note, small, current } = offer, mine = pressed?.plan === plan, going = busy || leaving, size = `${count(events)} events a month`, label = does === "buy" ? `Choose ${size}` : plan === now?.plan ? `Pay by the ${interval}` : `Change to ${size}`;
          return <tr key={plan} data-current={current || undefined}>
            <th scope="row">{count(events)}{[small, does && note !== same && note].map(text => text && <span key={text} className={styles.note}>{text}</span>)}{error && mine && <span role="alert" className={styles.note} style={{ color: "var(--danger)" }}>{error}</span>}</th>
            <td>{current ? costs : <Price text={`${money(offer.price, "EUR")} a ${interval}`} />}</td>
            <td>{current ? "Your plan" : does === "write" ? <a href={`mailto:${support}`}>Write to us</a>
              : does ? <Button variant={offer === fits ? "primary" : "secondary"} loading={going && mine} disabled={going && !mine} aria-label={label} onClick={() => press(offer, label)}>{does === "buy" ? "Choose" : plan === now?.plan ? label : "Change"}</Button>
              : note !== same && <span className={ui.hint}>{note}</span>}</td>
          </tr>; })}</tbody>
      </table></div>
      {children}
    </Section>}
    {asked && <ChangeDialog key={asked.turn} workspaceId={workspaceId} {...asked} />}
  </>;
}

interface Seen { change: Change; lines: string[] }
/** Says what a change leads to, and does exactly that. After an error it looks again before anybody can agree, because the amounts can be others by then. */
function ChangeDialog({ workspaceId, offer: { plan, interval }, label }: { workspaceId: string; offer: Offer; label: string }) {
  const looking = useAnswer(), changing = useAnswer(), [seen, setSeen] = useState<Seen>(), [leaving, leave] = useLeave(), [done, setDone] = useState(false), toast = useToast();
  const look = () => { setSeen(undefined); looking.act<Seen>(sure(() => askChange(workspaceId, plan, interval)), setSeen); };
  useEffect(look, []);
  const change = () => seen && changing.act(sure(() => switchPlan(workspaceId, plan, interval, seen.change)), ({ address }) => { if (address) return leave(address); setDone(true); toast("Plan changed"); }, error => { changing.setError(error); look(); });
  const nothing = looking.error, held = changing.busy || leaving, warning = seen?.change.warning;
  return <Ask title={`${label}?`} confirm={nothing ? undefined : seen && seen.change.due > 0 ? "Pay and change" : "Change the plan"} busy={!seen || held} held={held} error={nothing ?? changing.error} done={done} onConfirm={change}>
    {!nothing && (seen ? <>{seen.lines.filter(line => line !== warning).map(line => <p key={line}>{line}</p>)}{warning && <Alert tone="warning" title={warning} />}</> : <Skeleton label="Working out the amounts" lines={4} />)}
  </Ask>;
}
