import type { Metadata } from "next";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import { QueryTabs } from "@/components/app/controls";
import { FirstEvent } from "@/components/app/first-event";
import { DeleteSite, DeliveryForm, Keys, PasswordForm, SiteForm, SourceForm, SourceState, StripeForm, Team, type KeyRow, type SourceRow } from "@/components/app/settings-forms";
import { cx, Page, Section, ui } from "@/components/app/ui";
import { emailReady } from "@/lib/alerts/notify.ts";
import { listKeys } from "@/lib/auth/keys.ts";
import { one, sql } from "@/lib/core/db.ts";
import { ago, count, dateTime } from "@/lib/format.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { openPage, text, type Search } from "@/lib/page.ts";
import { snippet } from "@/lib/snippet.ts";
import { known } from "@/lib/query/known.ts";
import { EXAMPLE_MAPPING } from "@/lib/sync/example.ts";
import { listSources, sourceStatus } from "@/lib/sync/run.ts";

export const metadata: Metadata = { title: "Settings" };
const TABS = [{ value: "site", label: "Site" }, { value: "install", label: "Tracking" }, { value: "database", label: "Database" }, { value: "stripe", label: "Stripe" }, { value: "claude", label: "Claude" }, { value: "notifications", label: "Notifications" }, { value: "team", label: "Team" }];

export default async function Settings({ params, searchParams }: { params: Promise<{ site: string }>; searchParams: Search }) {
  const { site, member, query } = await openPage(params, searchParams), tab = TABS.find(item => item.value === text(query.tab))?.value ?? "site", editable = member.role === "admin", now = Date.now(), origin = await requestOrigin();
  const keys = tab === "install" || tab === "claude" ? (await listKeys(site.id)).map((key): KeyRow & { kind: "read" | "write" } => ({ id: key.id, name: key.name, kind: key.kind, prefix: key.prefix, used: ago(key.last_used_at, now) })) : [];
  const locked = <p className={ui.hint}>Only an admin can change this.</p>;
  return <Page narrow title="Settings"><div className={ui.tableScroll}><QueryTabs name="tab" label="Section" fallback="site" value={tab} options={TABS} /></div>
    {tab === "site" && (editable ? <><SiteForm key={site.id} events={(await known(site.id)).events} site={{ id: site.id, name: site.name, hostnames: site.hostnames, timezone: site.timezone, currency: site.currency, account_noun: site.account_noun, signup_event: site.signup_event, account_label_prop: site.account_label_prop, account_link_template: site.account_link_template, privacy_guard: site.privacy_guard }} />
      <Section title="Delete"><div className={ui.group}><div className={ui.item}><div className={ui.itemText}><strong>Delete this site</strong><span className={ui.hint}>Removes all of its data for good.</span></div><DeleteSite siteId={site.id} name={site.name} /></div></div></Section></> : locked)}
    {tab === "install" && <Install siteId={site.id} origin={origin} signup={site.signup_event} noun={site.account_noun} keys={keys.filter(key => key.kind === "write")} editable={editable} />}
    {tab === "database" && (editable ? <Database siteId={site.id} timezone={site.timezone} now={now} /> : locked)}
    {tab === "stripe" && (editable ? <Section title="Stripe" hint="Paid invoices, one-time payments and refunds become revenue. Customer names, emails and cards are never stored.">
      <ol className={cx(ui.card, ui.stack)} style={{ paddingLeft: 40 }}>
        <li>In Stripe, open Developers, Webhooks, and add this endpoint:<CodeBlock language="text" filename="Endpoint" code={`${origin}/api/stripe/${site.id}`} /></li>
        <li>Choose these events:<CodeBlock language="text" filename="Events" code={"invoice.paid\ncheckout.session.completed\ncheckout.session.async_payment_succeeded\ncharge.refunded\ncustomer.created\ncustomer.updated"} /></li>
        <li>Put your own {site.account_noun} id in the metadata as <span className={ui.code}>account_id</span>, on the customer, the subscription or the checkout. That is how a payment finds its {site.account_noun}.</li>
      </ol><StripeForm siteId={site.id} saved={!!site.stripe_secret_enc} /></Section> : locked)}
    {tab === "claude" && <Section title="Ask from Claude" hint="Claude can read every report here through MCP, so you can ask why a funnel drops instead of clicking through it. A read key can never change or send data."><Keys siteId={site.id} keys={keys.filter(key => key.kind === "read")} kind="read" origin={origin} editable={editable} />
      <p className={ui.hint}>Other MCP clients use the same address, {origin}/api/mcp, with the key as a bearer token.</p></Section>}
    {tab === "notifications" && (editable ? <Section title="Where alerts go"><DeliveryForm siteId={site.id} emails={site.alert_emails} weekly={site.weekly_summary} slack={!!site.slack_webhook_enc} emailReady={emailReady()} /></Section> : locked)}
    {tab === "team" && <><Section title="People" hint="Everyone here can see every site of this install."><Team me={member.id} editable={editable} members={await sql("select id, email, role from frondsight.members order by created_at")} /></Section><Section title="Your password"><PasswordForm /></Section></>}
  </Page>;
}

