"use client";
import { useState, type ReactNode } from "react";
import { FullScreenIcon } from "@hugeicons/core-free-icons";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { cx, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { usePolling } from "@/components/app/use-polling";
import { useRemembered } from "@/components/app/use-remembered";
import styles from "@/components/live/live.module.css";
import { Rolling } from "@/components/live/number";
import { Minutes } from "@/components/live/rewind";
import { SHAPES } from "@/components/live/shapes.ts";
import { LiveWall } from "@/components/live/wall";
import { LiveMap, type LiveShape } from "@/components/map/live-map";
import { clock, count, money } from "@/lib/format.ts";
import type { LiveToday } from "@/lib/query/live.ts";
import type { SharedNow } from "@/lib/share/overview.ts";

const EVERY = 30_000;
/** How many people are there now and where, for whoever has the link. `today` when the link shows the overview as well. */
export function SharedLive({ id, name, timezone, today: sums, tabs, credit, wallCredit }: { id: string; name: string; timezone: string; today: boolean; tabs?: ReactNode; credit?: ReactNode; wallCredit?: ReactNode }) {
  const address = `/share/${id}/now`, [wall, setWall] = useState(false), [shape, setShape] = useRemembered<LiveShape>("live-shape", "map", ["map", "globe"]);
  const { data, at, failed } = usePolling<SharedNow>(address, wall ? null : EVERY), { data: today } = usePolling<LiveToday>(`${address}?today=1`, sums && !wall ? 2 * EVERY : null);
  return <Page title={name} lead="Shared with you by a link. It updates every half a minute." actions={<>{tabs}<Button variant="secondary" size="sm" onClick={() => setWall(true)}><Icon icon={FullScreenIcon} />Full screen</Button></>}>
    {failed && at && <Alert tone="warning" title={`Not up to date since ${clock(at, timezone)}`}>The connection dropped. It keeps trying.</Alert>}
    {!data ? failed ? <Alert tone="danger" title="This could not be read">It tries again every half a minute.</Alert> : <div className={ui.card}><Skeleton label="Loading who is there now" lines={6} /></div>
      : <section className={cx(ui.card, styles.now)} aria-label="Visitors now">
        <div className={styles.figures}>
          <div className={ui.headText}><span className={ui.hint}>On the site now</span><span className={styles.number}><Rolling value={data.visitors} /></span><span className={ui.hint}>{data.visitors === 1 ? "Visitor" : "Visitors"} in the last five minutes</span></div>
          <Minutes minutes={data.minutes} />
        </div>
        <div className={styles.world}>
          <div className={styles.shape}><SegmentedControl label="Map or globe" options={SHAPES} value={shape} onValueChange={value => setShape(value as LiveShape)} /></div>
          <LiveMap places={data.places} at={data.at} shape={shape} />
        </div>
      </section>}
    {today && <Section title="Today"><Stats><Stat label="Visitors" value={count(today.visitors)} /><Stat label="Page views" value={count(today.pageviews)} />{today.results.map(({ key, label, unit, value }) => <Stat key={key} label={label} value={unit === "money" ? money(Math.round(value), today.currency) : count(value)} />)}</Stats></Section>}
    {credit}
    {wall && <LiveWall address={address} name={name} shape={shape} credit={wallCredit} every={EVERY} onClose={() => setWall(false)} />}
  </Page>;
}
