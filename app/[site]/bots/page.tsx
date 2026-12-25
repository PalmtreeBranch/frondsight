import type { Metadata } from "next";
import Link from "next/link";
import { AiBrain01Icon } from "@hugeicons/core-free-icons";
import { AskAdmin } from "@/components/app/ask-admin";
import { Companies, Files, Missed, Never, Pages } from "@/components/app/bots-tables";
import { QueryTabs, RangePicker } from "@/components/app/controls";
import { FilterBar } from "@/components/app/filter-bar";
import { LineTicks, NoLines } from "@/components/app/line-ticks";
import { LinkButton } from "@/components/app/link-button";
import { Pager } from "@/components/app/pager";
import { SearchBox } from "@/components/app/search-box";
import { SeriesChart } from "@/components/app/series-chart";
import { cx, Delta, Page, Section, Stat, Stats, ui } from "@/components/app/ui";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { can } from "@/lib/auth/roles.ts";
import { CLASSES, type BotClass } from "@/lib/bots/data.ts";
import { idsOf, nameOf, wordsIn } from "@/lib/bots/groups.ts";
import { publicBot } from "@/lib/bots/public.ts";
import { botSettings } from "@/lib/bots/settings.ts";
import { count, percent, pointLabels } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { narrowed as narrowedBy, openPage, pageNumber, rangeProps, text, type Search } from "@/lib/page.ts";
import { botFiles, botPages, botReport, botSeries, botState, followed, errorShare, neverFetched, type BotFilters, type BotSeries } from "@/lib/query/bots.ts";
import { wholeHours } from "@/lib/query/range.ts";
import { listed } from "@/lib/sync/words.ts";

export const metadata: Metadata = { title: "Bots" };
const LEAD = "Assistants, search engines and other programs that read your pages. They are no visitors and count nowhere else.", EACH = 50, /** As many lines as can be told apart. */ LINES = 8, WEEK = 7 * 86_400_000;
const TABS = [{ value: "all", label: "All" }, ...Object.entries(CLASSES).map(([value, { label }]) => ({ value, label }))];

