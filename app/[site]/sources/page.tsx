import type { Metadata } from "next";
import Link from "next/link";
import { SignpostIcon } from "@hugeicons/core-free-icons";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { CampaignName } from "@/components/app/campaign-name";
import { FilterChips, FilterMenu, QuerySelect, QueryTabs, RangePicker } from "@/components/app/controls";
import { LinkActions, LinkBuilder } from "@/components/app/link-builder";
import { LinkButton } from "@/components/app/link-button";
import { RuleEditor, type Unsorted } from "@/components/app/rule-editor";
import { RemoveSpend, SpendForm, SpendImport } from "@/components/app/spend-forms";
import { cx, Delta, Download, Page, Section, Stat, Stats, Table, ui, type Head } from "@/components/app/ui";
import { one, sql } from "@/lib/core/db.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { count, money, part, percent } from "@/lib/format.ts";
import { withQuery } from "@/lib/href.ts";
import { listCampaigns, numberIn } from "@/lib/ingest/campaign.ts";
import { CHANNELS } from "@/lib/ingest/channel.ts";
import { valueLabel } from "@/lib/labels.ts";
import { TAGS, type Tag } from "@/lib/links.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { openPage, rangeProps, text, type Search } from "@/lib/page.ts";
import { isModel, MODELS } from "@/lib/query/attribution-math.ts";
import { isSourceBy, SOURCE_BY, sourceReport, UNKNOWN, type SourceBy, type SourceFigures } from "@/lib/query/attribution.ts";
import { humanEvent } from "@/lib/query/conditions.ts";
import { DIMENSIONS, readFilters, type Filters } from "@/lib/query/filters.ts";
import { known } from "@/lib/query/known.ts";
import { before, isoDate, type Range } from "@/lib/query/range.ts";
import { listSpend } from "@/lib/spend.ts";

export const metadata: Metadata = { title: "Sources" };
const VIEWS = [{ value: "sources", label: "Sources" }, { value: "links", label: "Campaign links" }, { value: "spend", label: "Ad spend" }, { value: "rules", label: "Channel rules" }];
const CREDIT = Object.entries(MODELS).map(([value, { label }]) => ({ value, label }));
const BY = Object.entries(SOURCE_BY).map(([value, { label }]) => ({ value, label }));

/** A click on a row narrows the page to it and splits it by what tells the most about it. */
function nextStep(by: SourceBy, value: string, filters: Filters): SourceBy {
  const open = (key: SourceBy) => key !== by && !(key in filters);
  const wish: SourceBy[] = by === "channel" ? (value === "Direct" ? ["entry"] : /^(organic|referral|ai )/i.test(value) ? ["referrer", "entry"] : ["utm_source", "utm_campaign"]) : ({ utm_medium: ["utm_source"], utm_source: ["utm_campaign"], utm_campaign: ["utm_content"], utm_content: ["utm_term"] } as Partial<Record<SourceBy, SourceBy[]>>)[by] ?? [];
  return [...wish, "entry", "channel", "country", "device"].find(key => open(key as SourceBy)) as SourceBy ?? by;
}

export default async function Sources({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, range, query } = await openPage(params, searchParams), view = VIEWS.find(item => item.value === text(query.view))?.value ?? "sources", editable = member.role === "admin";
  return <Page title="Sources" lead="Where visitors come from, and which of those places bring customers." actions={view === "rules" ? undefined : <>{view === "sources" && <FilterMenu siteId={site.id} />}<RangePicker {...rangeProps(range, site.timezone)} /></>}>
    <div className={ui.tableScroll}><QueryTabs name="view" label="View" fallback="sources" value={view} options={VIEWS} /></div>
    {view === "sources" ? <Report site={site} range={range} query={query} /> : view === "links" ? <Links site={site} range={range} editable={editable} /> : view === "spend" ? <Spend site={site} editable={editable} /> : <Rules site={site} editable={editable} />}
  </Page>;
}

