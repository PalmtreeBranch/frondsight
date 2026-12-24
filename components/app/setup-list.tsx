"use client";
import { Tick02Icon } from "@hugeicons/core-free-icons";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { hideSetup } from "@/app/actions/site";
import { Button } from "@/components/arc/button/button";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Icon } from "@/components/arc/lib/icons";
import { an } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { STEPS, stepsDone, type SetupState } from "@/lib/setup-steps.ts";
import { useAct } from "./act";
import { InstallGuide, InstallStatus, type InstallProps } from "./install-guide";
import { useToast } from "./providers";
import { cx, ui } from "./ui";
import { useQuery } from "./use-query.ts";

/**
 * From nothing to a first answer. Every step looks for itself whether it is done, none has to come first, and the one that
 * is next stands open.
 */
export function SetupList({ state, compact, nouns, domains, ...install }: InstallProps & { state: SetupState; nouns: string; /** Where visits count. */ domains: string[]; /** On a page that already has numbers, the list is one line until it is opened. */ compact?: boolean }) {
  const { siteId, noun } = install, next = STEPS.find(step => !state[step]), [open, setOpen] = useState<string | null>(compact ? null : next ?? null), [wide, setWide] = useState(!compact), { busy, act } = useAct(), toast = useToast();
  const { search } = useQuery(), to = (path: string, label: string, own: Record<string, string> = {}) => <Link className={ui.link} href={carry(`/${siteId}/${path}`, search, own)}>{label}</Link>;
  const steps: Record<(typeof STEPS)[number], { title: string; text: string; body: ReactNode }> = {
    visit: { title: "Put the script on your site", text: "Shows visitors, and which search, ad, link or post brought them.", body: <><InstallGuide {...install} tag={state.tag} /><InstallStatus siteId={siteId} origin={state.tag ?? install.origin} own={!!state.tag} domains={domains} stopped={state.stopped} /></> },
    account: {
      title: `Say which ${noun} it is`, text: `One line after sign-in ties ${an(noun)} to the visit that brought it.`,
      body: <><CodeBlock language="js" filename="After sign-in" code={`frondsight("identify", { accountId: org.id, userId: user.id });\nfrondsight("reset"); // on sign-out`} /><p className={ui.hint}>Use the ids from your own database, never names or email addresses.</p></>,
    },
    server: { title: "Bring in what happens in your product", text: "What already happened becomes history here, from the first day.", body: <p>{to("settings", "Read it from your Postgres database", { tab: "database" })}, without changing your code, or {to("settings", "send events from your server", { tab: "install" })}.</p> },
    money: { title: "Bring in payments", text: "Shows which source leads to money, and not only to visits.", body: <p>{to("settings", "Connect Stripe, Polar, Paddle or another provider", { tab: "payments" })}, and everything since your first sale is here. What you invoice yourself can be {to("settings", "read from your database", { tab: "database" })}, or sent from your server as an event with an amount.</p> },
    funnel: { title: "Build a funnel", text: `Shows where ${nouns} stop on their way to value.`, body: <p>{to("funnels/new", "Start from a suggestion")} made from the events you already have.</p> },
    alert: { title: "Hear about it when something happens", text: "A message by mail, in a chat or on your phone, when somebody pays, signs up or gets stuck.", body: <p>Make an alert for when {to("alerts/new", "somebody pays", { kind: "payment" })}, {to("alerts/new", "something happens")}, {to("alerts/new", `${an(noun)} gets stuck`, { kind: "stuck" })} or {to("alerts/new", "the traffic jumps", { kind: "traffic" })}. You see the message before you switch it on.</p> },
  };
  const hide = () => act(() => hideSetup(siteId, true), () => toast("Hidden", "Everything on the list is still under Settings."), toast);
  return <section className={cx(ui.card, ui.stack)} aria-label="Setup">
    <div className={ui.head}>
      <div className={ui.headText}><h2 className={ui.cardTitle}>Set up</h2><span className={ui.hint}>{stepsDone(state)} of {STEPS.length} done{next && !wide ? `. Next: ${steps[next].title.toLowerCase()}` : ""}</span></div>
      {compact && <div className={ui.row}><Button variant="secondary" size="sm" aria-expanded={wide} onClick={() => { setWide(!wide); setOpen(wide ? null : next ?? null); }}>{wide ? "Show less" : "Continue"}</Button><Button variant="ghost" size="sm" disabled={busy} onClick={hide}>Hide</Button></div>}
    </div>
    {wide && <ol className={ui.checklist}>{STEPS.map((key, i) => { const step = steps[key], on = open === key; return <li key={key} data-done={state[key] ? "" : undefined}>
      <button type="button" className={ui.checkHead} aria-expanded={on} onClick={() => setOpen(on ? null : key)}>
        <span className={ui.checkMark} aria-hidden="true">{state[key] ? <Icon icon={Tick02Icon} size={14} /> : i + 1}</span>
        <span className={ui.itemText}><strong>{step.title}</strong><span className={ui.hint}>{state[key] ? "Done" : step.text}</span></span>
      </button>
      {on && <div className={cx(ui.stack, ui.checkBody)}>{step.body}</div>}
    </li>; })}</ol>}
    {wide && !state.past && <p className={ui.hint}>Coming from DataFast, Plausible or another tool? {to("import", "Bring your history")}, and your charts begin where theirs did.</p>}
  </section>;
}