export default async function Bots({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, range: asked, query } = await openPage(params, searchParams), path = `/${site.id}/bots`, state = await botState(site), range = wholeHours(asked, site.timezone);
  if (!state.last) return <Page title="Bots" lead={LEAD}><EmptyState icon={<Icon icon={AiBrain01Icon} size={20} />} title="See which assistants read your site" description="ChatGPT, Claude, Google and others run no scripts, so your own server has to tell which of them opened which page. One file or one setting does it."
    action={can(member.role, "manage") ? <LinkButton href={carry(`/${site.id}/settings`, query, { tab: "bots" })}>Connect it</LinkButton> : <AskAdmin workspace={site.workspace_id} />} /></Page>;

  const type = Object.hasOwn(CLASSES, text(query.class) ?? "") ? (text(query.class) as BotClass) : undefined, bot = wordsIn([text(query.bot)])[0], doubted = text(query.unconfirmed) === "1", wanted = text(query.q)?.slice(0, 200).trim(), number = pageNumber(query.p);
  // What is hidden in the settings is counted all the same, and shown when somebody asks for it: by a link below, or by naming one bot.
  const { unseen } = botSettings(site), bare = text(query.hidden) === "1", without = bot || bare ? [] : unseen, some = unseen.length > 4 ? [...unseen.slice(0, 3).map(nameOf), `${unseen.length - 3} more`] : unseen.map(nameOf);
  // A class and a company together mean what is in both, and nothing when there is no such bot.
  const both = [...(bot ? idsOf([bot]) : [])].filter(id => !type || idsOf([`class:${type}`]).has(id)), wide: BotFilters = { ...(bot ? { only: [bot] } : {}), without, believed: !doubted }, filters: BotFilters = { ...wide, ...(type || bot ? { only: bot ? (both.length ? both : ["-"]) : [`class:${type}`] } : {}) };
  // Ticked rows are drawn: companies and bots in place of the purposes, and pages above their table. With a purpose chosen, a tick counts
  // while its row can be there: not for a bot that comes for something else, nor for a company with one bot of the kind, which has the row.
  const ofType = type && idsOf([`class:${type}`]), inType = (word: string) => [...idsOf([word])].filter(id => ofType?.has(id)).length;
  const several = (value: string | string[] | undefined) => [...new Set([value ?? []].flat())].filter(Boolean).slice(0, LINES), asLines = several(query.line), ticked = asLines.filter(word => wordsIn([word]).length > 0 && !/^(class|kind):/.test(word) && (!type || inType(word) > (word.startsWith("company:") ? 1 : 0))), read = several(query.read).map(path => path.slice(0, 1_000));
  const [{ bar }, report, everything, narrowed, drawn, chosen, pages, missed, files, never] = await Promise.all([
    narrowedBy(site, member, query, "visits"),
    botReport(site, range, wide), botReport(site, range, { ...wide, believed: false }), type ? botReport(site, range, filters) : null, ticked.length ? followed(site, range, filters, ticked) : botSeries(site, range, bot ? "bot" : type ? "company" : "class", filters), read.length ? botSeries(site, range, "page", filters, read) : null,
    botPages(site, range, { ...filters, ...(wanted ? { page: wanted } : {}) }, { limit: EACH, offset: (number - 1) * EACH }), botPages(site, range, filters, { missed: true, limit: 10 }), botFiles(site, range, filters),
    state.first && Date.now() - Date.parse(state.first) > WEEK ? neverFetched(site, range, ["class:answer", "class:search"], { limit: 10 }) : null,
  ]);
  const shown = narrowed ?? report, share = errorShare(shown.totals), about = shown.exact ? "" : "About ", failed = everything.totals.failed, open = Date.now() - range.to.getTime() < 60_000 ? drawn.at.length - 1 : undefined;
  const chart = (label: string, { at, lines }: BotSeries) => <SeriesChart key={label} kind="lines" label={label} unit="count" series={lines.map(({ id, name }) => ({ key: id, name }))} points={at.map((at, i) => ({ ...pointLabels(at, range.bucket), values: lines.map(line => line.values[i]) }))} openFrom={open} />;
  return <Page title="Bots" lead={LEAD} actions={<RangePicker {...rangeProps(asked, site.timezone)} />}>
    <FilterBar {...bar} never="Filters are about visitors, and bots are none." />
    <div className={ui.tableScroll}><QueryTabs name="class" label="What they come for" fallback="all" value={type ?? "all"} options={TABS} /></div>
    {range !== asked && <p className={ui.hint}>Bots are counted by the hour, so this is {range.label}.</p>}
    <p className={ui.hint}>{type ? CLASSES[type].text : "Every page or file that a bot asked for counts once."}{bot && <> Only {nameOf(bot)}. <Link className={ui.link} href={withQuery(path, query, { bot: null, p: null })}>Show all</Link>{publicBot(bot) && <>. <Link className={ui.link} href={`/bots/${bot}`}>What it is, and how to keep it out</Link></>}</>}</p>
    <Stats>
      <Stat label="Pages fetched" value={`${about}${count(shown.totals.fetches)}`} delta={<Delta range={range} value={shown.totals.fetches} previous={shown.before?.fetches ?? 0} />} />
      {!type && report.classes.filter(item => item.id !== "other").map(item => <Stat key={item.id} label={item.name} value={count(item.fetches)} delta={<Delta range={range} value={item.fetches} previous={item.before} />} />)}
      <Stat label="Ended with an error" value={share === null ? "Unknown" : percent(share, 1)} note={share === null ? "Your setup does not tell how a page was answered" : undefined} />
    </Stats>
    {!shown.totals.fetches && !shown.before?.fetches ? <p className={ui.muted}>No {bot ? nameOf(bot) : "such bot"} came in this period.</p> : <>
      <LineTicks most={LINES} gone={asLines.filter(word => !ticked.includes(word))}>
        <Section title={ticked.length === 1 ? `Pages fetched by ${nameOf(ticked[0])}` : "Pages fetched over time"} action={ticked.length > 0 && <NoLines />} hint={ticked.length ? undefined : `Tick up to ${LINES} companies or bots below to hold them against each other.`}>{chart("Pages fetched by bots", drawn)}</Section>
        <Companies companies={shown.companies} place={{ path, query, range }} all={text(query.all) === "1"} />
      </LineTicks>
      <Section title="What they read" action={<SearchBox label="Search pages" placeholder="/blog/* or part of an address" />}>
        {pages.pages.length || chosen ? <LineTicks most={LINES} name="read">
          {chosen ? <section className={cx(ui.card, ui.stack)} aria-label="Ticked pages over time"><div className={cx(ui.row, ui.between)}><h3 className={ui.cardTitle}>{chosen.lines.length === 1 ? `${chosen.lines[0].name} over time` : "Ticked pages over time"}</h3><NoLines /></div>{chart("Fetches of the ticked pages", chosen)}</section> : pages.pages.length > 1 && <p className={ui.hint}>Tick up to {LINES} pages to see them over time.</p>}
          {pages.pages.length ? <><Pages pages={pages.pages} range={range} /><Pager page={number} perPage={EACH} total={pages.of} /></> : <p className={ui.muted}>{wanted ? `No bot asked for “${wanted}” in this period.` : "Nothing in this period."}</p>}
        </LineTicks> : <p className={ui.muted}>{wanted ? `No bot asked for “${wanted}” in this period.` : "Nothing in this period."}</p>}
      </Section>
      <div className={ui.columns}><Missed pages={missed.pages} told={shown.totals.told > 0} /><Files files={files} /></div>
      {never && <Never never={never} />}
    </>}
    {failed > 0 && <p className={ui.hint}>{doubted ? `This counts ${count(failed)} that said they were a bot and could not be confirmed. ` : `${count(failed)} more said they were a bot and could not be confirmed. `}<Link className={ui.link} href={withQuery(path, query, { unconfirmed: doubted ? null : "1", p: null })}>{doubted ? "Leave them out" : "Show them"}</Link></p>}
    {unseen.length > 0 && !bot && <p className={ui.hint}>{`${bare ? "This also shows what is hidden here otherwise" : "Hidden here, and counted all the same"}: ${listed(some, "and")}. `}<Link className={ui.link} href={withQuery(path, query, { hidden: bare ? null : "1", p: null })}>{bare ? "Hide it again" : "Show what is hidden"}</Link></p>}
  </Page>;
}
