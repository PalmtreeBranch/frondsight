import { AskAdmin } from "@/components/app/ask-admin";
import { SingleVisits } from "@/components/settings/single-visits";
import { ScoreSettings } from "@/components/settings/score";
import { can, type Right } from "@/lib/auth/roles.ts";
import { scoreOn } from "@/lib/insights/score.ts";
import { ratingOf } from "@/lib/insights/shown.ts";
import { isIP } from "node:net";
import { Exclusions } from "@/components/settings/exclusions";
import { clientIp, isPrivate } from "@/lib/ingest/client.ts";
import { leftOutLately, writeLeftOut, type Why } from "@/lib/ingest/left-out.ts";
import { domainToUnicode } from "node:url";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { ConnectedApps, type AppRow } from "@/components/app/connected-apps";
import { QueryTabs } from "@/components/app/controls";
import { InstallGuide, InstallStatus, RefusedHosts } from "@/components/app/install-guide";
import { DomainSettings } from "@/components/settings/domain";
import { settledNames, tagOrigin } from "@/lib/domain/names.ts";
import { leftOf } from "@/lib/domain/say.ts";
import { LinkButton } from "@/components/app/link-button";
import { cx, Page, Section, ui } from "@/components/app/ui";
import { BotsSettings } from "@/components/settings/bots";
import { DatabaseSettings } from "@/components/settings/database";
import { Keys, type KeyRow } from "@/components/settings/keys";
import { NotificationSettings } from "@/components/settings/notifications";
import { countingOf } from "@/lib/money/counted.ts";
import { DeleteSite, SiteForm } from "@/components/settings/site";
import { PaymentSettings } from "@/components/settings/payments";
import { OneVisitor } from "@/components/settings/one-visitor";
import { Sharing } from "@/components/settings/sharing";
import { Widgets } from "@/components/settings/widgets";
import { LOOKS, periodIn } from "@/lib/share/looks.ts";
import { SHOWS } from "@/lib/share/shows.ts";
import { listed } from "@/lib/sync/words.ts";
import { choicesOf, listWidgets } from "@/lib/share/widget.ts";
import { SpamSettings } from "@/components/settings/spam";
import { TeamSettings } from "@/components/settings/team";
import { listKeys, type ApiKey } from "@/lib/auth/keys.ts";
import { listApps, mcpAddress, receiver } from "@/lib/auth/oauth.ts";
import type { Insider } from "@/lib/auth/rights.ts";
import { CLOSE_DAYS, HISTORY_MONTHS } from "@/lib/billing/plans.ts";
import { isPublic, serverChecks } from "@/lib/checks.ts";
import { askOne } from "@/lib/query/ask.ts";
import { hosted } from "@/lib/core/env.ts";
import { plural, type Site } from "@/lib/core/sites.ts";
import { ago, count, date, several } from "@/lib/format.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { openPage, text, type Search } from "@/lib/page.ts";
import { apart, hostsSeen } from "@/lib/ingest/joined.ts";
import { notStored, type NotStored } from "@/lib/ingest/skipped.ts";
import { known } from "@/lib/query/known.ts";
import { ENDS, listShares, type Share } from "@/lib/share/links.ts";
import { refusal } from "@/lib/usage/meter.ts";

export const metadata: Metadata = { title: "Settings" };
const TABS = [{ value: "site", label: "Site" }, { value: "install", label: "Tracking" }, { value: "domain", label: "Custom domain" }, { value: "database", label: "Database" }, { value: "payments", label: "Payments" }, { value: "exclusions", label: "Exclusions" }, { value: "bots", label: "Bots" }, { value: "sharing", label: "Sharing" }, { value: "claude", label: "Claude" }, { value: "notifications", label: "Notifications" }, { value: "team", label: "Team" }, { value: "server", label: "Server" }];
const sentence = ({ shows, views, seen, ends, ended, password }: Share, timezone: string, now: number) => `Shows ${listed(shows.map(key => SHOWS[key].short), "and")}${password ? ", with a password" : ""}. ${views ? `Opened ${several(views, "time")}, last ${ago(seen, now)}` : "Nobody has opened it yet"}. ${ends ? `${ended ? "Ended" : "Works until"} ${date(ends, timezone)}` : "Works until you end it"}.`;
/** What somebody who can only read has any use for. */
const FOR_VIEWERS = ["team", "install", "payments", "domain", "claude"];
/** What a service does not show here: people have a page of their own there, and its server is nobody's business. */
const OWN_INSTALL = ["team", "server"];
/** What a tab needs, when that is not to change settings of the site. */
const NEEDS: Record<string, Right> = { install: "read", domain: "read", claude: "read", team: "read", database: "share", payments: "money", sharing: "share", notifications: "share", server: "plan" };
const neededFor = (tab: string): Right => NEEDS[tab] ?? "manage";

