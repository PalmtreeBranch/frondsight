import type { Metadata } from "next";
import Link from "next/link";
import { Notification01Icon } from "@hugeicons/core-free-icons";
import { Alert } from "@/components/arc/alert/alert";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Icon } from "@/components/arc/lib/icons";
import { RuleRow } from "@/components/app/alert-rules";
import { saysMore, sentRows, tallyText } from "@/components/app/alert-rows.ts";
import { SentList } from "@/components/app/alert-sent";
import sentStyles from "@/components/app/alert-sent.module.css";
import { AskAdmin } from "@/components/app/ask-admin";
import { QuerySelect, QueryTabs } from "@/components/app/controls";
import { LinkButton } from "@/components/app/link-button";
import { Pager } from "@/components/app/pager";
import { Part } from "@/components/app/part";
import { cx, Download, Page, ui } from "@/components/app/ui";
import { countMatches, describeRule, listRules, looksAtAccounts, matchText, staleSource, titlesOf, waitingRules, type Rule } from "@/lib/alerts/rules.ts";
import { tallies } from "@/lib/alerts/save.ts";
import { askedOf, listSent, RESULTS, type Result } from "@/lib/alerts/sent.ts";
import { hasOwn, placesFor, waysOf } from "@/lib/alerts/where.ts";
import { can, type Role } from "@/lib/auth/roles.ts";
import { hosted } from "@/lib/core/env.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { an } from "@/lib/format.ts";
import { carry, withQuery } from "@/lib/href.ts";
import { openPage, pageNumber, text, type Query, type Search } from "@/lib/page.ts";

export const metadata: Metadata = { title: "Alerts" };
/** An alert that is turned on or changed starts afresh, with a new time. In the order of those times it would jump away from the pointer. */
const byName = (a: Rule, b: Rule) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id);
const TABS = [{ value: "alerts", label: "Alerts" }, { value: "sent", label: "Sent" }];

async function Rules({ site, role, rules, query }: { site: Site; role: Role; rules: Rule[]; query: Query }) {
  const manage = can(role, "manage"), share = can(role, "share"), looking = rules.filter(looksAtAccounts), nouns = plural(site.account_noun), add = manage && <LinkButton href={carry(`/${site.id}/alerts/new`, query)} size="md">New alert</LinkButton>;
  if (!rules.length) return <EmptyState icon={<Icon icon={Notification01Icon} size={20} />} title="No alerts yet" description={`For example: tell me when somebody pays, when the traffic jumps, or when a new ${site.account_noun} has not finished onboarding within two days.`} action={add || undefined} />;
  const [titles, stale, waiting, ways, sent] = await Promise.all([titlesOf(site.id), looking.some(rule => rule.enabled) ? staleSource(site.id) : null, waitingRules(site, looking), waysOf(site), tallies(site.id)]);
  const naming = { titles, currency: site.currency }, usual = placesFor(ways), lost = usual.none && rules.some(rule => rule.enabled && !hasOwn(rule.to_whom));
  // Whoever was chosen can have left the workspace since.
  const why = ways.some(way => way.on) ? manage ? usual.none : "None of the places that are set up can be reached." : hosted() && site.alert_emails.length ? "Nobody who was chosen for these messages is in this workspace any more." : "No place is set up that messages could go to.";
  return <>
    {stale && <Alert tone="warning" title={`Alerts about ${nouns} are on hold`}>&quot;{stale}&quot; has not been read for two hours, so every {site.account_noun} could look stuck. Messages go out again when it has caught up. {share && <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "database" })}>See what is wrong</Link>}</Alert>}
    {lost && <Alert tone="warning" title="Alerts have nowhere to go">{why} Until that changes, they are only listed under Sent. {share ? <Link className={ui.link} href={carry(`/${site.id}/settings`, query, { tab: "notifications" })}>Choose where they go</Link> : hosted() && <AskAdmin workspace={site.workspace_id} />}</Alert>}
    <div className={ui.group}>{rules.map(rule => {
      const own = hasOwn(rule.to_whom), { places, none } = own ? placesFor(ways, rule.to_whom) : usual, waits = waiting.get(rule.id), accounts = looksAtAccounts(rule) ? rule : null, text = describeRule(rule, site.account_noun, naming);
      return <RuleRow key={rule.id} siteId={site.id} id={rule.id} name={rule.name} text={saysMore(rule.name, text) ? `${text}.` : undefined} enabled={rule.enabled} editable={manage} badge={waits ? "Waiting" : own && none ? "Goes nowhere" : undefined}>
        {accounts && <span className={ui.hint}><Part instead={busy => busy ?? "Counting…"}>{async () => <Link className={ui.link} href={carry(`/${site.id}/alerts/${rule.id}`, query)}>{matchText(site, await countMatches(site.id, accounts))}</Link>}</Part></span>}
        {waits && <span className={ui.hint}>{waits}</span>}
        {manage && own && <span className={ui.hint}>{none ?? `Only to ${new Intl.ListFormat("en-GB").format(places.map(place => place.name))}.`}</span>}
        <span className={ui.hint}>{tallyText(site, sent.get(rule.id))}</span>
      </RuleRow>;
    })}</div>
  </>;
}

