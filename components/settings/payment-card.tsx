"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { askProvider, askStripe, linkProvider, linkStripe, readEverythingAgain, saveProviderSecret, saveStripe, unlinkProvider, unlinkStripe } from "@/app/actions/payments";
import { useAct } from "@/components/app/act";
import { ConfirmButton, ConfirmDialog } from "@/components/app/confirm";
import { LinkButton } from "@/components/app/link-button";
import { Notice } from "@/components/app/notice";
import { useKey } from "@/components/app/other-account";
import { useService, useToast } from "@/components/app/providers";
import { cx, Table, ui } from "@/components/app/ui";
import { useRefresh, useReload } from "@/components/app/use-refresh";
import { Alert } from "@/components/arc/alert/alert";
import { Badge, type BadgeTone } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { CopyButton } from "@/components/arc/copy-button/copy-button";
import { Input } from "@/components/arc/input/input";
import { PasswordField } from "@/components/arc/password-field/password-field";
import { count } from "@/lib/format.ts";
import type { Choice } from "@/lib/payments/sold.ts";
import { TEST_VERSION } from "@/lib/payments/words.ts";
import styles from "./payments.module.css";
import { OnlySome } from "./products";

export interface Guide { id: string; name: string; fields: { name: string; label: string; example: string; secret: boolean }[]; /** Where the key is made over there. */ page: string | null; /** What the button that opens that page says. */ make: string; steps: string[]; /** The long way, for the day on which the page does not open filled in. */ byHand: string[]; /** Nobody has compared it with a real account. */ untried: boolean }
export type Badges = { label: string; tone?: BadgeTone }[];
export interface HookRow {
  set: boolean; /** How soon it speaks up, where we made it over there by ourselves and there is nothing to do. */ made: string | null; /** Whether it works, where anybody can tell. */ said: string | null; intro: string | null; steps: string[]; address: string; events: string[];
  /** The secret to paste over there, where it is made here. */ secret: string | null; ours: boolean; example: string | null; /** Whether anybody can reach us from outside. */ reachable: boolean; /** What else has to be done for it. */ after: string | null;
}
/** What somebody has to do something about. */
export interface Help { title: string; text: ReactNode; /** Nothing comes in because of it. */ bad?: boolean; /** It is answered in the list of products. */ choose?: boolean }
export interface PaymentRow {
  guide: Guide; /** The shop that the key belongs to, in the provider's words. */ shop: string | null; connected: boolean; /** Connected with a key, and not only through its webhook. */ key: boolean; badges: Badges; said: string | null;
  helps: Help[]; /** What is good to know. */ notes: ReactNode[]; hook: HookRow | null; sandbox: boolean; /** After how many milliseconds there may be something new to show. */ every: number | null; reads: { label: string; count: number | null; note?: string }[];
  /** The products to choose from, for whoever may choose. */ choice: Choice | null; /** Who can, for somebody who may do all the rest. */ chooses: ReactNode; /** What a payment without a product is over there. */ nameless: string | null; /** Another site counts the same account, and nobody has said which products belong to which. */ shared: boolean;
}

export const Copyable = ({ value }: { value: string }) => <div className={ui.address}><span>{value}</span><CopyButton value={value} label="Copy" variant="plain" /></div>;

/** A page to open is a link in its step, and what has to be copied stands on a line of its own. */
const Step = ({ text, address }: { text: string; address?: string }) => { const [words, behind] = address ? text.split(address) : [text]; return <>{words.split(/(https:\/\/[^\s,]+[^\s,.])/).map((part, index) => (index % 2 === 0 ? part : <a key={index} className={ui.link} href={part} target="_blank" rel="noreferrer">{part.slice(8)}</a>))}{behind !== undefined && <><Copyable value={address!} />{behind}</>}</>; };