/** How many visits each list left out in the last week, in words. */
const lately = async (siteId: string) => { const hits = await leftOutLately(siteId), words = (why: Why) => (hits[why] ? `Left out ${several(hits[why], "time")} in the last seven days.` : ""); return { paths: words("page"), addresses: words("address"), countries: words("country"), hosts: words("host") }; };

/** What was made for the site's own website, with what each one shows. */
async function WidgetSettings({ site, origin, now }: { site: Site; origin: string; now: number }) {
  const [choices, widgets] = await Promise.all([choicesOf(site), listWidgets(site.id)]), label = (key: string) => choices.find(choice => choice.key === key)?.label;
  return <Widgets siteId={site.id} site={site.name} origin={origin} choices={choices} widgets={widgets.map(({ id, name, wish, seen }) => ({ id, name, wish, text: `${[LOOKS[wish.look].label, [wish.figures.map(label).filter(Boolean).join(", "), periodIn(wish).toLowerCase()].filter(Boolean).join(", ")].filter(Boolean).join(": ")}. ${seen ? `Last seen ${ago(seen, now).toLowerCase()}, give or take an hour.` : "Nobody has seen it yet."}` }))} />;
}

export default async function Settings({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams, { locked: "fine" }), editable = can(member.role, "manage"), now = Date.now(), origin = await requestOrigin(), ownAddress = clientIp(await headers());
  const there = TABS.filter(item => !hosted() || !OWN_INSTALL.includes(item.value)), tabs = (editable ? there : FOR_VIEWERS.flatMap(value => there.filter(item => item.value === value))).filter(item => can(member.role, neededFor(item.value))), first = tabs[0].value;
  // A link to a tab that is not for them says so, instead of showing another one. The one for payments was called "stripe", and letters and bookmarks still lead to that.
  const wanted = text(query.tab), asked = there.find(item => item.value === (wanted === "stripe" ? "payments" : wanted))?.value, barred = asked && !tabs.some(item => item.value === asked) ? asked : null, tab = barred ? "" : asked ?? first;
  const maker = (key: ApiKey) => (!hosted() || !key.created_by || !(member.all || key.created_by === member.id) ? undefined : key.created_by === member.id ? "you" : key.maker ?? "somebody who has left");
  const keys = tab === "install" || tab === "claude" ? (await listKeys(site.id)).map((key): KeyRow => ({ id: key.id, name: key.name, kind: key.kind, prefix: key.prefix, used: ago(key.last_used_at, now), by: maker(key) })) : [];
  return <Page narrow title="Settings" lead={hosted() && member.all && <>These are for this site. Its plan and its people are on <Link className={ui.link} href={`/workspace/${site.workspace_id}`}>the page of your workspace</Link>.</>}><div className={ui.tableScroll}><QueryTabs name="tab" label="Section" fallback={first} value={tab} options={tabs} /></div>
    {barred && <p className={ui.card}><AskAdmin workspace={site.workspace_id} right={neededFor(barred)} /></p>}
    {tab === "site" && <><SiteForm key={site.id} ask={can(member.role, "plan") ? undefined : <AskAdmin workspace={site.workspace_id} right="plan" />} counting={await countingOf(site.id)} nouns={plural(site.account_noun)} events={(await known(site.id)).events} most={hosted() ? HISTORY_MONTHS : undefined} site={{ id: site.id, name: site.name, hostnames: site.hostnames.map(domainToUnicode), timezone: site.timezone, currency: site.currency, convert: site.convert, own_accounts: site.own_accounts, accounts_fixed: site.accounts_fixed, account_noun: site.account_noun, signup_event: site.signup_event, account_label_prop: site.account_label_prop, account_link_template: site.account_link_template, privacy_guard: site.privacy_guard, retention_months: site.retention_months, short_days: site.short_days, aim: site.aim }} />
      <ScoreSettings siteId={site.id} on={scoreOn(site)} noun={site.account_noun} nouns={plural(site.account_noun)} text={(await ratingOf(site))?.text} />
      <SingleVisits siteId={site.id} on={site.single_visits} />
      <Section title="History from another tool"><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>Bring your history</strong><span className={ui.hint}>What DataFast, Plausible, Google Analytics, Umami or any other tool counted before FrondSight.</span></div><LinkButton href={`/${site.id}/import`} variant="secondary">Open</LinkButton></div></div></Section>
      <Section title="Delete"><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>Delete this site</strong><span className={ui.hint}>{hosted() ? `It closes at once, and its data is deleted ${CLOSE_DAYS} days later.` : "Removes all of its data for good."}</span>{!can(member.role, "delete") && <span className={ui.hint}><AskAdmin workspace={site.workspace_id} gone /></span>}</div>{can(member.role, "delete") && <DeleteSite siteId={site.id} name={site.name} left={leftOf((await settledNames([site.id])).map(row => row.name))} />}</div></div></Section></>}
    {tab === "install" && <Install siteId={site.id} stopped={(await refusal(site, "browser"))?.text} origin={origin} signup={site.signup_event} noun={site.account_noun} keys={keys.filter(key => key.kind === "write")} editable={editable} makes={can(member.role, "keys")} workspace={site.workspace_id} joined={site.joined} own={site.hostnames} />}
    {tab === "database" && <DatabaseSettings site={site} member={member} />}
    {tab === "payments" && <PaymentSettings site={site} member={member} origin={origin} open={text(query.open)} account={text(query.account)} />}
    {tab === "exclusions" && <Exclusions key={JSON.stringify(site.left_out)} siteId={site.id} lists={writeLeftOut(site.left_out)} mine={isIP(ownAddress) && !isPrivate(ownAddress) ? ownAddress : null} lately={await lately(site.id)} />}
    {tab === "exclusions" && <SpamSettings site={site} role={member.role} rush={text(query.rush) === "1"} />}
    {tab === "domain" && <DomainSettings site={site} member={member} origin={origin} />}
    {tab === "bots" && <BotsSettings site={site} origin={origin} />}
    {tab === "sharing" && <>{hosted() && can(member.role, "people") && <Section title="Share with an account"><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>Invite somebody to this site</strong><span className={ui.hint}>For a colleague or a client. They sign in with an account of their own, and see this site and no other, unless you choose more.</span></div><LinkButton href={`/workspace/${site.workspace_id}?tab=people&invite=${encodeURIComponent(site.id)}`} variant="secondary">Invite</LinkButton></div></div></Section>}
      <Sharing siteId={site.id} origin={origin} ends={Object.entries(ENDS).map(([value, label]) => ({ value, label }))} links={(await listShares(site.id)).map(share => ({ id: share.id, name: share.name, shows: share.shows, password: share.password, ended: share.ended, text: sentence(share, site.timezone, now) }))} />
      <WidgetSettings site={site} origin={origin} now={now} /></>}
    {tab === "claude" && <Claude siteId={site.id} origin={origin} member={member} keys={keys.filter(key => key.kind === "read")} now={now} workspace={site.workspace_id} />}
    {tab === "notifications" && <NotificationSettings site={site} member={member} />}
    {tab === "team" && <TeamSettings site={site} member={member} />}
    {tab === "server" && <Section title="This server" hint="What usually goes wrong when FrondSight is put online, looked up just now."><div className={ui.group}>{(await serverChecks(await headers())).map(check => <div key={check.name} className={ui.item}><div className={ui.itemText}><strong>{check.name}</strong><span className={ui.hint}>{check.text}</span></div>{check.state === "good" ? <Badge tone="success">Good</Badge> : check.state === "look" ? <Badge tone="warning">Look at this</Badge> : <Badge>Not set up</Badge>}</div>)}</div></Section>}
  </Page>;
}

