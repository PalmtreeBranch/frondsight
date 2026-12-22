import { domainToUnicode } from "node:url";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { QueryTabs } from "@/components/app/controls";
import { InstallGuide, InstallStatus, RefusedHosts } from "@/components/app/install-guide";
import { DeleteSite, DeliveryForm, Keys, PasswordForm, SiteForm, StripeForm, Team, type KeyRow } from "@/components/app/settings-forms";
import { NoDatabase, SourceBuilder } from "@/components/app/source-builder";
import { AnotherSource, SourceCard, type SourceRow } from "@/components/app/source-card";
import { cx, Page, Section, ui } from "@/components/app/ui";
import { emailReady } from "@/lib/alerts/notify.ts";
import { listKeys } from "@/lib/auth/keys.ts";
import { serverChecks } from "@/lib/checks.ts";
import { one, sql } from "@/lib/core/db.ts";
import { decrypt } from "@/lib/core/secret.ts";
import { plural } from "@/lib/core/sites.ts";
import { ago, count, dateTime } from "@/lib/format.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { openPage, text, type Search } from "@/lib/page.ts";
import { signals } from "@/lib/ingest/signals.ts";
import { known } from "@/lib/query/known.ts";
import { listSources, sourceNames, sourceStatus } from "@/lib/sync/run.ts";

export const metadata: Metadata = { title: "Settings" };
const TABS = [{ value: "site", label: "Site" }, { value: "install", label: "Tracking" }, { value: "database", label: "Database" }, { value: "stripe", label: "Stripe" }, { value: "claude", label: "Claude" }, { value: "notifications", label: "Notifications" }, { value: "team", label: "Team" }, { value: "server", label: "Server" }];
/** What somebody who can only read has any use for. */
const FOR_VIEWERS = ["team", "install", "claude"];

export default async function Settings({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), editable = member.role === "admin", now = Date.now(), origin = await requestOrigin();
  const tabs = editable ? TABS : FOR_VIEWERS.map(value => TABS.find(item => item.value === value)!), first = tabs[0].value, tab = tabs.find(item => item.value === text(query.tab))?.value ?? first;
  const keys = tab === "install" || tab === "claude" ? (await listKeys(site.id)).map((key): KeyRow & { kind: "read" | "write" } => ({ id: key.id, name: key.name, kind: key.kind, prefix: key.prefix, used: ago(key.last_used_at, now) })) : [];
  return <Page narrow title="Settings"><div className={ui.tableScroll}><QueryTabs name="tab" label="Section" fallback={first} value={tab} options={tabs} /></div>
    {tab === "site" && <><SiteForm key={site.id} events={(await known(site.id)).events} site={{ id: site.id, name: site.name, hostnames: site.hostnames.map(domainToUnicode), timezone: site.timezone, currency: site.currency, account_noun: site.account_noun, signup_event: site.signup_event, account_label_prop: site.account_label_prop, account_link_template: site.account_link_template, privacy_guard: site.privacy_guard, retention_months: site.retention_months }} />
      <Section title="Delete"><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>Delete this site</strong><span className={ui.hint}>Removes all of its data for good.</span></div><DeleteSite siteId={site.id} name={site.name} /></div></div></Section></>}
    {tab === "install" && <Install siteId={site.id} origin={origin} signup={site.signup_event} noun={site.account_noun} keys={keys.filter(key => key.kind === "write")} editable={editable} />}
    {tab === "database" && <Database siteId={site.id} timezone={site.timezone} noun={site.account_noun} now={now} />}
    {tab === "stripe" && <Section title="Stripe" hint="Paid invoices, one-time payments and refunds become revenue from the moment you connect. Customer names, emails and cards are never stored.">
      {await stripeState(site.id, site.stripe_secret_enc, now)}
      <ol className={cx(ui.card, ui.stack)} style={{ paddingLeft: 40 }}>
        <li>In Stripe, open Developers, Webhooks, and add this endpoint. Stripe has to be able to reach it, so an address on your own computer does not work:<CodeBlock language="text" filename="Endpoint" code={`${origin}/api/stripe/${site.id}`} /></li>
        <li>Choose these events:<CodeBlock language="text" filename="Events" code={"invoice.paid\ncheckout.session.completed\ncheckout.session.async_payment_succeeded\ncharge.refunded\ncustomer.created\ncustomer.updated"} /></li>
        <li>Put your own {site.account_noun} id in the metadata as <span className={ui.code}>account_id</span>, on the customer, the subscription or the checkout. That is how a payment finds its {site.account_noun}. A payment without it still counts as revenue, but nobody knows which visit led to it.</li>
        <li>Paste the signing secret of that endpoint below.</li>
      </ol><StripeForm siteId={site.id} saved={!!site.stripe_secret_enc} /></Section>}
    {tab === "claude" && <Section title="Ask from Claude" hint="Claude can read every report here through MCP, so you can ask why a funnel drops instead of clicking through it. A read key can never change or send data."><Keys siteId={site.id} keys={keys.filter(key => key.kind === "read")} kind="read" origin={origin} editable={editable} />
      <p className={ui.hint}>Other MCP clients use the same address, {origin}/api/mcp, with the key as a bearer token.</p></Section>}
    {tab === "notifications" && <Section title="Where messages go" hint="Alerts, and a summary of last week on Monday morning."><DeliveryForm siteId={site.id} emails={site.alert_emails} weekly={site.weekly_summary} slack={!!site.slack_webhook_enc} unreadable={!!site.slack_webhook_enc && !decrypt(site.slack_webhook_enc)} emailReady={emailReady()} /></Section>}
    {tab === "team" && <><Section title="People" hint="Everyone here can see every site of this install."><Team me={member.id} editable={editable} origin={origin} members={await sql("select id, email, role from frondsight.members order by created_at")} /></Section><Section title="Your password"><PasswordForm /></Section></>}
    {tab === "server" && <Section title="This server" hint="What usually goes wrong when FrondSight is put online, looked up just now."><div className={ui.group}>{(await serverChecks(await headers())).map(check => <div key={check.name} className={ui.item}><div className={ui.itemText}><strong>{check.name}</strong><span className={ui.hint}>{check.text}</span></div>{check.state === "good" ? <Badge tone="success">Good</Badge> : check.state === "look" ? <Badge tone="warning">Look at this</Badge> : <Badge>Not set up</Badge>}</div>)}</div></Section>}
  </Page>;
}

