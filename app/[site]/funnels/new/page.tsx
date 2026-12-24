import type { Metadata } from "next";
import { NotAllowed } from "@/components/app/ask-admin";
import { Alert } from "@/components/arc/alert/alert";
import { RangePicker } from "@/components/app/controls";
import { FilterBar } from "@/components/app/filter-bar";
import { FunnelEditor } from "@/components/app/funnel-editor";
import { LinkButton } from "@/components/app/link-button";
import { Part } from "@/components/app/part";
import { cx, Page, Section, ui } from "@/components/app/ui";
import { can } from "@/lib/auth/roles.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { count, percent } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { narrowed, openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { parseFunnel, runFunnel, type FunnelDraft } from "@/lib/query/funnels.ts";
import { known, type Known } from "@/lib/query/known.ts";
import type { Range } from "@/lib/query/range.ts";
import { suggestFunnels } from "@/lib/query/suggest.ts";

export const metadata: Metadata = { title: "New funnel" };

/** Ready-made funnels from the site's own events, with today's numbers in them. */
async function suggestions({ site, names, range, query }: { site: Site; names: Known; range: Range; query: Record<string, string | string[] | undefined> }) {
  const found = await suggestFunnels(site, names), results = await Promise.all(found.map(({ draft }) => runFunnel(site, draft, range)));
  if (!found.length) return null;
  return <Section title="Made from your events" hint={`Pick one to start from. You can change everything in it. ${range.label}.`}>
    <div className={ui.columns}>{found.map(({ key, text, draft }, i) => {
      const { steps, entered, completed, small } = results[i];
      return <article key={key} className={cx(ui.card, ui.stack)}>
        <div><h3 className={ui.cardTitle}>{draft.name}</h3><p className={ui.hint}>{text} {entered ? `${count(completed)} of ${count(entered)} finished${small ? "" : `, ${percent(completed / entered)}`}.` : "Nobody started in this period."}</p></div>
        <ol className={ui.miniSteps}>{steps.map((step, index) => <li key={index}><span title={step.label}>{step.label}</span><span className={ui.track} aria-hidden="true"><i style={{ width: `${step.fromStart * 100}%` }} /></span><b>{count(step.count)}</b></li>)}</ol>
        <div><LinkButton variant="secondary" href={carry(`/${site.id}/funnels/new`, query, { draft: JSON.stringify(draft) })}>Start from this</LinkButton></div>
      </article>;
    })}</div>
  </Section>;
}

/** A link can carry a whole funnel, which is how a suggestion, a copy and an assistant hand one over. */
function readDraft(value: string | undefined): { draft?: FunnelDraft; problem?: string } {
  if (!value) return {};
  try { return { draft: parseFunnel(JSON.parse(value)) }; } catch (error) { return { problem: error instanceof SyntaxError ? "The link is not complete." : (error as Error).message }; }
}

export default async function NewFunnel({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { address, site, member, range, query } = await openPage(params, searchParams);
  if (!can(member.role, "manage")) return <NotAllowed site={site} right="manage" title="New funnel" back={{ to: "/funnels", label: "All funnels" }} />;
  const [names, { bar }] = await Promise.all([known(site.id), narrowed(site, member, query, "funnels")]), nouns = plural(site.account_noun), given = text(query.draft), { draft, problem } = readDraft(given), asked = text(query.start), start = asked?.startsWith("/") ? asked.slice(0, 300) : names.events.find(name => name === asked), first = start ?? (names.events.includes(site.signup_event) ? site.signup_event : "");
  return <Page title="New funnel" lead={draft ? undefined : `Choose what people do first, then what should follow. You see how many ${nouns} get that far while you write it.`} back={{ href: carry(`/${site.id}/funnels`, query), label: "Funnels" }} actions={<RangePicker {...rangeProps(range, site.timezone)} />}>
    <FilterBar {...bar} never="A funnel is written with the numbers of everybody. Saved, it follows your filters." />
    {problem && <Alert tone="warning" title="This funnel could not be opened">{problem} You can write it here instead.</Alert>}
    {!draft && !start && <Part address={address} instead={busy => busy ? <Section title="Made from your events"><p className={ui.hint}>{busy}</p></Section> : <p className={ui.hint} role="status">Looking for funnels in your events…</p>}>{() => suggestions({ site, names, range, query })}</Part>}
    <Section title={draft || start ? "Your funnel" : "Write your own"}><div className={ui.card}>
      <FunnelEditor key={given ?? start ?? "own"} siteId={site.id} id={null} known={names} noun={site.account_noun} nouns={nouns} period={range.label} draft={draft ?? { name: "", entity: "account", ordering: "sequential", window_hours: 720, steps: [first.startsWith("/") ? { page: first } : { event: first }, { event: "" }] }} />
    </div></Section>
  </Page>;
}
