"use client";
import { useTitles } from "@/components/app/event-titles";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { FullScreenIcon } from "@hugeicons/core-free-icons";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { Icon } from "@/components/arc/lib/icons";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { FilterBar, FilterButton } from "@/components/app/filter-bar";
import { cx, Page, ui } from "@/components/app/ui";
import { usePolling } from "@/components/app/use-polling";
import { changed, type Changes } from "@/components/app/use-query.ts";
import { useRemembered } from "@/components/app/use-remembered";
import { LiveMap, standing, type LiveShape } from "@/components/map/live-map";
import { clock } from "@/lib/format.ts";
import { filtersFor, isFilterName, namedIn, type FilterKey } from "@/lib/query/filters.ts";
import type { BarProps } from "@/lib/page.ts";
import type { LiveMoment, LiveNow, LogOf } from "@/lib/query/live.ts";
import { Lists } from "./lists";
import styles from "./live.module.css";
import { KINDS, Log } from "./log";
import { Rolling } from "./number";
import { Gone, People, Person } from "./people";
import { Minutes, Rewind } from "./rewind";
import { SHAPES } from "./shapes.ts";
import { LiveWall } from "./wall";
import { doing } from "./words.ts";

/** What the page is narrowed to stands in the address, so a view can be shared and gone back from. Nothing of it needs a page from the server, except which filters a segment has. */
function useNarrow(accounts: boolean) {
  const router = useRouter(), [pending, start] = useTransition(), search = useSearchParams(), pathname = usePathname(), visit = search.get("visit"), asked = new URLSearchParams();
  for (const [name, value] of search) if (isFilterName(name) || (name === "segment" && value)) asked.append(name, value);
  const set = (changes: Changes) => {
    const there = new URLSearchParams(window.location.search), next = changed(there, changes), url = next.size ? `${pathname}?${next}` : pathname;
    if (next.get("segment") !== there.get("segment")) start(() => router.push(url, { scroll: false })); else window.history.pushState(null, "", url);
  }, { filters } = filtersFor("single", { accounts }, asked);
  /** A second one joins the first, and one that is chosen goes. */
  const pick = (key: FilterKey, value: string) => { const chosen = namedIn(filters, key); set({ [key]: chosen.includes(value) ? chosen.filter(item => item !== value) : [...chosen, value] }); };
  return { filters, visit, asked: asked.toString(), search: search as URLSearchParams, set, pending, pick };
}