/** Whether Stripe has been heard from. A test payment that is left out on purpose should not look like a broken connection. */
async function stripeState(siteId: string, saved: string | null, now: number) {
  if (!saved) return null;
  if (!decrypt(saved)) return <Alert tone="danger" title="The saved secret cannot be read any more">APP_SECRET on the server is not the one it was saved with. Until you paste the signing secret again, payments are turned away.</Alert>;
  const [[live], [test]] = await Promise.all([signals(siteId, "stripe_live"), signals(siteId, "stripe_test")]);
  return <>
    {live ? <Alert tone="success" title="Stripe is connected">Last heard from: {ago(live.last_at, now).toLowerCase()}.</Alert> : !test && <Alert tone="info" title="Nothing from Stripe in the last seven days">It speaks up when a payment comes in. You can send a test event from the endpoint in Stripe.</Alert>}
    {test && <Alert tone={live ? "info" : "success"} title={live ? "Test payments are left out" : "The connection works"}>{live ? "" : "Stripe has only sent test events so far. "}Test payments never count as revenue.</Alert>}
  </>;
}

async function Install({ siteId, origin, signup, noun, keys, editable }: { siteId: string; origin: string; signup: string; noun: string; keys: KeyRow[]; editable: boolean }) {
  const [seen, refused] = await Promise.all([one("select count(*) as n from frondsight.events where site_id = $1 and source = 'browser' and ts > now() - interval '7 days'", [siteId]), signals(siteId, "host")]);
  return <>
    <Section title="On your website" hint={seen!.n ? `${count(seen!.n)} ${seen!.n === 1 ? "event" : "events"} from browsers in the last 7 days.` : "It sets no cookies, stores nothing on the device and is under 3 KB."}>
      {seen!.n > 0 && refused.length > 0 && <RefusedHosts siteId={siteId} hosts={refused.map(item => item.detail)} editable={editable} />}
      <InstallGuide siteId={siteId} origin={origin} noun={noun} signup={signup} />{!seen!.n && <InstallStatus siteId={siteId} origin={origin} editable={editable} />}
      <p className={ui.hint}>To leave your own visits out, open your site once with <span className={ui.code}>?frondsight=ignore</span> after the address, in every browser you use. <span className={ui.code}>?frondsight=count</span> brings them back.</p></Section>
    <Section title={`Tell it who the ${noun} is`} hint="Use the ids from your own database. Never send names, emails or phone numbers."><CodeBlock language="js" filename="After sign-in" code={`frondsight("identify", { accountId: org.id, userId: user.id });\nfrondsight("track", "report_exported", { format: "pdf" });`} /><CodeBlock language="js" filename="On sign-out" code={`frondsight("reset");`} /></Section>
    <Section title="From your server" hint="The most reliable way to record what matters: no ad blocker or closed tab can lose it."><Keys siteId={siteId} keys={keys} kind="write" origin={origin} editable={editable} />
      <CodeBlock language="js" filename="analytics.mjs" code={`// Copy ${origin}/sdk/frondsight.mjs into your project\nimport { createFrondSight } from "./frondsight.mjs";\n\nexport const analytics = createFrondSight({ url: process.env.FRONDSIGHT_URL, key: process.env.FRONDSIGHT_WRITE_KEY });\n\nanalytics.track("${signup}", { accountId: org.id, userId: user.id });\nawait analytics.flush(); // before a serverless function returns`} /></Section>
  </>;
}

async function Database({ siteId, timezone, noun, now }: { siteId: string; timezone: string; noun: string; now: number }) {
  const [sources, streams] = await Promise.all([listSources(siteId), sourceStatus(siteId)]), variables = sourceNames(), words = { noun, nouns: plural(noun), timezone };
  const rows = sources.map((source): SourceRow => {
    const started = source.last_started_at?.getTime() ?? 0, read = source.last_ok_at?.getTime() ?? 0, reading = source.enabled && !source.last_error && (!read || (started > read && now - started < 30 * 60_000));
    return { id: source.id, name: source.name, url_env: source.url_env, mapping: source.mapping, enabled: source.enabled, reading, error: source.last_error, warnings: source.warnings, rows: Object.fromEntries(streams.filter(row => row.source_id === source.id).map(row => [row.stream, row.rows_synced])),
      state: reading ? (read ? "Reading now" : "Reading for the first time") : read ? `Last read ${ago(source.last_ok_at, now).toLowerCase()}, ${dateTime(source.last_ok_at!, timezone)}` : "Not read yet" };
  });
  const unused = variables.filter(name => !sources.some(source => source.url_env === name));
  return <Section title="Read from your own Postgres" hint="What already happened in your product becomes history here, without changing your code. The connection only reads.">
    {rows.map(source => <SourceCard key={source.id} {...words} siteId={siteId} source={source} variables={variables} />)}
    {rows.length === 0 ? (variables.length ? <SourceBuilder {...words} siteId={siteId} variables={variables} /> : <NoDatabase />) : unused.length > 0 && <AnotherSource key={rows.length} {...words} siteId={siteId} variables={unused} />}
  </Section>;
}