async function Report({ site, range, query }: { site: Site; range: Range; query: Record<string, string | string[] | undefined> }) {
  const by = isSourceBy(query.by) ? query.by : "channel", model = isModel(query.credit) ? query.credit : "first", filters = readFilters(query), goal = text(query.goal)?.slice(0, 80) || null, path = `/${site.id}/sources`;
  const [has, names, links] = await Promise.all([
    one("select exists (select 1 from frondsight.sessions where site_id = $1) as visits, exists (select 1 from frondsight.accounts where site_id = $1 and created_at is not null) as accounts, exists (select 1 from frondsight.events where site_id = $1 and revenue is not null) as money, exists (select 1 from frondsight.subscriptions where site_id = $1) as recurring", [site.id]),
    known(site.id), sql<{ id: string; name: string } & Record<Tag, string | null>>("select id, name, utm_source, utm_medium, utm_campaign, utm_content, utm_term from frondsight.links where site_id = $1", [site.id]),
  ]);
  if (!has!.visits && !has!.accounts) return <EmptyState icon={<Icon icon={SignpostIcon} size={20} />} title="No visits recorded yet" description="Put the script on your site, and every visit shows up here with the place it came from." action={<LinkButton href={`/${site.id}/settings?tab=install`}>Add the script</LinkButton>} />;
  const ask = { by, model, goal, filters }, [report, earlier] = await Promise.all([sourceReport(site, range, ask), sourceReport(site, before(range), ask)]);
  const { totals } = report, past = earlier.totals, write = (value: number) => money(value, site.currency), nouns = plural(site.account_noun), linkNames = Object.fromEntries(links.map(link => [link.id, link.name])), spent = report.rows.some(row => row.cost);

  const paying = has!.money || has!.recurring;
  type Column = { key: keyof SourceFigures | "rate" | "each" | "perNew" | "return"; label: string; cell: (row: SourceFigures) => string; sort?: keyof SourceFigures };
  const columns: Column[] = [
    { key: "visitors", label: "Visitors", cell: row => count(row.visitors), sort: "visitors" },
    ...(goal ? [{ key: "goals", label: humanEvent(goal), cell: (row: SourceFigures) => part(row.goals), sort: "goals" } as Column] : []),
    ...(has!.accounts ? [{ key: "signups", label: `New ${nouns}`, cell: (row: SourceFigures) => part(row.signups), sort: "signups" } as Column, { key: "rate", label: "Signed up", cell: (row: SourceFigures) => (row.visitors && row.signups <= row.visitors ? percent(row.signups / row.visitors) : "") } as Column] : []),
    ...(paying ? [{ key: "customers", label: "New paying", cell: (row: SourceFigures) => part(row.customers), sort: "customers" } as Column] : []),
    ...(has!.recurring ? [{ key: "recurring", label: "New recurring", cell: (row: SourceFigures) => (row.recurring ? write(Math.round(row.recurring)) : ""), sort: "recurring" } as Column] : []),
    ...(has!.money ? [{ key: "revenue", label: "Revenue", cell: (row: SourceFigures) => write(row.revenue), sort: "revenue" } as Column, { key: "each", label: "Per visitor", cell: (row: SourceFigures) => (row.visitors && row.revenue > 0 ? write(Math.round((row.revenue / row.visitors) * 100) / 100) : "") } as Column] : []),
    ...(spent ? [{ key: "cost", label: "Ad spend", cell: (row: SourceFigures) => (row.cost ? write(Math.round(row.cost)) : ""), sort: "cost" } as Column, { key: "perNew", label: "Cost per new paying", cell: (row: SourceFigures) => (row.cost && row.customers >= .05 ? write(Math.round(row.cost / row.customers)) : "") } as Column, { key: "return", label: "Return", cell: (row: SourceFigures) => (row.cost ? percent(row.revenue / row.cost) : "") } as Column] : []),
  ];
  const sort = columns.find(column => column.sort && column.sort === text(query.sort))?.sort, rows = sort ? [...report.rows].sort((a, b) => (b[sort] ?? 0) - (a[sort] ?? 0)) : report.rows, shown = rows.slice(0, 200);
  const head: Head[] = [{ label: SOURCE_BY[by].label }, ...columns.map(column => ({ label: column.label, num: true, href: column.sort && withQuery(path, query, { sort: column.sort === sort ? null : column.sort }), sorted: !!column.sort && column.sort === sort }))];
  const into = (value: string) => {
    if (value === UNKNOWN) return null;
    if (by === "link") { const link = links.find(item => item.id === value); return link ? withQuery(path, query, { ...Object.fromEntries(TAGS.map(tag => [tag, link[tag]])), by: "entry", sort: null }) : null; }
    const next = nextStep(by, value, filters);
    return withQuery(path, query, { [by]: value, by: next === "channel" ? null : next, sort: null });
  };
  const goals = [...new Set([...(goal ? [goal] : []), ...names.events])].slice(0, 100);
  return <>
    <FilterChips />
    <Stats>
      <Stat label="Visitors" value={count(totals.visitors)} delta={<Delta value={totals.visitors} previous={past.visitors} />} />
      {goal && <Stat label={humanEvent(goal)} value={part(totals.goals)} delta={<Delta value={totals.goals} previous={past.goals} format={part} />} />}
      {has!.accounts && <Stat label={`New ${nouns}`} value={part(totals.signups)} delta={<Delta value={totals.signups} previous={past.signups} format={part} />} />}
      {paying && <Stat label={`New paying ${nouns}`} value={part(totals.customers)} delta={<Delta value={totals.customers} previous={past.customers} format={part} />} />}
      {has!.recurring && <Stat label="New recurring" value={write(Math.round(totals.recurring))} delta={<Delta value={totals.recurring} previous={past.recurring} format={value => write(Math.round(value))} />} />}
      {has!.money && <Stat label="Revenue" value={write(Math.round(totals.revenue))} delta={<Delta value={totals.revenue} previous={past.revenue} format={value => write(Math.round(value))} />} />}
      {report.ads && <Stat label="Return on ad spend" value={percent(report.ads.earned / report.ads.spent)} note={`${write(Math.round(report.ads.earned))} from ${write(Math.round(report.ads.spent))}`} />}
    </Stats>
    <Section title="From visit to customer" hint={has!.accounts || paying || goal ? MODELS[model].hint : undefined} action={<Download href={withQuery(`/api/app/${site.id}/export`, query, { report: "sources", view: null })} />}>
      <div className={ui.picks}>
        <QuerySelect name="by" label="Split by" fallback="channel" value={by} options={BY} />
        {(has!.accounts || paying || goal) && <QuerySelect name="credit" label="Give the credit to" fallback="first" value={model} options={CREDIT} />}
        {goals.length > 0 && <QuerySelect name="goal" label="Also count" fallback="none" value={goal ?? "none"} options={[{ value: "none", label: "No other event" }, ...goals.map(name => ({ value: name, label: humanEvent(name) }))]} />}
      </div>
      {!shown.length ? <p className={ui.card}>Nothing matches in this period.</p> : <Table label="Sources" head={head}>
        {shown.map(row => { const href = into(row.value), label = valueLabel(by, row.value, linkNames); return <tr key={row.value}><td>{href ? <Link className={cx(ui.rowLink, ui.truncate)} href={href} scroll={false} title={`Narrow to ${label}`}>{label}</Link> : <span className={ui.muted}>{label}</span>}</td>{columns.map(column => <td key={column.key} className={ui.num}>{column.cell(row)}</td>)}</tr>; })}
      </Table>}
      {has!.recurring && shown.some(row => row.recurring) && <p className={ui.hint}>New recurring is what the new customers pay a month. <Link className={ui.link} href={withQuery(`/${site.id}/revenue`, query, { view: "recurring", split: by, by: null, goal: null, sort: null })}>See what became of all customers from a source</Link>.</p>}
      {rows.length > shown.length && <p className={ui.hint}>The first {shown.length} of {count(rows.length)} are shown. The download has all of them.</p>}
      {by === "utm_campaign" && shown.some(row => numberIn(row.value)) && <p className={ui.hint}>An ad that says only the number of its campaign is listed by that number. <Link className={ui.link} href={`${path}?view=links#campaigns`}>Give it a name</Link>, or bring in what the ads cost with the column Campaign ID.</p>}
      {report.truncated && <p className={ui.hint}>This period has more {nouns} than one report can follow, so the latest 50,000 are counted. Choose a shorter period for exact numbers.</p>}
      {!Object.keys(filters).length && totals.visitors >= 20 && report.direct / totals.visitors > .4 && <p className={ui.hint}>{count(report.direct)} of {count(totals.visitors)} visitors came without saying from where. Links in emails, apps and documents often lose it. <Link className={ui.link} href={`${path}?view=links`}>Give those links tags</Link> to see them here.</p>}
    </Section>
  </>;
}