/** `credit` names whoever the places are from, and `wallCredit` does it in a few words. */
export function LiveView({ siteName, timezone, currency, signup, credit, wallCredit, ...page }: { siteName: string; timezone: string; currency: string; signup: string; bar: BarProps; credit?: ReactNode; wallCredit?: ReactNode }) {
  const { siteId, noun, accounts } = page.bar, { filters, visit, asked, search, set, pending, pick } = useNarrow(accounts), router = useRouter(), bar = { ...page.bar, called: { exit: "Page" }, address: { search, set, pending } }, address = `/api/app/${siteId}/live`, [back, setBack] = useState<string | null>(null), [wall, setWall] = useState(false), [shape, setShape] = useRemembered<LiveShape>("live-shape", "map", ["map", "globe"]);
  const kind: LogOf = KINDS.find(({ value }) => value === search.get("log") && !visit)?.value ?? "all", query = [asked, visit && `visit=${encodeURIComponent(visit)}`, kind !== "all" && `log=${kind}`].filter(Boolean).join("&");
  const { data, at, old: waits, failed, signedOut, gone } = usePolling<LiveNow>(query ? `${address}?${query}` : address, wall ? null : 5_000, { keep: true });
  const past = usePolling<LiveMoment[]>(`${address}?history=1${asked && `&${asked}`}`, data && !visit && !wall ? 300_000 : null, { keep: true });
  // Whoever asks for other events waits for these alone, and not for the whole page.
  const others = !!data && data.log !== kind, old = waits && !others, log = { siteId, timezone, kind, old: others, onKind: (value: LogOf) => set({ log: value === "all" ? null : value }) };
  // The same list for the same filter, so that the globe draws only when something has changed.
  const chosen = namedIn(filters, "country").join(), picked = useMemo(() => (chosen ? chosen.split(",") : []), [chosen]);
  const titles = useTitles(), people = useMemo(() => data?.people && standing(data.people, person => doing(person, signup, titles)), [data, signup, titles]);
  // Somebody deleted the segment meanwhile. The page knows what to say then, and goes on with everybody.
  useEffect(() => { if (gone) router.refresh(); }, [gone, router]);
  // A step goes out of the eight hours while somebody looks at it, so then the oldest one is shown.
  const moment = back !== null && past.data?.length && !visit ? past.data.find(step => step.at === back) ?? past.data[0] : null, shown = moment ?? data;

  const show = (children: ReactNode) => <Page title="Live" lead="Who is on the site, and what they do. It updates every five seconds." actions={<><FilterButton {...bar} /><Button variant="secondary" size="sm" onClick={() => setWall(true)}><Icon icon={FullScreenIcon} />Full screen</Button></>}>{children}</Page>;
  if (signedOut) return show(<Alert tone="info" title="You are signed out"><Link className={ui.link} href={`/login?next=/${siteId}/live`}>Sign in again</Link> to go on watching.</Alert>);
  if (!data || !shown) return show(failed ? <Alert tone="danger" title="The live view could not be read">It tries again every five seconds.</Alert> : <div className={ui.card}><Skeleton label="Loading the live view" lines={6} /></div>);

  const only = (id: string) => { setBack(null); set({ visit: id }); }, name = data.visit ? data.visit.name : "One visitor", narrowed = Object.keys(filters).length > 0 || !!search.get("segment");
  if (visit && !old && data.visit === null) return show(<Gone onBack={() => set({ visit: null })} />);

  const lists = <Lists lists={shown.lists} filters={filters} narrowed={narrowed} onPick={pick} />;
  return show(<>
    {failed && at && <Alert tone="warning" title={`Not up to date since ${clock(at, timezone)}`}>The connection dropped. It keeps trying.</Alert>}
    <FilterBar {...bar} more={visit ? [{ key: "visit", name: "Visitor", value: name }] : []} />
    <section className={cx(ui.card, styles.now)} aria-label={moment ? `Visitors at ${clock(moment.at, timezone)}` : "Visitors now"} data-old={old ? "" : undefined} aria-busy={old}>
      <div className={styles.figures}>
        <div className={ui.headText}>
          <span className={ui.hint}>{moment ? `At ${clock(moment.at, timezone)}` : "On the site now"}</span>
          <span className={styles.number}><Rolling value={shown.visitors} /></span>
          <span className={ui.hint}>{shown.visitors === 1 ? "Visitor" : "Visitors"} {moment ? "in the five minutes before" : "in the last five minutes"}{narrowed && ` who ${shown.visitors === 1 ? "fits" : "fit"} your filters`}</span>
        </div>
        {moment ? <div className={ui.stack}><p className={ui.hint}>This is how it was then. Single visitors and events are only shown for now.</p><div><Button variant="secondary" size="sm" onClick={() => setBack(null)}>Back to now</Button></div></div> : <Minutes minutes={data.minutes} />}
      </div>
      <div className={styles.world}>
        <div className={styles.shape}><SegmentedControl label="Map or globe" options={SHAPES} value={shape} onValueChange={value => setShape(value as LiveShape)} /></div>
        <LiveMap places={shown.places} people={moment ? undefined : people ?? undefined} at={shown.at} shape={shape} picked={picked} onPick={visit ? undefined : country => pick("country", country)} onPerson={visit ? undefined : only} />
      </div>
      {!visit && past.data && <Rewind steps={past.data} now={data.visitors} at={moment?.at ?? null} timezone={timezone} onChange={setBack} />}
    </section>
    {moment || (!visit && !data.people) ? <>{!moment && <NotSingly few={data.few} />}<div className={ui.columns}>{lists}</div></> : visit ? <div className={ui.split} data-old={old ? "" : undefined}>
      {data.events ? <Log {...log} events={data.events} at={data.at} one onPick={only} /> : <NotSingly few={data.few} />}
      {data.visit && <Person siteId={siteId} person={data.visit} at={data.at} timezone={timezone} noun={noun} currency={currency} onBack={() => set({ visit: null })} />}
    </div> : <div className={ui.split}>
      <div className={ui.stack}>
        {data.people && <People people={data.people} visitors={data.visitors} at={data.at} narrowed={narrowed} currency={currency} onPick={only} />}
        {data.events && <Log {...log} events={data.events} paid={data.paid} since={data.since} at={data.at} one={false} onPick={only} />}
      </div>
      <div className={ui.stack}>{lists}</div>
    </div>}
    {credit}
    {wall && <LiveWall address={address} name={siteName} signup={signup} shape={shape} credit={wallCredit} onClose={() => setWall(false)} />}
  </>);
}

const NotSingly = ({ few }: { few?: boolean }) => <section className={cx(ui.card, ui.stack)} aria-label="Who is here"><h2 className={ui.cardTitle}>Single visits are not shown</h2><p className={ui.hint}>{few ? "Too few people live there to show them one by one. Choose the country, or a larger place." : "This site is set to show sums only. An editor or an admin can change that in its settings."}</p></section>;
