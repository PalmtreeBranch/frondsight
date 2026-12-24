"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Switch } from "@/components/arc/switch/switch";
import { clock, date, duration, flag, money, several } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { shortId } from "@/lib/names.ts";
import { openFor } from "@/lib/story.ts";
import { blocksOf, sentBy, type Head, type Step, type Way } from "@/lib/way.ts";
import { QueryTabs, useQuery } from "./controls";
import { CopyText } from "./copy-text";
import { PayerLink } from "./payer";
import { StepMenu } from "./step-menu";
import { cx, ui } from "./ui";
import styles from "./way.module.css";

interface Shown { siteId: string; timezone: string; singles: boolean; funnels: boolean; takes?: { ask?: ReactNode } }
/** One line. `day` is what stands above it, so that a visit over midnight says when the next day began. */
export function StepLine({ step, open = null, day, user, ...shown }: Shown & { step: Omit<Step, "user" | "visit">; /** For how many seconds a page was open. */ open?: number | null; day: string; /** Who it was, where that is not said above. */ user?: string | null }) {
  const props = Object.entries(step.props), on = date(step.at, shown.timezone), page = step.name === "$pageview";
  return <li className={cx(ui.event, styles.step)}><time dateTime={step.at}>{clock(step.at, shown.timezone)}</time>
    <div><strong className={ui.breakAll}>{step.title}</strong>{step.amount !== null && step.currency && <> {money(step.amount, step.currency)}</>}
      {(props.length > 0 || user) && <p className={ui.props}>{user && <span>user <b>{shortId(user)}</b></span>}{props.map(([key, value]) => <span key={key}>{key} <b>{value}</b></span>)}</p>}
      {step.payer && <p className={ui.props}><PayerLink payer={step.payer} beside /></p>}</div>
    <span className={cx(ui.muted, ui.small)}>{[on !== day && on, page ? open !== null && openFor(open) : step.source !== "browser" && sentBy(step.source)].filter(Boolean).join(", ")}</span>
    <StepMenu siteId={shown.siteId} step={step} singles={shown.singles} funnels={shown.funnels} takes={shown.takes} />
  </li>;
}

function VisitLine({ head, siteId, timezone, singles }: Shown & { head: Head }) {
  const search = useSearchParams(), length = (Date.parse(head.last) - Date.parse(head.since)) / 1000, title = `${head.source ?? head.channel}${head.campaign ? `, ${head.campaign}` : ""}`;
  return <li className={styles.visit}><strong className={cx(ui.breakAll, ui.rowLink)}>{singles ? <Link className={ui.rowLink} href={carry(`/${siteId}/visits/${head.id}`, search)} prefetch={false}>{title}</Link> : title}</strong>
    <p>{[`Visit at ${clock(head.since, timezone)}`, length >= 1 && duration(length), several(head.pages, "page"), head.country && `${flag(head.country)} ${head.place}`, head.device, head.browser, head.os, head.user && shortId(head.user)].filter(Boolean).join(", ")}</p></li>;
}

export interface WayAsked { account: string; user: string | null; day: string | null; oldest: boolean; hide: boolean }
/** What an account did, visit by visit. */
export function Timeline({ asked: { account, user, day: only, oldest, hide }, first, ...shown }: Shown & { asked: WayAsked; first: Way }) {
  const { set } = useQuery(), [older, setOlder] = useState<Way[]>([]), [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const all = [first, ...older], steps = all.flatMap(way => way.steps), last = all[all.length - 1], address = (more: Record<string, string>) => `/api/app/${shown.siteId}/timeline?${new URLSearchParams({ account, ...(user ? { user } : {}), ...(only ? { day: only } : {}), ...more })}`;
  const more = async () => {
    setState("busy");
    try {
      const response = await fetch(address({ after: String(steps[steps.length - 1].id), ...(oldest ? { order: "oldest" } : {}), ...(hide ? { pages: "hide" } : {}) }));
      if (!response.ok) throw new Error();
      setOlder([...older, (await response.json()) as Way]); setState("idle");
    } catch { setState("failed"); }
  };
  const blocks = blocksOf({ steps, visits: all.flatMap(way => way.visits) }, shown.timezone, oldest);
  return <section className={cx(ui.card, ui.stack)} aria-label="Timeline">
    <div className={ui.sectionHead}><h2>Timeline</h2><div className={ui.row} style={{ gap: 12 }}><Switch label="Page views" checked={!hide} onCheckedChange={on => set({ pages: on ? null : "hide" }, { replace: true })} /><CopyText from={address({ text: "1" })} /></div></div>
    <div><QueryTabs name="order" label="Order" fallback="newest" value={oldest ? "oldest" : "newest"} options={[{ value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }]} /></div>
    {!blocks.length ? <p className={ui.hint}>{only ? "Nothing happened on this day." : user ? "This person did nothing that is kept." : "Nothing recorded yet."}</p> : <ul className={ui.timeline}>{blocks.flatMap((block, i) => [
      block.day !== blocks[i - 1]?.day && <li key={`d${block.key}`} className={cx(ui.day, styles.day)}>{block.day}</li>,
      block.head ? <VisitLine key={block.key} head={block.head} {...shown} /> : blocks[i - 1]?.head && block.day === blocks[i - 1].day && <li key={`o${block.key}`} className={styles.visit}><p>Outside of a visit</p></li>,
      ...block.steps.map(step => <StepLine key={step.id} step={step} day={block.day} user={step.user && step.user !== block.head?.user && step.user !== account ? step.user : null} {...shown} />),
    ])}</ul>}
    {state === "failed" && <Alert tone="danger" title={oldest ? "The later events could not be read" : "The older events could not be read"}>Try again in a moment.</Alert>}
    {last.more && <div><Button variant="secondary" size="sm" loading={state === "busy"} onClick={more}>{oldest ? "Show later events" : "Show older events"}</Button></div>}
  </section>;
}
