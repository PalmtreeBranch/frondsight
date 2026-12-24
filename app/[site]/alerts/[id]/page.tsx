import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Alert } from "@/components/arc/alert/alert";
import { RuleActions } from "@/components/app/alert-rules";
import { saysMore, sentRows, tallyText } from "@/components/app/alert-rows.ts";
import { SentList } from "@/components/app/alert-sent";
import { Pager } from "@/components/app/pager";
import { Part } from "@/components/app/part";
import { Download, Page, Section, Table, ui } from "@/components/app/ui";
import { likelyText, trafficText } from "@/lib/alerts/kinds.ts";
import { likelyNow } from "@/lib/alerts/likely.ts";
import { countMatches, describeRule, getRule, looksAtAccounts, matches, matchText, titlesOf, waitingRules, type AccountRule, type StuckConfig } from "@/lib/alerts/rules.ts";
import { tallies } from "@/lib/alerts/save.ts";
import { listSent } from "@/lib/alerts/sent.ts";
import { trafficNow } from "@/lib/alerts/traffic.ts";
import { hasOwn, placesFor, waysOf } from "@/lib/alerts/where.ts";
import { can } from "@/lib/auth/roles.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { ago, count, dateTime } from "@/lib/format.ts";
import { carry } from "@/lib/href.ts";
import { accountName } from "@/lib/names.ts";
import { itemTitle, openPage, pageNumber, type Query, type Search } from "@/lib/page.ts";

type Params = Promise<{ site: string; id: string }>;
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { site, id } = await params;
  return itemTitle(site, async () => (await getRule(site, id))?.name, "Alert");
}
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1), LATEST = 10;

/** Who it is about right now, also those it was never sent for. */
async function Accounts({ site, rule, page, query }: { site: Site; rule: AccountRule; page: number; query: Query }) {
  const perPage = 50, now = Date.now(), noun = site.account_noun, nouns = plural(noun), [total, rows] = await Promise.all([countMatches(site.id, rule), matches(site.id, rule, perPage, (page - 1) * perPage)]);
  const since = rule.kind === "quiet" ? "Last seen doing it" : (rule.config as StuckConfig).after === "created" ? "Created" : "Started";
  // Whoever sees a long list and no message wants to know why.
  const from = rule.enabled && rows.some(row => row.due < rule.created_at) ? ` Messages go out about those that went over the limit after ${dateTime(rule.created_at, site.timezone)}.` : "";
  return <Section title={capital(nouns)} hint={total ? `${matchText(site, total)} The latest first.${from}` : matchText(site, total)} action={total > 0 && <Download href={`/api/app/${site.id}/export?report=alert&id=${rule.id}`} />}>
    {total > 0 && <><Table label={`${capital(nouns)} that match`} head={[{ label: capital(noun) }, { label: since }, { label: "Over the limit since" }, { label: "Last seen" }, { label: "Channel" }]}>
      {rows.map(row => <tr key={row.account_id}><td><Link className={ui.rowLink} href={carry(`/${site.id}/accounts/${encodeURIComponent(row.account_id)}`, query)}>{accountName(site, row.account_id, row.props)}</Link></td>
        <td className={ui.nowrap}>{dateTime(row.since, site.timezone)}</td><td className={ui.nowrap}>{dateTime(row.due, site.timezone)}</td><td className={ui.nowrap}>{ago(row.last_seen_at, now)}</td><td>{row.channel ?? <span className={ui.muted}>No known visit</span>}</td></tr>)}
    </Table><Pager page={page} perPage={perPage} total={total} /></>}
  </Section>;
}

/** How many stand at the highest step already, and where they are listed. */
async function Likely({ site, editable, query }: { site: Site; editable: boolean; query: Query }) {
  const now = await likelyNow(site);
  return <p className={ui.hint}>{likelyText(now, site.account_noun, plural(site.account_noun))} {now.now ? <Link className={ui.link} href={carry(`/${site.id}/accounts`, query, { sort: "likely" })}>See them</Link> : now.off && editable && <Link className={ui.link} href={carry(`/${site.id}/settings`, query)}>Settings</Link>}</p>;
}

/** One alert: whether it goes, what it is about now, and what it sent. */
export default async function AlertPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), rule = await getRule(site.id, (await params).id);
  if (!rule) notFound();
  const manage = can(member.role, "manage"), accounts = looksAtAccounts(rule) ? rule : null, [titles, waiting, ways, tally, sent] = await Promise.all([titlesOf(site.id), accounts ? waitingRules(site, [accounts]) : null, waysOf(site), tallies(site.id), listSent(site, { rule: rule.id, limit: LATEST })]);
  const text = `${describeRule(rule, site.account_noun, { titles, currency: site.currency })}.`, waits = waiting?.get(rule.id), { places, none } = placesFor(ways, rule.to_whom), own = hasOwn(rule.to_whom);
  return <Page title={rule.name} back={{ href: carry(`/${site.id}/alerts`, query), label: "Alerts" }} lead={saysMore(rule.name, text) ? text : undefined} actions={manage && <RuleActions siteId={site.id} id={rule.id} name={rule.name} enabled={rule.enabled} />}>
    {!rule.enabled && <Alert tone="info" title="This alert is off">{accounts ? "The list is still kept up to date, but no messages are sent." : "No messages are sent until it is switched on again."}</Alert>}
    {waits && (rule.enabled ? <Alert tone="warning" title="This alert is on hold">{waits}</Alert> : <Alert tone="warning" title={waits} />)}
    {none && rule.enabled && <Alert tone="warning" title="This alert has nowhere to go">{manage ? none : "None of its places can be reached."} Until that changes, it is only listed here. {manage && <Link className={ui.link} href={own ? carry(`/${site.id}/alerts/${rule.id}/edit`, query) : carry(`/${site.id}/settings`, query, { tab: "notifications" })}>{own ? "Choose where it goes" : "Choose where alerts go"}</Link>}</Alert>}
    {rule.kind === "traffic" && <Part instead={busy => <p className={ui.hint} role="status">{busy ?? "Counting the last hour…"}</p>}>{async () => <p className={ui.hint}>{trafficText(await trafficNow(site))}</p>}</Part>}
    {rule.kind === "likely" && <Likely site={site} editable={manage} query={query} />}
    {accounts && <Part instead={busy => <Section title={capital(plural(site.account_noun))}><p className={ui.hint} role="status">{busy ?? "Looking for those that match…"}</p></Section>}>{() => Accounts({ site, rule: accounts, page: pageNumber(query.p), query })}</Part>}
    <Section title="Sent" hint={`${tallyText(site, tally.get(rule.id))}${manage && places.length ? ` It goes to ${new Intl.ListFormat("en-GB").format(places.map(place => place.name))}.` : ""}`} action={sent.total > LATEST && <Link className={ui.link} href={carry(`/${site.id}/alerts`, query, { tab: "sent", rule: rule.id })}>See all {count(sent.total)}</Link>}>
      {sent.rows.length > 0 && <SentList siteId={site.id} rows={sentRows(site, member.role, sent.rows, true)} editable={manage} />}
    </Section>
  </Page>;
}
