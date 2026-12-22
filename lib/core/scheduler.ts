import { evaluateAlerts } from "../alerts/rules.ts";
import { sendWeeklyIfDue } from "../alerts/weekly.ts";
import { attributeAccounts, dropOldSalts } from "../ingest/identity.ts";
import { syncSource } from "../sync/run.ts";
import { sql, tx } from "./db.ts";
import { listSites } from "./sites.ts";

export interface TickReport { sites: { id: string; synced: number; errors: string[]; fired: number; delivered: number; skipped?: string; weekly: boolean }[] }

let running: Promise<TickReport> | undefined;

/** One round of background work: sync, link, alert, summarise. Safe to call from a timer, from cron, or from both. */
export function tick(): Promise<TickReport> {
  return (running ??= round().finally(() => { running = undefined; }));
}

async function round(): Promise<TickReport> {
  const report: TickReport = { sites: [] };
  await dropOldSalts();
  for (const site of await listSites()) {
    const entry: TickReport["sites"][number] = { id: site.id, synced: 0, errors: [], fired: 0, delivered: 0, weekly: false };
    report.sites.push(entry);
    for (const { id, name } of await sql<{ id: string; name: string }>("select id, name from frondsight.sources where site_id = $1 and enabled", [site.id])) {
      const result = await syncSource(id);
      entry.synced += result.rows;
      if (result.error) entry.errors.push(`${name}: ${result.error}`);
    }
    try {
      await tx(db => attributeAccounts(db, site.id));
      Object.assign(entry, await evaluateAlerts(site));
      entry.weekly = await sendWeeklyIfDue(site);
    } catch (error) { entry.errors.push(error instanceof Error ? error.message : String(error)); }
  }
  return report;
}

const holder = globalThis as unknown as { __frondsightTimer?: NodeJS.Timeout };

export function startScheduler() {
  if (holder.__frondsightTimer || process.env.SCHEDULER === "off") return;
  const minutes = Math.max(1, Number(process.env.SYNC_EVERY_MINUTES || 5));
  const run = () => tick().then(report => { for (const site of report.sites) for (const error of site.errors) console.error(`[frondsight] ${site.id}: ${error}`); }).catch(error => console.error("[frondsight] background work failed:", error.message));
  holder.__frondsightTimer = setInterval(run, minutes * 60_000);
  holder.__frondsightTimer.unref();
  setTimeout(run, 5_000).unref();
}
