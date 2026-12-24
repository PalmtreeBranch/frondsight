"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/arc/badge/badge";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Button } from "@/components/arc/button/button";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { useTitles } from "@/components/app/event-titles";
import { PayerLink } from "@/components/app/payer";
import { ui, cx } from "@/components/app/ui";
import { clock, country, date, dateTime, money } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { ORIGINS, type Origin } from "@/lib/labels.ts";
import { PROVIDERS, isProvider } from "@/lib/payments/names.ts";
import type { PaidUntil } from "@/lib/payments/soon.ts";
import { eventTitle } from "@/lib/query/conditions.ts";
import type { LiveEvent, LogOf } from "@/lib/query/live.ts";
import styles from "./live.module.css";
import { Paid } from "./paid";

const FIRST = 15;
/** The kinds of events that the log can show alone, as in `LOGS` of lib/query/live.ts, and what is said when there is none. */
export const KINDS: { value: LogOf; label: string; none: string }[] = [{ value: "all", label: "All", none: "No events" }, { value: "events", label: "Events", none: "Nothing but pages that were opened" }, { value: "signups", label: "Signups", none: "No signups" }, { value: "payments", label: "Payments", none: "No payments" }];
const origin = (source: string) => (isProvider(source) ? PROVIDERS[source] : ORIGINS[source as Origin] ?? source);

/** What happened last, from the website, from servers, from a database and from payments. */
export function Log({ siteId, events, paid, at, timezone, one, kind, since, old, onKind, onPick }: { siteId: string; events: LiveEvent[]; /** How fresh the payments are. */ paid?: PaidUntil | null; /** How far back it looked, when that is not 24 hours and there may have been more. */ since?: string; at: string; timezone: string; /** Only one visitor is shown, so nobody has to be named. */ one: boolean; kind: LogOf; /** The events still are those of another kind. */ old?: boolean; onKind: (kind: LogOf) => void; onPick: (visit: string) => void }) {
  const search = useSearchParams(), titles = useTitles(), [all, setAll] = useState(false), shown = all ? events : events.slice(0, FIRST);
  const back = since && (date(since, timezone) === date(at, timezone) ? clock(since, timezone) : dateTime(since, timezone));
  let day = date(at, timezone);
  return <section className={cx(ui.card, ui.stack)} aria-label="Latest events">
    <div className={ui.head}><h2 className={ui.cardTitle}>{one ? "What they did" : "Latest events"}</h2>{paid && <Paid paid={paid} now={at} timezone={timezone} />}
      {!one && <SegmentedControl label="Which events" options={KINDS} value={kind} onValueChange={value => { setAll(false); onKind(value as LogOf); }} />}</div>
    {old ? <Skeleton label="Loading these events" lines={4} /> : !events.length ? <p className={ui.hint}>{one ? "Nothing" : KINDS.find(({ value }) => value === kind)!.none} {back ? `since ${back}. With filters it looks at the latest visits only` : "in the last 24 hours"}.</p> : <ul className={styles.log} data-one={one ? "" : undefined}>{shown.flatMap(event => {
      const on = date(event.ts, timezone), head = on !== day, props = Object.entries(event.props); day = on;
      return [head && <li key={`day ${on}`} className={ui.day}>{on}</li>, <li key={event.id} className={styles.entry}>
        <time dateTime={event.ts}>{clock(event.ts, timezone, true)}</time>
        {!one && <span className={styles.by}>
          {event.account && <Link className={ui.link} href={carry(`/${siteId}/accounts/${encodeURIComponent(event.account.id)}`, search)}>{event.account.name}</Link>}
          {event.visit && event.who ? <button type="button" className={styles.plain} data-second={event.account ? "" : undefined} aria-label={`Show only ${event.who}`} onClick={() => onPick(event.visit!)}>{event.who}</button> : !event.account && <span className={ui.muted}>{origin(event.source)}</span>}
        </span>}
        <div className={styles.what}>
          <strong>{event.name === "$pageview" ? event.path ?? "A page" : eventTitle(event.name, titles)}</strong>
          {typeof event.amount === "number" && event.currency && <b>{money(event.amount, event.currency)}</b>}{event.renewal && <Badge size="sm">Renewal</Badge>}
          {props.length > 0 && <p className={ui.props}>{props.map(([key, value]) => <span key={key}>{key} <b>{value}</b></span>)}</p>}
          {event.payer && <p className={ui.props}><PayerLink payer={event.payer} beside /></p>}
        </div>
        <span className={styles.from}>{[event.source !== "browser" && origin(event.source), !one && event.country && country(event.country), !one && event.device].filter(Boolean).join(", ")}</span>
      </li>];
    })}</ul>}
    {!old && events.length > 0 && back && <p className={ui.hint}>With filters it looks at the latest visits only, here back to {back}.</p>}
    {!old && events.length > FIRST && <div className={ui.row}><Button variant="ghost" size="sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : "Show more"}</Button></div>}
  </section>;
}
