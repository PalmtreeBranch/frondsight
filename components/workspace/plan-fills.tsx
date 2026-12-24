import Link from "next/link";
import { QueryTabs } from "@/components/app/controls";
import { Part } from "@/components/app/part";
import { SeriesChart } from "@/components/app/series-chart";
import { cx, Section, ui } from "@/components/app/ui";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { botMonth } from "@/lib/bots/count.ts";
import { runSoon } from "@/lib/chores/soon.ts";
import { count, percent, pointLabels, several } from "@/lib/format.ts";
import { dayOf, daysLater, daysOf, fillsOf, KINDS, monthBefore, sentIn, whole, type Day, type Fills } from "@/lib/usage/breakdown.ts";
import { EVENT_BYTES, usageOf } from "@/lib/usage/meter.ts";
import { advice, ahead, byTheEnd, lastOf, loudest, monthly, weight } from "@/lib/usage/pace.ts";
import type { Standing } from "@/lib/workspace/standing.ts";
import styles from "./plan-fills.module.css";

/** So many sites and events have a line of their own. */
const SITES = 8, EVENTS = 5;
const nameOf = (month: string) => new Date(`${month}-01`).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });

/** What filled a month, and where it leads. For whoever runs the workspace, because they can do something about it. */
export async function PlanFills({ workspaceId, standing: now, chosen }: { workspaceId: string; standing: Standing; chosen?: string }) {
  const at = new Date(), today = dayOf(at), running = today.slice(0, 7), [days, used] = await Promise.all([daysOf(workspaceId, at), usageOf(workspaceId, at)]), before = days.filter(({ day }) => !day.startsWith(running));
  if (!days.some(({ events }) => events)) return null;
  const last = before.some(({ events }) => events), month = last && chosen === "last" ? monthBefore(running) : running, mine = month === running;
  return <Section title="What fills the month" hint={`${mine ? "What has come in since the month began" : `What came in during ${nameOf(month)}`}, counted in days that begin at midnight UTC.`}
    action={last && <QueryTabs name="month" label="Month" fallback="this" value={mine ? "this" : "last"} options={[{ value: "this", label: "This month" }, { value: "last", label: "Last month" }]} />}>
    <div className={ui.stack}>
      <Climb now={now} days={days} month={month} today={today} times={weight(used)} />
      <Part key={month} instead={busy => <div className={ui.card}>{busy ? <p className={ui.hint}>{busy}</p> : <Skeleton label="Counting what came in" lines={4} />}</div>}>{async () => <Parts workspaceId={workspaceId} now={now} fills={await fillsOf(workspaceId, month, at)} today={today} />}</Part>
    </div>
  </Section>;
}

/** The month as a line that climbs to the plan or past it, with a dotted end for the days that are still to come. */
function Climb({ now, days, month, today, times }: { now: Standing; days: Day[]; month: string; today: string; /** How much more room than an event of the plan each of theirs takes up. */ times: number }) {
  const mine = month === today.slice(0, 7), there = days.filter(({ day }) => day.startsWith(month)), last = lastOf(`${month}-01`), pace = mine && now.collects ? ahead(days, today) : null, sums = new Map<string, number>();
  let all = 0;
  for (const { day, events } of there) sums.set(day, (all += events));
  for (const { day, events } of pace?.days ?? []) sums.set(day, events);
  const dates: string[] = [];
  for (let day = `${month}-01`; day <= last; day = daysLater(day, 1)) dates.push(day);
  const alone = new Map(there.map(({ day, events }) => [day, events])), at = (day: string) => { const i = dates.indexOf(day); return i < 0 ? undefined : i; };
  // Mails and public pages write "€12", and the app writes every amount as "EUR 12".
  const said = (!mine || !now.collects ? "" : now.state === "trial" ? monthly(days, today, times) : pace ? byTheEnd(now, pace.events, today, times) : "").replaceAll("€", "EUR ");
  return <>
    {said && <p>{said}</p>}
    <SeriesChart kind="lines" label={`Events in ${nameOf(month)}`} unit="count" series={[{ key: "sum", name: "Since the 1st" }]} points={dates.map(day => ({ ...pointLabels(`${day}T00:00`, "day"), values: [sums.get(day) ?? null] }))}
      openFrom={mine ? at(today) : undefined} expectedFrom={mine ? at(daysLater(today, 1)) : undefined} aside={{ name: "That day", values: dates.map(day => alone.get(day) ?? null) }}
      limit={now.limit === null ? undefined : { value: now.limit, text: `${now.state === "trial" ? "The trial" : mine ? "Your plan" : "Your plan today"}: ${count(now.limit)}` }} />
  </>;
}

