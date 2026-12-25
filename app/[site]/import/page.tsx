import type { Metadata } from "next";
import { AskAdmin } from "@/components/app/ask-admin";
import { Page, Section, ui } from "@/components/app/ui";
import { Bring } from "@/components/import/bring";
import { ImportList, type ImportRow } from "@/components/import/import-list";
import { can } from "@/lib/auth/roles.ts";
import type { Site } from "@/lib/core/sites.ts";
import { ago, clock, count, date, several } from "@/lib/format.ts";
import { daysText } from "@/lib/history/plan.ts";
import { howMany } from "@/lib/history/rows.ts";
import { listImports, whatIsThere, type Import } from "@/lib/history/store.ts";
import { carry } from "@/lib/href.ts";
import { openPage, type Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Bring your history" };

/** What a row of the list says about one import. */
function rowOf(site: Site, one: Import, now: number): ImportRow {
  const { status, days, asked, waits, error, ends, enough, byKey, about, name, notes, rows } = one, reach = days.length ? daysText(days) : "none of its days, because another import has them", state = status === "leaving" ? "leaving" : status === "ready" ? "ready" : status === "settling" ? "moving" : !byKey ? "waiting" : error && !waits ? "stopped" : "moving";
  const far = asked ? `${count(asked.done)} of ${count(asked.of)} questions${asked.minutes ? `, about ${several(asked.minutes, "minute")} left` : ""}. You can close this page` : "Begins in a moment";
  const said = state === "ready" ? `${reach}. ${several(rows, "row")}, brought in ${ago(one.at, now).toLowerCase()}` : state === "leaving" ? "Being taken back" : status === "settling" ? "Adding up" : state === "waiting" ? `${reach}. Choose the same file again, and it goes on where it was` : waits ? `${asked ? `${count(asked.done)} of ${count(asked.of)} questions. ` : ""}Goes on at ${clock(new Date(waits), site.timezone)}` : state === "stopped" ? reach : far;
  return {
    id: one.id, title: `${name}${about ? `, ${about}` : ""}`, said, notes, state, error, enough, byKey, google: one.source === "google", ends: ends ? `When nobody does anything, ${enough ? "what is there counts" : "it is taken back"} on ${date(new Date(ends), site.timezone)}.` : null,
    goes: status === "ready" ? `${several(howMany(days), "day")} leave your reports. Days that another import had before come back to it. You can bring the same numbers in again later.` : "What has arrived so far is deleted. Nothing of it counted yet.",
  };
}

export default async function Imports({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), editable = can(member.role, "share"), now = Date.now();
  const [imports, there] = await Promise.all([listImports(site), editable ? whatIsThere(site) : null]);
  return <Page narrow title="Bring your history" lead="What another tool counted before, as sums of each day. They stand in your reports up to the day before FrondSight counted its first visit." back={{ href: carry(`/${site.id}/settings`, query), label: "Settings" }}>
    {imports.length > 0 && <Section title="What is there"><ImportList siteId={site.id} editable={editable} ask={can(member.role, "remove") ? undefined : <AskAdmin workspace={site.workspace_id} gone />} rows={imports.map(one => rowOf(site, one, now))} /></Section>}
    {there ? <Section title={imports.length ? "Bring in more" : "Bring it in"} hint={there.room ? `There is room for ${count(Math.max(0, there.room.left))} more rows. A day takes one for its total, and one for each page, source, country and the like.` : undefined}><Bring siteId={site.id} timezone={site.timezone} hostnames={site.hostnames} rules={site.channel_rules} there={there} /></Section>
      : <p className={ui.hint}><AskAdmin workspace={site.workspace_id} right="share" /></p>}
  </Page>;
}