/** Below the keys, for somebody who cannot make one. */
const NoKeys = ({ workspace }: { workspace: string }) => <p className={ui.hint}>Only an admin can make or end a key. <AskAdmin workspace={workspace} /></p>;

async function Claude({ siteId, origin, member, keys, now, workspace }: { siteId: string; origin: string; member: Insider; keys: KeyRow[]; now: number; workspace: string }) {
  const editable = can(member.role, "keys"), address = mcpAddress(origin), apps = (await listApps(siteId)).filter(app => editable || app.member_id === member.id);
  const rows = apps.map((app): AppRow => {
    const { host, local } = receiver(app.redirect_uri), title = local ? app.name || "An app on a computer" : host;
    return { id: app.id, title, detail: `Reads ${app.site_id ? "this site" : hosted() ? "every site of this workspace" : "every site"}. Connected by ${app.member_id === member.id ? "you" : app.email}. Last used: ${ago(app.last_used_at, now).toLowerCase()}.${!local && app.name && app.name !== host ? ` Calls itself “${app.name}”.` : ""}` };
  });
  return <>
    <Section title="Ask from Claude" hint="Claude can read every report here, so you can ask why a funnel drops instead of clicking through it. It can never change or send anything.">
      {!isPublic(origin) && <Alert tone="info" title="claude.ai cannot reach this address">It needs one that is on the internet and starts with https. Claude Code on this computer can use it as it is.</Alert>}
      <ol className={cx(ui.card, ui.numbered)}>
        <li>Copy this address:<CodeBlock language="text" filename="Address" code={address} /></li>
        <li>In Claude, open <a className={ui.link} href="https://claude.ai/customize/connectors" target="_blank" rel="noreferrer">Connectors</a>, choose Add, then Add custom connector, and paste it. On a Team or Enterprise plan an owner does this for everybody, in the settings of the organization.</li>
        <li>Press Connect. You come back here and choose which sites Claude may read.</li>
      </ol>
      <p className={ui.hint}>In Claude Code, run this, then type <span className={ui.code}>/mcp</span> to sign in. The same address works in <a className={ui.link} href="/docs/claude#chatgpt">ChatGPT, Codex, Cursor and others</a>.</p>
      <CodeBlock language="bash" filename="Claude Code" code={`claude mcp add --transport http frondsight ${address}`} />
    </Section>
    <Section title="Connected apps" hint={editable ? "Everyone here can connect apps of their own. You see all of them." : "The apps that you connected."}>{rows.length ? <ConnectedApps apps={rows} /> : <p className={ui.muted}>No app is connected.</p>}</Section>
    <Section title="Read keys" hint="For scripts, and for apps that cannot sign in. A key opens the reports of this site, and nothing else."><Keys siteId={siteId} keys={keys} kind="read" origin={origin} editable={editable} />{!editable && <NoKeys workspace={workspace} />}</Section>
  </>;
}