interface Line { key: string; name: string; href?: string; events: number }
/** What the parts leave open, in the last line of the first card. */
interface Rest { name: string; events: number }
const REST = "rest";
/** One part under the other, each with its share of the month. */
function Shares({ title, lines, all, rest }: { title: string; lines: Line[]; all: number; rest?: Rest }) {
  // Next to nothing would stand there on every busy day, because what came in a minute ago is in the sum and in no part yet.
  const more = rest && rest.events / all >= .005 ? [{ key: REST, ...rest }] : [];
  return <div className={cx(ui.card, ui.stack)}>
    <h3 className={styles.name}>{title}</h3>
    <ol className={cx(ui.miniSteps, ui.roomy)}>{[...lines, ...more].map(({ key, name, href, events }: Line) => <li key={key}>
      <span title={name}>{href ? <Link className={ui.link} href={href}>{name}</Link> : name}</span><b className={styles.much}><span>{count(events)}</span> {percent(events / all)}</b>
      <span className={ui.track} aria-hidden="true"><i style={{ width: `${Math.min(1, events / all) * 100}%`, ...(key === REST ? { background: "var(--border-strong)" } : {}) }} /></span>
    </li>)}</ol>
  </div>;
}

async function Parts({ workspaceId, now, fills, today }: { workspaceId: string; now: Standing; fills: Fills; today: string }) {
  const { month, sites, kinds, names, waiting, events, bytes } = fills, rest = { name: waiting.length ? "Not counted yet, or deleted since" : "Deleted since, or just arrived", events: fills.rest }, all = whole(fills), apart = sites.length > 1, loud = loudest(fills), running = month === today.slice(0, 7), yesterday = daysLater(today, -1), day = running ? yesterday : lastOf(`${month}-01`);
  // Whoever looks need not wait for the round that comes once an hour.
  const [bots, sent] = await Promise.all([botMonth(workspaceId, new Date(`${running ? today : day}T12:00:00Z`)), loud && day.startsWith(month) ? sentIn(loud.site.id, loud.name, day) : { sent: 0, visits: 0 }, ...waiting.map(id => runSoon("usage", id))]);
  const more = sites.slice(SITES), large = weight(fills) > 1 && now.limit !== null && bytes > (now.limit / 10) * EVENT_BYTES, room = now.limit === null ? "" : ` of ${count(now.limit)}`;
  if (!events && !sites.length) return <p className={ui.hint}>Nothing has come in yet.</p>;
  const byKind = <Shares title="By kind" all={all} rest={apart ? undefined : rest} lines={kinds.map(([kind, events]) => ({ key: kind, name: KINDS[kind], events }))} />;
  const largest = names.length > 0 && <Shares title="The largest events beside page views" all={all} lines={names.slice(0, EVENTS).map(({ site, name, events }) => ({ key: `${site.id} ${name}`, name: apart ? `${name}, ${site.name}` : name, events }))} />;
  return <>
    <div className={styles.parts}>
      {apart ? <div className={ui.stack}>
        <Shares title="By site" all={all} rest={rest} lines={[...sites.slice(0, SITES).map(({ id, name, events }) => ({ key: id, name, href: `/${id}`, events })), ...(more.length ? [{ key: "more", name: several(more.length, "more site"), events: more.reduce((sum, { events }) => sum + events, 0) }] : [])]} />
        {largest}
      </div> : byKind}
      {apart ? byKind : largest}
    </div>
    {waiting.length > 0 && fills.rest / all >= .005 && <p className={ui.hint}>We are still counting. Look again in a minute.</p>}
    {loud && <p>{advice(loud.name, loud.events / all, sent)}</p>}
    {large && <p>{`Your events take up ${(bytes / events / 1_000).toFixed(1)} kB each, and the plan has room for ${EVENT_BYTES / 1_000} kB. Long texts in their properties are the usual reason.`}</p>}
    {bots.used > 0 && <p className={ui.hint}>{`Bots have a room of their own beside this: ${count(bots.used)}${room} visits in ${nameOf(month)}.`}</p>}
  </>;
}
