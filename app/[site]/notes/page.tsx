import type { Metadata } from "next";
import Link from "next/link";
import { Note01Icon } from "@hugeicons/core-free-icons";
import { QueryTabs } from "@/components/app/controls";
import { SearchBox } from "@/components/app/search-box";
import { Page, Section, ui } from "@/components/app/ui";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { Icon } from "@/components/arc/lib/icons";
import { AddNote, NewSites, NoteList } from "@/components/notes/list";
import { NoteSources } from "@/components/notes/sources";
import { can } from "@/lib/auth/roles.ts";
import { ago, several } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import type { Site } from "@/lib/core/sites.ts";
import { isOpenDemo } from "@/lib/demo/open.ts";
import { domainsOf, listSources, wordsOf, type SourceView } from "@/lib/notes/sources.ts";
import { countNotes, isPlace, listNotes } from "@/lib/notes/store.ts";
import type { NoteKind } from "@/lib/notes/types.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { openPage, text, type Search } from "@/lib/page.ts";
import { isoDate } from "@/lib/query/range.ts";
import { memberView } from "@/lib/share/view.ts";

export const metadata: Metadata = { title: "Notes" };
const LEAD = "What happened on which day. It stands on the charts, so you still know in three months why a line went up.", EACH = 50;
const SHOWN: Record<string, { label: string; kinds?: NoteKind[] }> = { all: { label: "All" }, notes: { label: "Notes", kinds: ["note"] }, releases: { label: "Releases and commits", kinds: ["release", "commit"] }, mentions: { label: "Mentions", kinds: ["mention"] }, sites: { label: "New sites", kinds: ["source"] }, hidden: { label: "Hidden" } };

/** How a source is doing. Those that send are heard from, and the others are asked. */
function told(site: Site, source: SourceView, now: number): string {
  const { kind, askedAt, okAt, lastAt, error, today } = source, sends = kind === "github" || kind === "gitlab" || kind === "posts", said: string[] = kind === "hackernews" || kind === "bluesky" ? [`Looks for ${wordsOf(site, kind, source.settings).join(", ")}.`] : [];
  if (error) said.push(`${error.replace(/\.$/, "")}.`, okAt ? `It last went well ${ago(okAt, now).toLowerCase()}.` : "");
  else if (sends) said.push(source.ready ? (askedAt ? `Last heard from ${ago(askedAt, now).toLowerCase()}.` : "Waiting for the first message.") : "Waiting for the signing token of GitLab.");
  else said.push(askedAt ? `Asked ${ago(askedAt, now).toLowerCase()}.` : "It is asked within a few minutes.");
  if (source.notes) said.push(`${several(source.notes, "note")}, the last one ${ago(lastAt, now).toLowerCase()}.`);
  if (today.left) said.push(`${several(today.left, "more")} came today than a day has room for.`);
  return said.filter(Boolean).join(" ");
}

export default async function Notes({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), editable = can(member.role, "notes"), connects = can(member.role, "share"), path = `/${site.id}/notes`, given = text(query.kind) ?? "all", show = Object.hasOwn(SHOWN, given) ? given : "all", asked = text(query.q)?.slice(0, 200).trim(), after = text(query.after);
  const [counted, { notes, next }, sources, origin] = await Promise.all([countNotes(site), listNotes(site, { kinds: SHOWN[show].kinds, hidden: show === "hidden", text: asked, after: isPlace(after) ? after : undefined, limit: EACH }, memberView(member.role, member.all)), listSources(site), requestOrigin()]);
  const { hidden, ...rest } = counted, all = Object.values(rest).reduce((sum, n) => sum + n, hidden), now = Date.now(), today = isoDate(new Date(now), site.timezone), place = { siteId: site.id, timezone: site.timezone, currency: site.currency, editable };
  return <Page title="Notes" lead={LEAD} actions={editable ? <AddNote siteId={site.id} timezone={site.timezone} today={today} /> : undefined}>
    {!all ? <EmptyState icon={<Icon icon={Note01Icon} size={20} />} title="No notes yet" description="Write down a new price, a launch or a post. Or let GitHub, a feed or a build do it." /> : <>
      <div className={ui.tableScroll}><QueryTabs name="kind" label="Kind of note" fallback="all" value={show} options={Object.entries(SHOWN).filter(([key]) => key !== "hidden" || hidden > 0 || show === "hidden").map(([value, { label }]) => ({ value, label }))} /></div>
      <Section title={after ? "Older notes" : "The latest"} action={<SearchBox label="Search notes" placeholder="Words or part of a link" />}>
        {notes.length ? <NoteList {...place} notes={notes} /> : <p className={ui.muted}>{asked ? `Nothing says “${asked}”.` : "Nothing here."}</p>}
        {(next || after) && <p className={ui.row}>{after && <Link className={ui.link} href={withQuery(path, query, { after: null })}>Back to the latest</Link>}{next && <Link className={ui.link} href={withQuery(path, query, { after: next })}>Show older ones</Link>}</p>}
      </Section></>}
    {!isOpenDemo(site.id) && <Section title="Where notes come from by themselves" hint="Releases, commits and what others write about you, without anybody having to think of it.">
      {!connects && !sources.length ? <p className={ui.muted}>Nothing is connected. An editor or an admin can do that.</p> : <NoteSources siteId={site.id} sources={sources.map(source => ({ ...source, said: told(site, source, now) }))} domain={domainsOf(site, "bluesky")[0] ?? "your site"} editable={connects} />}
      {can(member.role, "manage") && <NewSites siteId={site.id} on={site.new_sites} />}
    </Section>}
    {connects && <Section title="From a build or a script" hint="With the key of your server, the one for events."><CodeBlock language="bash" filename="terminal" code={`curl ${origin}/api/v1/notes \\\n  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"text": "Version 2.4", "kind": "release", "link": "https://example.com/changelog"}'`} /></Section>}
  </Page>;
}
