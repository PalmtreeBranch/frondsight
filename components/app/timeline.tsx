"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Switch } from "@/components/arc/switch/switch";
import { clock, country, date, money } from "@/lib/format.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import type { TimelineEvent } from "@/lib/query/accounts.ts";
import { useQuery } from "./controls";
import { cx, ui } from "./ui";

const SOURCE: Record<string, string> = { browser: "Browser", server: "Server", sync: "Database", stripe: "Stripe" };

export function Timeline({ siteId, accountId, timezone, first }: { siteId: string; accountId: string; timezone: string; first: TimelineEvent[] }) {
  const { set } = useQuery(), hide = useSearchParams().get("pages") === "hide", [older, setOlder] = useState<TimelineEvent[]>([]), [state, setState] = useState<"idle" | "busy" | "failed">("idle"), [ended, setEnded] = useState(first.length < 100);
  const events = [...first, ...older];
  const more = async () => {
    setState("busy");
    try {
      const response = await fetch(`/api/app/${siteId}/timeline?${new URLSearchParams({ account: accountId, before: String(events[events.length - 1].id), ...(hide ? { pages: "hide" } : {}) })}`);
      if (!response.ok) throw new Error();
      const next = (await response.json()) as TimelineEvent[];
      setOlder([...older, ...next]); setEnded(next.length < 100); setState("idle");
    } catch { setState("failed"); }
  };
  let day = "";
  return <section className={cx(ui.card, ui.stack)} aria-label="Timeline">
    <div className={ui.sectionHead}><h2>Timeline</h2><Switch label="Page views" checked={!hide} onCheckedChange={on => set({ pages: on ? null : "hide" }, { replace: true })} /></div>
    {!events.length ? <p className={ui.hint}>Nothing recorded yet.</p> : <ul className={ui.timeline}>{events.flatMap(event => {
      const on = date(event.ts, timezone), head = on !== day, props = Object.entries(event.props ?? {}); day = on;
      return [head && <li key={`d${on}`} className={ui.day}>{on}</li>, <li key={event.id} className={ui.event}>
        <time dateTime={new Date(event.ts).toISOString()}>{clock(event.ts, timezone)}</time>
        <div><strong>{event.name === "$pageview" ? event.path : humanEvent(event.name)}</strong>{event.revenue !== null && event.currency && <> {money(Number(event.revenue), event.currency)}</>}
          {(props.length > 0 || event.user_id) && <p className={ui.props}>{event.user_id && <span>user <b>{event.user_id.length > 14 ? event.user_id.slice(0, 8) : event.user_id}</b></span>}{props.map(([key, value]) => <span key={key}>{key} <b>{String(value)}</b></span>)}</p>}</div>
        <span className={cx(ui.muted, ui.small)}>{[SOURCE[event.source] ?? event.source, event.country && country(event.country)].filter(Boolean).join(", ")}</span>
      </li>];
    })}</ul>}
    {state === "failed" && <Alert tone="danger" title="The older events could not be read">Try again in a moment.</Alert>}
    {!ended && <div><Button variant="secondary" size="sm" loading={state === "busy"} onClick={more}>Show older events</Button></div>}
  </section>;
}