async function Install({ siteId, origin, signup, noun, keys, editable }: { siteId: string; origin: string; signup: string; noun: string; keys: KeyRow[]; editable: boolean }) {
  const seen = await one("select count(*) as n, max(ts) as last from frondsight.events where site_id = $1 and source = 'browser' and ts > now() - interval '7 days'", [siteId]);
  return <>
    <Section title="On your website" hint={seen!.n ? `${count(seen!.n)} events from browsers in the last 7 days.` : undefined}>{seen!.n ? <CodeBlock language="html" filename="index.html" code={snippet(origin, siteId)} /> : <FirstEvent siteId={siteId} origin={origin} />}
      <p className={ui.hint}>If your site has a content security policy, allow {origin} in script-src and connect-src.</p></Section>
    <Section title={`Tell it who the ${noun} is`} hint="Use the ids from your own database. Never send names, emails or phone numbers."><CodeBlock language="js" filename="After sign-in" code={`frondsight("identify", { accountId: org.id, userId: user.id });\nfrondsight("track", "report_exported", { format: "pdf" });\nfrondsight("reset"); // on sign-out`} /></Section>
    <Section title="From your server" hint="The most reliable way to record what matters: no ad blocker or closed tab can lose it."><Keys siteId={siteId} keys={keys} kind="write" origin={origin} editable={editable} />
      <CodeBlock language="js" filename="analytics.mjs" code={`// Copy ${origin}/sdk/frondsight.mjs into your project\nimport { createFrondSight } from "./frondsight.mjs";\n\nexport const analytics = createFrondSight({ url: process.env.FRONDSIGHT_URL, key: process.env.FRONDSIGHT_WRITE_KEY });\n\nanalytics.track("${signup}", { accountId: org.id, userId: user.id });\nawait analytics.flush(); // before a serverless function returns`} /></Section>
  </>;
}

async function Database({ siteId, timezone, now }: { siteId: string; timezone: string; now: number }) {
  const [sources, streams] = await Promise.all([listSources(siteId), sourceStatus(siteId)]);
  const variables = Object.keys(process.env).filter(name => /^SOURCE_[A-Z0-9_]*URL$/.test(name)).sort();
  const rows = sources.map((source): SourceRow => ({ id: source.id, name: source.name, url_env: source.url_env, mapping: JSON.stringify(source.mapping, null, 2), enabled: source.enabled, reading: source.enabled && !source.last_ok_at && !source.last_error, error: source.last_error, warnings: source.warnings, state: source.last_ok_at ? `Last read ${ago(source.last_ok_at, now).toLowerCase()}, ${dateTime(source.last_ok_at, timezone)}` : source.last_error || !source.enabled ? "Not read yet" : "Reading for the first time", streams: streams.filter(row => row.source_id === source.id).map(row => ({ stream: row.stream, rows: row.rows_synced })) }));
  return <Section title="Read from your own Postgres" hint="What already happened in your product becomes history here, without changing your code. The connection only reads.">
    {!variables.length && <p className={ui.card}>First put the connection string on the server, in a variable that starts with <span className={ui.code}>SOURCE_</span> and ends with <span className={ui.code}>URL</span>, such as <span className={ui.code}>SOURCE_DATABASE_URL</span>, and restart. Then map your tables below.</p>}
    {rows.map(source => <div key={source.id} className={ui.stack}><SourceState siteId={siteId} source={source} editable /><details><summary className={ui.link}>Edit the mapping</summary><div style={{ paddingTop: 12 }}><SourceForm siteId={siteId} source={source} example={EXAMPLE_MAPPING} variables={variables} /></div></details></div>)}
    {!rows.length && <SourceForm siteId={siteId} example={EXAMPLE_MAPPING} variables={variables} />}
  </Section>;
}