/** The page over there, the steps on it, and the fields for what it gives. */
function KeyForm({ siteId, guide, again, onDone }: { siteId: string; guide: Guide; again?: boolean; onDone: (connected: boolean) => void }) {
  const { hosted } = useService(), toast = useToast(), { id, name } = guide;
  // A service may have to wait until there is room, and the row says which it is.
  const { busy, error, send, question } = useKey(name, data => (id === "stripe" ? linkStripe(siteId, data) : linkProvider(siteId, id, data)), () => { toast(again ? `The new key of ${name} is in use` : `${name} is connected`, hosted ? undefined : "Reading what happened so far."); onDone(true); });
  return <>{question}<form className={ui.form} onSubmit={event => { event.preventDefault(); send(new FormData(event.currentTarget)); }}>
    {guide.page && <div className={ui.row}><LinkButton href={guide.page} external variant="secondary" size="md">{guide.make}</LinkButton><span className={ui.hint}>Opens {name} in a new tab.</span></div>}
    <ol className={cx(ui.numbered, styles.steps)}>{guide.steps.map(step => <li key={step}><Step text={step} /></li>)}</ol>
    {guide.byHand.length > 0 && <details><summary className={ui.link}>The page looks different?</summary><ol className={cx(ui.numbered, styles.steps, styles.byHand)}>{guide.byHand.map(step => <li key={step}><Step text={step} /></li>)}</ol></details>}
    {guide.fields.map(({ name, label, example, secret }) => (secret ? <PasswordField key={name} name={name} label={label} placeholder={example} autoComplete="off" description="It is stored encrypted, and not shown again." required /> : <Input key={name} name={name} label={label} placeholder={example} autoComplete="off" required />))}
    {guide.untried && !again && <p className={ui.hint}>{TEST_VERSION}</p>}
    {error && <Alert tone="danger" title={error} />}
    <div className={ui.row}><Button type="submit" loading={busy}>{again ? "Use this key" : `Connect ${name}`}</Button>{again && <Button variant="ghost" disabled={busy} onClick={() => onDone(false)}>Cancel</Button>}</div>
  </form></>;
}

/** For whoever wants a payment to be here the moment it happens. */
function Hook({ siteId, id, name, hook, alone }: { siteId: string; id: string; name: string; hook: HookRow; /** There is no key beside it. */ alone: boolean }) {
  const { busy, error, act } = useAct(), toast = useToast();
  if (hook.made) return <p className={ui.hint}>{hook.made} {hook.said}</p>;
  const save = (data: FormData, then: () => void) => act(() => (id === "stripe" ? saveStripe(siteId, data) : saveProviderSecret(siteId, id, data)), then);
  return <div className={styles.part}>
    {hook.set && hook.said && <p className={ui.hint}>{hook.said}</p>}
    <details open={(alone && hook.set) || undefined}><summary className={ui.link}>{hook.set ? "How the webhook is set up" : "Set up a webhook"}</summary><div className={cx(ui.form, styles.inside)}>
      {hook.intro && <p className={ui.hint}>{hook.intro}</p>}
      {!hook.reachable && <Alert tone="info" title={`${name} cannot reach this address`}>It has to be on the internet and begin with https, so one on your own computer does not work.{alone ? "" : " Payments are read without a webhook as well, only later."}</Alert>}
      <ol className={cx(ui.numbered, styles.steps)}>{hook.steps.map(step => <li key={step}><Step text={step} address={hook.address} />
        {/events that stand here/.test(step) && <CodeBlock language="text" filename="Events" code={hook.events.join("\n")} />}{/secret that stands here/.test(step) && hook.secret && <Copyable value={hook.secret} />}</li>)}</ol>
      {hook.after && <p className={ui.hint}>{hook.after}</p>}
      {!hook.ours && <form className={ui.form} onSubmit={event => { event.preventDefault(); const form = event.currentTarget; save(new FormData(form), () => { toast(hook.set ? "The new secret is saved" : "The webhook is set up"); form.reset(); }); }}>
        <PasswordField label={hook.set ? "New signing secret" : "Signing secret"} name="secret" placeholder={hook.example ?? undefined} autoComplete="off" description={hook.set ? "One is saved. A new one takes its place." : "It is stored encrypted, and not shown again."} required />
        {error && <Alert tone="danger" title={error} />}
        <div className={ui.row}><Button type="submit" variant="secondary" loading={busy}>Save secret</Button>
          {hook.set && id === "stripe" && <ConfirmButton size="md" title="Disconnect the webhook?" text="It no longer brings payments and refunds. What has been recorded stays. Remove the endpoint in Stripe too, so it stops trying." confirm="Disconnect" done="Webhook disconnected" action={() => saveStripe(siteId, new FormData())}>Disconnect the webhook</ConfirmButton>}</div>
      </form>}
    </div></details>
  </div>;
}

