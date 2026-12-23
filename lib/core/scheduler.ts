import { evaluateAlerts } from "../alerts/rules.ts";
import { sendWeeklyIfDue } from "../alerts/weekly.ts";
import { dropOldApps } from "../auth/oauth.ts";
import { attributeAccounts, dropOldSalts } from "../ingest/identity.ts";
import { LEAD } from "../ingest/leads.ts";
import { LIFECYCLE } from "../ingest/lifecycle.ts";
import { visitOrigin } from "../ingest/origin.ts";
import { dropOldSignals } from "../ingest/signals.ts";
import { settlePlanned } from "../ingest/subscriptions.ts";
import { readStripe, stripeDue } from "../stripe/run.ts";
import { syncSource } from "../sync/run.ts";
import { sql, tx } from "./db.ts";
import { numberEnv } from "./env.ts";
import { withLease } from "./lease.ts";
import { listSites, type Site } from "./sites.ts";

/** A first read of many years goes on in the next round, so the alerts of every site keep coming. */
const STRIPE_TURN = 120_000;

export interface TickReport { /** Another process is doing this round. */ busy?: boolean; sites: { id: string; synced: number; errors: string[]; fired: number; delivered: number; skipped?: string; weekly: boolean }[] }

let running: Promise<TickReport> | undefined;

/** One round of background work: sync, link, alert, summarise. Safe to call from a timer, from cron, and from two containers at once. */
export function tick(): Promise<TickReport> {
  return (running ??= withLease("tick", round).then(report => report ?? { busy: true, sites: [] }).finally(() => { running = undefined; }));
}

/** Deletes visits and events that are older than the site keeps them. Payments, subscriptions, leads and accounts stay. */
export async function dropOldData(site: Pick<Site, "id" | "retention_months">, now = new Date()): Promise<number> {
  if (!site.retention_months) return 0;
  const before = new Date(now); before.setUTCMonth(before.getUTCMonth() - site.retention_months);
  let dropped = 0;
  // A lead can become a customer long after its visit is gone, so it takes along where that visit came from, and nothing else.
  await sql(
    `with kept as (update frondsight.leads l set visitor_id = null, session_id = null, ${visitOrigin.map(({ name, value }) => `${name} = case when l.channel is null then ${value} else l.${name} end`).join(", ")}
       from frondsight.sessions s where l.site_id = $1 and s.id = l.session_id and s.started_at < $2 returning l.id)
     update frondsight.events e set visitor_id = null, session_id = null from kept where e.site_id = $1 and e.dedupe_key = 'l:' || kept.id`, [site.id, before]);
  for (const [table, time, extra] of [["events", "ts", `and revenue is null and name not in ('${[LEAD, ...LIFECYCLE].join("', '")}')`], ["sessions", "started_at", ""]] as const) {
    for (;;) {
      // In small steps, so new events never wait for a long delete.
      const rows = await sql(`with old as (select id from frondsight.${table} where site_id = $1 and ${time} < $2 ${extra} limit 5000), gone as (delete from frondsight.${table} t using old where t.id = old.id returning 1) select count(*) as n from gone`, [site.id, before]);
      dropped += rows[0].n;
      if (rows[0].n < 5000) break;
    }
  }
  return dropped;
}

async function round(): Promise<TickReport> {
  const report = await work();
  (globalThis as unknown as { __frondsightRound?: Date }).__frondsightRound = new Date();
  return report;
}

async function work(): Promise<TickReport> {
  const report: TickReport = { sites: [] };
  await dropOldSalts();
  await dropOldSignals();
  await dropOldApps();
  for (const site of await listSites()) {
    const entry: TickReport["sites"][number] = { id: site.id, synced: 0, errors: [], fired: 0, delivered: 0, weekly: false };
    report.sites.push(entry);
    for (const { id, name } of await sql<{ id: string; name: string }>("select id, name from frondsight.sources where site_id = $1 and enabled", [site.id])) {
      const result = await syncSource(id);
      entry.synced += result.events + result.subscriptions + result.leads;
      if (result.error) entry.errors.push(`${name}: ${result.error}`);
    }
    try {
      if (await stripeDue(site.id)) { const { error } = await readStripe(site.id, { forMs: STRIPE_TURN }); if (error) entry.errors.push(`Stripe: ${error}`); }
      await tx(db => settlePlanned(db, site.id));
      await tx(db => attributeAccounts(db, site.id));
      Object.assign(entry, await evaluateAlerts(site));
      entry.weekly = await sendWeeklyIfDue(site);
      await dropOldData(site);
    } catch (error) { entry.errors.push(error instanceof Error ? error.message : String(error)); }
  }
  return report;
}

const holder = globalThis as unknown as { __frondsightTimer?: NodeJS.Timeout; __frondsightRound?: Date };
/** When this process last finished a round. Kept outside the module, because pages and the timer are loaded separately. */
export const lastRound = () => holder.__frondsightRound;

export function startScheduler() {
  if (holder.__frondsightTimer || process.env.SCHEDULER === "off") return;
  const minutes = numberEnv("SYNC_EVERY_MINUTES", 5, 1, 1440);
  const run = () => tick().then(report => { for (const site of report.sites) for (const error of site.errors) console.error(`[frondsight] ${site.id}: ${error}`); }).catch(error => console.error("[frondsight] background work failed:", error.message));
  holder.__frondsightTimer = setInterval(run, minutes * 60_000);
  holder.__frondsightTimer.unref();
  setTimeout(run, 5_000).unref();
}