const PER_PAGE = 50;
async function Sent({ site, role, rules, query }: { site: Site; role: Role; rules: Rule[]; query: Query }) {
  const { summaries, result, ...asked } = askedOf({ rule: text(query.rule), result: text(query.result) }), rule = rules.find(one => one.id === asked.rule)?.id, page = pageNumber(query.p);
  const { rows, total } = await listSent(site, { rule, summaries, result, limit: PER_PAGE, offset: (page - 1) * PER_PAGE }), narrowed = !!(rule || summaries || result);
  return <>
    <div className={cx(ui.row, ui.between)} style={{ alignItems: "end" }}><div className={sentStyles.picks}>
      <QuerySelect name="rule" label="From" fallback="all" value={rule ?? (summaries ? "summaries" : "all")} options={[{ value: "all", label: "Everything" }, ...rules.map(({ id, name }) => ({ value: id, label: name })), { value: "summaries", label: "Summaries" }]} />
      <QuerySelect name="result" label="Result" fallback="all" value={result ?? "all"} options={[{ value: "all", label: "Any result" }, ...(Object.entries(RESULTS) as [Result, string][]).map(([value, label]) => ({ value, label }))]} />
    </div>{total > 0 && <Download href={withQuery(`/api/app/${site.id}/export`, {}, { report: "sent", rule: rule ?? (summaries ? "summaries" : null), result })} />}</div>
    {rows.length ? <><SentList siteId={site.id} rows={sentRows(site, role, rows)} editable={can(role, "manage")} /><Pager page={page} perPage={PER_PAGE} total={total} /></>
      : <p className={ui.hint}>{narrowed ? "Nothing like this was sent in the last 90 days." : page > 1 ? "There is nothing on this page." : "Nothing was sent yet."}</p>}
  </>;
}

export default async function Alerts({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), rules = (await listRules(site.id)).sort(byName), tab = text(query.tab) === "sent" ? "sent" : "alerts";
  return <Page title="Alerts" lead={`A message when something happens, when somebody pays, when ${an(site.account_noun)} gets stuck, or when the traffic jumps.`} actions={rules.length > 0 && can(member.role, "manage") ? <LinkButton href={carry(`/${site.id}/alerts/new`, query)}>New alert</LinkButton> : undefined}>
    <div className={ui.tableScroll}><QueryTabs name="tab" label="View" fallback="alerts" value={tab} options={TABS} /></div>
    {tab === "alerts" ? <Rules site={site} role={member.role} rules={rules} query={query} /> : <Sent site={site} role={member.role} rules={rules} query={query} />}
  </Page>;
}
