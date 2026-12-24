"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { FullScreenIcon } from "@hugeicons/core-free-icons";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { Chips } from "@/components/app/controls";
import { cx, Page, ui } from "@/components/app/ui";
import { usePolling } from "@/components/app/use-polling";
import { useRemembered } from "@/components/app/use-remembered";
import { LiveMap, type LiveShape } from "@/components/map/live-map";
import { clock } from "@/lib/format.ts";
import { FILTER_NAMES, readFilters } from "@/lib/query/filters.ts";
import type { LiveMoment, LiveNow } from "@/lib/query/live.ts";
import { Lists } from "./lists";
import styles from "./live.module.css";
import { Log } from "./log";
import { Rolling } from "./number";
import { Gone, People, Person } from "./people";
import { Minutes, Rewind } from "./rewind";
import { LiveWall } from "./wall";

export const SHAPES: { value: LiveShape; label: string }[] = [{ value: "map", label: "Map" }, { value: "globe", label: "Globe" }];

/** What the page is narrowed to stands in the address, so a view can be shared and gone back from. Nothing of it needs a page from the server. */
function useNarrow() {
  const search = useSearchParams(), pathname = usePathname(), visit = search.get("visit"), asked = new URLSearchParams(), names: string[] = FILTER_NAMES;
  for (const [name, value] of search) if (names.includes(name)) asked.append(name, value);
  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) if (value) next.set(name, value); else next.delete(name);
    window.history.pushState(null, "", next.size ? `${pathname}?${next}` : pathname);
  };
  return { filters: readFilters(search as URLSearchParams), visit, asked: asked.toString(), set, clear: () => set(Object.fromEntries([...names, "visit"].map(name => [name, null]))) };
}

/** `credit` names whoever the places are from, and `wallCredit` does it in a few words. */
export function LiveView({ siteId, siteName, timezone, noun, signup, credit, wallCredit }: { siteId: string; siteName: string; timezone: string; noun: string; signup: string; credit?: ReactNode; wallCredit?: ReactNode }) {
  const { filters, visit, asked, set, clear } = useNarrow(), address = `/api/app/${siteId}/live`, [back, setBack] = useState<string | null>(null), [wall, setWall] = useState(false), [shape, setShape] = useRemembered<LiveShape>("live-shape", "map", ["map", "globe"]);
  const query = [asked, visit && `visit=${encodeURIComponent(visit)}`].filter(Boolean).join("&");
  const { data, at, old, failed, signedOut } = usePolling<LiveNow>(query ? `${address}?${query}` : address, wall ? null : 5_000, { keep: true });
  const past = usePolling<LiveMoment[]>(`${address}?history=1${asked && `&${asked}`}`, data && !visit && !wall ? 300_000 : null, { keep: true });
  // A step goes out of the eight hours while somebody looks at it, so then the oldest one is shown.
  const moment = back !== null && past.data?.length && !visit ? past.data.find(step => step.at === back) ?? past.data[0] : null, shown = moment ?? data;

  const page = (children: ReactNode) => <Page title="Live" lead="Who is on the site, and what they do. It updates every five seconds." actions={<Button variant="secondary" size="sm" onClick={() => setWall(true)}><Icon icon={FullScreenIcon} />Full screen</Button>}>{children}</Page>;
  if (signedOut) return page(<Alert tone="info" title="You are signed out"><Link className={ui.link} href={`/login?next=/${siteId}/live`}>Sign in again</Link> to go on watching.</Alert>);
  if (!data || !shown) return page(failed ? <Alert tone="danger" title="The live view could not be read">It tries again every five seconds.</Alert> : <div className={ui.card}><Skeleton label="Loading the live view" lines={6} /></div>);

  const only = (id: string) => { setBack(null); set({ visit: id }); }, name = data.visit ? data.visit.name : "One visitor";
  if (visit && !old && data.visit === null) return page(<Gone onBack={() => set({ visit: null })} />);

  const lists = <Lists lists={shown.lists} filters={filters} onPick={(key, value) => set({ [key]: [filters[key] ?? []].flat().includes(value) ? null : value })} />;
  return page(<>
    {failed && at && <Alert tone="warning" title={`Not up to date since ${clock(at, timezone)}`}>The connection dropped. It keeps trying.</Alert>}
    <Chips filters={filters} called={{ exit: "Page" }} more={visit ? [{ key: "visit", name: "Visitor", value: name }] : []} onRemove={key => set({ [key]: null })} onClear={clear} />
    <section className={cx(ui.card, styles.now)} aria-label={moment ? `Visitors at ${clock(moment.at, timezone)}` : "Visitors now"} data-old={old ? "" : undefined} aria-busy={old}>
      <div className={styles.figures}>
        <div className={ui.headText}>
          <span className={ui.hint}>{moment ? `At ${clock(moment.at, timezone)}` : "On the site now"}</span>
          <span className={styles.number}><Rolling value={shown.visitors} /></span>
          <span className={ui.hint}>{shown.visitors === 1 ? "Visitor" : "Visitors"} {moment ? "in the five minutes before" : "in the last five minutes"}</span>
        </div>
        {moment ? <div className={ui.stack}><p className={ui.hint}>This is how it was then. Single visitors and events are only shown for now.</p><div><Button variant="secondary" size="sm" onClick={() => setBack(null)}>Back to now</Button></div></div> : <Minutes minutes={data.minutes} />}
      </div>
      <div className={styles.world}>
        <div className={styles.shape}><SegmentedControl label="Map or globe" options={SHAPES} value={shape} onValueChange={value => setShape(value as LiveShape)} /></div>
        <LiveMap places={shown.places} at={shown.at} shape={shape} picked={[filters.country ?? []].flat()} onPick={visit ? undefined : country => set({ country: filters.country === country ? null : country })} />
      </div>
      {!visit && past.data && <Rewind steps={past.data} now={data.visitors} at={moment?.at ?? null} timezone={timezone} onChange={setBack} />}
    </section>
    {moment || (!visit && !data.people) ? <>{!moment && <NotSingly />}<div className={ui.columns}>{lists}</div></> : visit ? <div className={ui.split} data-old={old ? "" : undefined}>
      {data.events ? <Log siteId={siteId} events={data.events} at={data.at} timezone={timezone} one onPick={only} /> : <NotSingly />}
      {data.visit && <Person siteId={siteId} person={data.visit} at={data.at} timezone={timezone} noun={noun} onBack={() => set({ visit: null })} />}
    </div> : <div className={ui.split}>
      <div className={ui.stack}>
        {data.people && <People people={data.people} visitors={data.visitors} at={data.at} onPick={only} />}
        {data.events && <Log siteId={siteId} events={data.events} paid={data.paid} at={data.at} timezone={timezone} one={false} onPick={only} />}
      </div>
      <div className={ui.stack}>{lists}</div>
    </div>}
    {credit}
    {wall && <LiveWall address={address} name={siteName} signup={signup} shape={shape} credit={wallCredit} onClose={() => setWall(false)} />}
  </>);
}

const NotSingly = () => <section className={cx(ui.card, ui.stack)} aria-label="Who is here"><h2 className={ui.cardTitle}>Single visits are not shown</h2><p className={ui.hint}>This site is set to show sums only. An editor or an admin can change that in its settings.</p></section>;