/** What the guard took out of messages in the last week, with what to send instead. */
function Dropped({ items }: { items: NotStored["dropped"] }) {
  const ids = items.filter(({ name }) => name === "userId" || name === "accountId"), others = items.filter(({ name }) => !["userId", "accountId", "visit"].includes(name)), most = others.slice(0, 8), more = others.length - most.length;
  return <>
    {ids.length > 0 && <Alert tone="warning" title="Some people are not recognised">In the last seven days your pages sent {ids.map(({ name, hits }) => `${name === "userId" ? "a" : "an"} ${name} ${several(hits, "time")}`).join(" and ")} that looks like an email address, an IP address, a phone number or a secret, or is too long. Send the id from your own database instead.</Alert>}
    {others.length > 0 && <Alert tone="info" title="Some properties are not stored">Left out in the last seven days, because they can name a person or are too long: {most.map(({ name, hits }) => `${name} ${several(hits, "time")}`).join(", ")}{more > 0 && `, and ${several(more, "other")}`}. Send something that tells groups apart instead, such as a plan or a number.</Alert>}
  </>;
}

async function Install({ siteId, stopped, origin, signup, noun, keys, editable, makes, workspace, joined, own }: { /** Keys are theirs to make and end. */ makes: boolean; workspace: string; /** The domains whose visitors are one after a yes. */ joined: string[]; /** Those that the site lets in. */ own: string[]; siteId: string; /** Why nothing is taken in right now. */ stopped?: string; origin: string; signup: string; noun: string; keys: KeyRow[]; editable: boolean }) {
  const [seen, { refused, dropped }, hosts] = await Promise.all([askOne(siteId, "select count(*) as n from frondsight.events where site_id = $1 and source = 'browser' and ts > now() - interval '7 days'", [siteId]), notStored(siteId), editable ? hostsSeen(siteId) : []]);
  const unknown = dropped.find(({ name }) => name === "visit"), split = apart(hosts, joined, own), tag = await tagOrigin(siteId, origin);
  return <>
    <Section title="On your website" hint={seen!.n ? `${count(seen!.n)} ${seen!.n === 1 ? "event" : "events"} from browsers in the last 7 days.` : "It sets no cookies, stores nothing on the device and is about 3 kB."}>
      {seen!.n > 0 && refused.length > 0 && <RefusedHosts siteId={siteId} hosts={refused} editable={editable} />}
      <Dropped items={dropped} />
      <InstallGuide siteId={siteId} origin={origin} tag={tag} noun={noun} signup={signup} hosts={joined} />{seen!.n ? stopped && <Alert tone="warning" title={stopped} /> : <InstallStatus siteId={siteId} origin={tag} own={tag !== origin} domains={own.map(domainToUnicode)} editable={editable} stopped={stopped} />}
      <p className={ui.hint}>To leave your own visits out, open your site once with <span className={ui.code}>?frondsight=ignore</span> after the address, in every browser you use. <span className={ui.code}>?frondsight=count</span> brings them back.</p></Section>
    <Section title="From your own domain"><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>{tag === origin ? "Lose fewer visits to blockers" : `The script comes from ${new URL(tag).hostname}`}</strong><span className={ui.hint}>{tag === origin ? "Some of them stop whatever comes from another domain. The script can come from yours." : "A blocker that only stops other domains lets it through."}</span></div><LinkButton href={`/${siteId}/settings?tab=domain`} variant="secondary">Open</LinkButton></div></div></Section>
    <Section title={`Tell it who the ${noun} is`} hint="Use the ids from your own database. Never send names, emails or phone numbers."><CodeBlock language="js" filename="After sign-in" code={`frondsight("identify", { accountId: org.id, userId: user.id });\nfrondsight("track", "report_exported", { format: "pdf" });`} /><CodeBlock language="js" filename="On sign-out" code={`frondsight("reset");`} /></Section>
    <OneVisitor siteId={siteId} hosts={joined.map(domainToUnicode)} apart={split && { ...split, hosts: split.hosts.map(domainToUnicode), name: split.name.map(domainToUnicode) }} editable={editable} />
    <Section title="Leads" hint="A form that is sent, a demo that is booked, a phone number that is tapped."><p>Mark those places with one attribute, and see which visits bring them and which of them become customers. <Link className={ui.link} href={`/${siteId}/leads?view=setup`}>Get the tag</Link></p></Section>
    <Section title="From your server" hint="The most reliable way to record what matters: no ad blocker or closed tab can lose it."><Keys siteId={siteId} keys={keys} kind="write" origin={origin} editable={makes} />{!makes && <NoKeys workspace={workspace} />}
      {unknown && <Alert tone="info" title="Some visits were not found">{several(unknown.hits, "time")} in the last seven days your server named a visit that is not here. Pass on what the script has in <span className={ui.code}>frondsight.visit</span>, as it is. A visit is also missing when a blocker stopped the script, or when it is left out.</Alert>}
      <CodeBlock language="js" filename="analytics.mjs" code={`// Copy ${origin}/sdk/frondsight.mjs into your project\nimport { createFrondSight } from "./frondsight.mjs";\n\nexport const analytics = createFrondSight({ url: process.env.FRONDSIGHT_URL, key: process.env.FRONDSIGHT_WRITE_KEY });\n\nanalytics.track("${signup}", { accountId: org.id, userId: user.id });\nawait analytics.flush(); // before a serverless function returns`} /></Section>
  </>;
}