/** One provider: how it is doing at a glance, and behind one button all that can be done with it. */
export function PaymentCard({ siteId, row, editable, locked, first }: { siteId: string; row: PaymentRow; editable: boolean; /** The workspace is closed for now, so nothing but disconnecting is left. */ locked: boolean; /** A link has led to this one. */ first: boolean }) {
  const { guide: { id, name }, key, hook } = row, { hosted } = useService(), reload = useReload(), toast = useToast(), { busy, act } = useAct(), panel = useId();
  const [open, setOpen] = useState(first && editable && !locked), [changing, setChanging] = useState(false), [leaving, setLeaving] = useState(false), [choosing, setChoosing] = useState(false), [led, setLed] = useState(0), [asking, setAsking] = useState<"new" | "all">("new"), [had, setHad] = useState(key), products = useRef<HTMLElement>(null), button = useRef<HTMLButtonElement>(null), other = useRef<HTMLButtonElement>(null), was = useRef(key);
  // Once a key is in, or gone, the form that brought it has done its work. Where another site counts the same account, the next question is which products belong here.
  if (had !== key) { setHad(key); setOpen(key && row.shared); setChoosing(key && row.shared); setChanging(false); }
  useRefresh(row.every);
  useEffect(() => { if (first) button.current?.scrollIntoView({ block: "center" }); }, [first]);
  // The row has moved up to those that are connected, and whoever connected it goes with it.
  useEffect(() => { if (key && !was.current) { button.current?.focus({ preventScroll: true }); button.current?.scrollIntoView({ block: "nearest" }); } was.current = key; }, [key]);
  useEffect(() => { if (led) { products.current?.focus({ preventScroll: true }); products.current?.scrollIntoView({ block: "center" }); } }, [led]);
  const ask = () => { setAsking("new"); act<{ busy?: boolean; later?: boolean }>(() => (id === "stripe" ? askStripe(siteId) : askProvider(siteId, id)), result => toast(id !== "stripe" || result.later ? `${name} is asked in a moment` : result.busy ? "It is being read right now" : "Up to date"), reason => { toast(id !== "stripe" || hosted ? `${name} cannot be asked right now` : `${name} could not be read`, reason); void reload(); }); };
  // Nobody chooses products in a workspace that is closed.
  const helps = row.helps.filter(({ choose }) => !choose || !locked), again = () => { setAsking("all"); act(() => readEverythingAgain(siteId, id), () => toast("Everything is read again", "This goes on in the background."), reason => toast("It is not read again now", reason)); };
  return <div className={styles.provider}>
    <div className={styles.head}>
      <div className={styles.names}><strong>{name}{row.shop && `, ${row.shop}`}</strong>{row.connected ? row.badges.map(({ label, tone }) => <Badge key={label} size="sm" tone={tone ?? "neutral"}>{label}</Badge>) : <span className={ui.hint}>Not connected</span>}</div>
      {editable && (locked ? <Button variant="secondary" size="sm" aria-label={`Disconnect ${name}`} onClick={() => setLeaving(true)}>Disconnect</Button>
        : <Button ref={button} variant="secondary" size="sm" aria-label={`${open ? "Close" : row.connected ? "Manage" : "Connect"} ${name}`} aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => { setOpen(!open); setChanging(false); }}>{open ? "Close" : row.connected ? "Manage" : "Connect"}</Button>)}
    </div>
    {row.said && <p className={styles.text}>{row.said}</p>}
    {helps.length > 0 && <div className={styles.helps}>{helps.map(({ title, text, bad, choose }) => (!choose ? <Alert key={title} tone={bad ? "danger" : "warning"} title={title}>{text}</Alert>
      : <Notice key={title} tone="warning" title={title} action={<Button variant="secondary" size="sm" onClick={() => { setOpen(true); setChanging(false); setChoosing(true); setLed(led + 1); }}>Choose</Button>}>{text}</Notice>))}</div>}
    {row.notes.length > 0 && <div className={styles.text}>{row.notes.map((note, index) => <div key={index}>{note}</div>)}</div>}
    {open && <div id={panel} className={styles.panel}>
      {!key ? <KeyForm siteId={siteId} guide={row.guide} onDone={() => {}} /> : <>
        <div className={ui.row}>
          <Button variant="secondary" size="sm" loading={busy && asking === "new"} disabled={busy} onClick={ask}>Ask now</Button>
          <Button variant="secondary" size="sm" loading={busy && asking === "all"} disabled={busy} onClick={again}>Read everything again</Button>
          <Button ref={other} variant="secondary" size="sm" aria-expanded={changing} onClick={() => setChanging(!changing)}>Use another key</Button>
          <Button variant="ghost" size="sm" onClick={() => setLeaving(true)}>Disconnect</Button>
        </div>
        <p className={ui.hint}>Ask now looks for what is new. Read everything again goes through all of it since your first day, once an hour at most: nothing counts twice, and payments that you chose to ignore stay out.</p>
        {changing && <div className={styles.part}><KeyForm siteId={siteId} guide={row.guide} again onDone={() => { setChanging(false); other.current?.focus(); }} /></div>}
        {(row.choice || row.chooses) && <details open={choosing} onToggle={event => setChoosing(event.currentTarget.open)}><summary ref={products} className={ui.link}>Only some products</summary>
          {choosing && (row.choice ? <OnlySome siteId={siteId} id={id} choice={row.choice} nameless={row.nameless} /> : <p className={cx(ui.hint, styles.inside)}>{row.chooses}</p>)}</details>}
      </>}
      {hook && <Hook siteId={siteId} id={id} name={name} hook={hook} alone={!key} />}
      {row.reads.length > 0 && <details><summary className={ui.link}>What it read</summary><div className={styles.reads}><Table label={`What was read from ${name}`} head={[{ label: "What" }, { label: "How many", num: true }]}>{row.reads.map(line => <tr key={line.label}><td>{line.label}{line.note && <span className={ui.cellSub}>{line.note}</span>}</td><td className={ui.num}>{line.count === null ? "Not yet" : count(line.count)}</td></tr>)}</Table></div></details>}
      {row.guide.untried && key && <p className={ui.hint}>{TEST_VERSION}</p>}
    </div>}
    <ConfirmDialog open={leaving} onOpenChange={setLeaving} title={`Disconnect ${name}?`} confirm="Disconnect" done={`${name} disconnected`} action={() => (!key ? saveStripe(siteId, new FormData()) : id === "stripe" ? unlinkStripe(siteId) : unlinkProvider(siteId, id))}
      text={!key ? "Its webhook no longer brings payments and refunds. What has been recorded stays. Remove the endpoint in Stripe too, so it stops trying." : row.sandbox ? "The key is removed, and so are the payments and subscriptions from the sandbox." : "The key is removed. Payments and refunds that were read stay. Subscriptions leave, because nobody would say when one ends. Connecting again brings them back."} />
  </div>;
}
