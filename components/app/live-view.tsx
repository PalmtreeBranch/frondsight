"use client";
import Link from "next/link";
import { Alert } from "@/components/arc/alert/alert";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { clock, count, country, flag } from "@/lib/format.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import type { LiveSnapshot } from "@/lib/query/web.ts";
import { accountName } from "@/lib/names.ts";
import { cx, ui } from "./ui";
import { usePolling } from "./use-polling";

export function LiveView({ siteId, timezone, labelProp }: { siteId: string; timezone: string; labelProp: string | null }) {
  const { data, failed, signedOut } = usePolling<LiveSnapshot>(`/api/app/${siteId}/live`, 5_000);
  if (signedOut) return <Alert tone="info" title="You are signed out"><Link className={ui.link} href={`/login?next=/${siteId}/live`}>Sign in again</Link> to go on watching.</Alert>;
  if (!data) return failed ? <Alert tone="danger" title="The live view could not be read">It tries again every five seconds.</Alert> : <div className={ui.card}><Skeleton label="Loading the live view" lines={6} /></div>;
  const most = Math.max(...data.minutes, 1);
  const lists = [
    { title: "Pages", rows: data.pages.map(row => ({ label: row.path, n: row.visitors })) }, { title: "Channels", rows: data.channels.map(row => ({ label: row.channel, n: row.visitors })) },
    { title: "Countries", rows: data.countries.map(row => ({ label: `${flag(row.country)} ${row.country === "Unknown" ? row.country : country(row.country)}`.trim(), n: row.visitors })) },
  ];
  return <>
    {failed && <Alert tone="warning" title="The connection dropped">These are the last figures. It keeps trying.</Alert>}
    <section className={cx(ui.card, ui.stack)} aria-label="Visitors now">
      <div className={ui.head}><div className={ui.headText}><span className={ui.hint}>Visitors in the last five minutes</span><span className={ui.statValue} role="status">{count(data.visitors)}</span></div><span className={ui.hint}>Page views per minute, last 30 minutes</span></div>
      <div className={cx(ui.bars, ui.barsTall)} role="img" aria-label={`Page views per minute over the last 30 minutes, at most ${most}`}>{data.minutes.map((n, i) => <i key={i} style={{ height: `${(n / most) * 100}%` }} />)}</div>
    </section>
    <div className={ui.split}>
      <section className={cx(ui.card, ui.stack)} aria-label="Latest events">
        <h2 className={ui.cardTitle}>Latest events</h2>
        {data.events.length ? <ul className={ui.timeline}>{data.events.map(event => <li key={event.id} className={ui.event}>
          <time dateTime={event.ts}>{clock(event.ts, timezone)}</time>
          <span><strong>{event.name === "$pageview" ? event.path : humanEvent(event.name)}</strong> <span className={ui.muted}>{[event.country && country(event.country), event.device].filter(Boolean).join(", ")}</span></span>
          {event.accountId ? <Link className={ui.link} href={`/${siteId}/accounts/${encodeURIComponent(event.accountId)}`}>{accountName({ account_label_prop: labelProp }, event.accountId, event.accountProps)}</Link> : <span className={ui.muted}>Visitor</span>}
        </li>)}</ul> : <p className={ui.hint}>No events in the last 24 hours.</p>}
      </section>
      <div className={ui.stack}>{lists.map(list => <section key={list.title} className={cx(ui.card, ui.stack)} aria-label={list.title}><h2 className={ui.cardTitle}>{list.title}</h2>
        {list.rows.length ? <ul className={ui.list}>{list.rows.map(row => <li key={row.label}><span>{row.label}</span><span>{count(row.n)}</span></li>)}</ul> : <p className={ui.hint}>Nobody right now.</p>}</section>)}</div>
    </div>
  </>;
}