async function Links({ site, range, editable }: { site: Site; range: Range; editable: boolean }) {
  const links = await sql<{ id: string; name: string; url: string }>("select id, name, url from frondsight.links where site_id = $1 order by created_at desc", [site.id]);
  const [report, campaigns] = await Promise.all([links.length ? sourceReport(site, range, { by: "link", model: "last_known" }) : null, listCampaigns(site.id, new Date(Date.now() - 90 * 86_400_000))]), of = new Map(report?.rows.map(row => [row.value, row]));
  return <>
    <Section title="Make a link" hint="An address with tags tells this page where a visitor came from, also when the browser does not."><LinkBuilder siteId={site.id} home={site.hostnames[0] ? `https://${site.hostnames[0]}/` : ""} rules={site.channel_rules} editable={editable} /></Section>
    <Section title="Saved links" hint={links.length ? "Credit goes to the last visit that came from somewhere." : undefined}>{links.length ? <Table label="Saved links" head={[{ label: "Link" }, { label: "Visitors", num: true }, { label: `New ${plural(site.account_noun)}`, num: true }, { label: "New paying", num: true }, { label: "Revenue", num: true }, { label: "", num: true }]}>
      {links.map(link => { const row = of.get(link.id); return <tr key={link.id}><td><span className={ui.itemText}><strong>{link.name}</strong><span className={cx(ui.hint, ui.truncate)} title={link.url}>{link.url.replace(/^https?:\/\//, "")}</span></span></td><td className={ui.num}>{count(row?.visitors ?? 0)}</td><td className={ui.num}>{part(row?.signups ?? 0)}</td><td className={ui.num}>{part(row?.customers ?? 0)}</td><td className={ui.num}>{money(row?.revenue ?? 0, site.currency)}</td><td className={ui.num}><LinkActions siteId={site.id} id={link.id} name={link.name} url={link.url} editable={editable} /></td></tr>; })}
    </Table> : <p className={ui.card}>No links saved yet. A link works without being saved. Saving it adds it to this list, with what it brought.</p>}</Section>
    {campaigns.length > 0 && <Section id="campaigns" title="Campaigns from ads" hint="Many ads say only the number of their campaign. Costs with the column Campaign ID bring the names along, and you can give a name yourself."><Table label="Campaigns from ads" head={[{ label: "Campaign" }, { label: "In the ad account" }, { label: "Visitors in 90 days", num: true }, ...(editable ? [{ label: "", num: true }] : [])]}>
      {campaigns.map(({ id, title, name, source, visitors, tagged }) => <tr key={id}><td>{name ?? <span className={ui.muted}>No name yet</span>}</td><td><span className={ui.itemText}>{title && <span>{title}</span>}<span className={ui.hint}>{[source, id].filter(Boolean).join(", ")}</span></span></td><td className={ui.num}>{count(visitors)}</td>{editable && <td className={ui.num}>{tagged ? <span className={ui.hint}>Named on the link</span> : <CampaignName siteId={site.id} id={id} label={`campaign ${title ?? id}`} name={name} />}</td>}</tr>)}
    </Table></Section>}
  </>;
}

async function Spend({ site, editable }: { site: Site; editable: boolean }) {
  const [groups, origin] = await Promise.all([listSpend(site.id), requestOrigin()]), today = isoDate(new Date(), site.timezone), channels = [...new Set(["Paid search", "Paid social", ...CHANNELS.filter(name => name !== "Direct"), ...site.channel_rules.map(rule => rule.channel)])];
  return <>
    {editable && <Section title="Bring in what you paid" hint={`Then Sources and Revenue show what a new customer costs and what you get back. Amounts are in ${site.currency}.`} action={<SpendForm siteId={site.id} currency={site.currency} channels={channels} today={today} />}><SpendImport siteId={site.id} currency={site.currency} channels={channels} today={today} /></Section>}
    <Section title="Saved">{groups.length ? <Table label="Ad spend" head={[{ label: "Channel" }, { label: "Source" }, { label: "Campaign" }, { label: "Days" }, { label: "Amount", num: true }, { label: "", num: true }]}>
      {groups.map(group => <tr key={JSON.stringify([group.channel, group.source, group.campaign])}><td>{group.channel}</td><td>{group.source ?? <span className={ui.muted}>None</span>}</td><td><span className={ui.itemText}><span className={ui.truncate}>{group.campaign ?? <span className={ui.muted}>None</span>}</span>{group.title && <span className={ui.hint}>{group.title} in the ad account</span>}</span></td><td className={ui.nowrap}>{group.from === group.to ? group.from : `${group.from} to ${group.to}`}</td><td className={ui.num}>{money(group.amount, site.currency)}</td><td className={ui.num}>{editable && <RemoveSpend siteId={site.id} group={{ channel: group.channel, source: group.source, campaign: group.campaign }} />}</td></tr>)}
    </Table> : <p className={ui.card}>No ad spend yet.{editable ? "" : " Only an admin can add it."}</p>}</Section>
    {editable && <Section title="Send it every day instead" hint="With a write key from Settings, Tracking. The same day and campaign sent again replaces the amount."><CodeBlock language="bash" filename="Terminal" code={`curl ${origin}/api/v1/spend \\\n  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \\\n  -d '{"rows":[{"date":"${today}","source":"google","campaign":"spring-launch","amount":250}]}'`} /></Section>}
  </>;
}

async function Rules({ site, editable }: { site: Site; editable: boolean }) {
  const since = new Date(Date.now() - 90 * 86_400_000);
  const unsorted = await sql<Unsorted>(
    `select * from (select 'utm_source' as field, utm_source as value, count(distinct visitor_id)::int as visitors, min(channel) as channel from frondsight.sessions where site_id = $1 and started_at > $2 and channel = 'Other campaign' and utm_source is not null group by 2
     union all select 'referrer_host', referrer_host, count(distinct visitor_id)::int, min(channel) from frondsight.sessions where site_id = $1 and started_at > $2 and channel = 'Referral' and referrer_host is not null and utm_source is null group by 2) x order by visitors desc, value limit 8`, [site.id, since]);
  return <Section title="Channel rules" hint={`Visits are sorted into channels such as ${CHANNELS.slice(1, 3).map(name => name.toLowerCase()).join(", ")} and ${CHANNELS[3].toLowerCase()} on their own. Add a rule for what only you know, such as a podcast you sponsor. Rules are tried from the top, and also change visits from before.`}>
    {editable ? <RuleEditor key={JSON.stringify(site.channel_rules)} siteId={site.id} rules={site.channel_rules} channels={[...new Set([...CHANNELS, ...site.channel_rules.map(rule => rule.channel)])]} unsorted={unsorted} /> : site.channel_rules.length ? <Table label="Channel rules" head={[{ label: "When" }, { label: "Value" }, { label: "Counts as" }]}>{site.channel_rules.map(rule => <tr key={rule.id}><td>{DIMENSIONS[({ referrer_host: "referrer", landing_path: "entry" } as Record<string, "referrer" | "entry">)[rule.field] ?? (rule.field as "utm_source")].label}</td><td>{rule.value}</td><td>{rule.channel}</td></tr>)}</Table> : <p className={ui.card}>There are no rules. Only an admin can add them.</p>}
  </Section>;
}
