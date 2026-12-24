import type { Site } from "../core/sites.ts";
import { ago, date } from "../format.ts";
import { tend } from "./certificate.ts";
import { target } from "./name.ts";
import { namesOf } from "./names.ts";
import { viewOf, type NameView } from "./say.ts";

/** What the page shows about the names of a site, in words. It is the same when the page opens and each time that it asks again. */
export interface NameShown extends Pick<NameView, "name" | "stage" | "says" | "warning" | "records" | "wrong" | "at" | "asleep" | "stuck"> { /** A visit came through it, so nothing is left to do. */ used: boolean; /** Small print: since when, and until when. */ facts: string }
export interface NamesShown { /** When this was true, so that the newer of two answers wins. */ at: number; names: NameShown[] }

export async function namesShown(site: Pick<Site, "id" | "timezone">, now = new Date()): Promise<NamesShown> {
  const rows = await namesOf(site.id);
  return { at: now.getTime(), names: rows.map(row => {
    const { name, stage, says, warning, records, wrong, at, asleep, stuck, until, seen } = viewOf(row, target(), site.timezone, now);
    // While something is in the way, nobody can say that a new one comes.
    const facts = [stage === "ready" && until && !warning && `The certificate holds until ${date(until, site.timezone)}, and a new one comes by itself.`, stage !== "removed" && row.checked_at && `Looked at ${ago(row.checked_at, now.getTime()).toLowerCase()}.`];
    return { name, stage, says, warning, records, wrong, at, asleep, stuck, used: !!seen, facts: facts.filter(Boolean).join(" ") };
  }) };
}

const holder = globalThis as unknown as { __frondsightWatched?: Map<string, number> }, PAUSE = 8_000;
/**
 * While somebody watches the page, what is not settled is looked at right then, and not when its minute has come. It takes a few
 * seconds at most. The page can be open many times, and name servers that are silent leave no trace in the table. So this
 * process remembers when it began to look, or everybody who watches would send questions to them.
 */
export async function lookWhileWatched(siteId: string, limit = 4_000, now = Date.now()): Promise<void> {
  const rows = await namesOf(siteId), begun = (holder.__frondsightWatched ??= new Map()), keyOf = (name: string) => `${siteId} ${name}`;
  for (const [key, at] of begun) if (now - at > PAUSE) begun.delete(key);
  const open = rows.filter(row => !row.gone_at && !row.closed && !row.suspended && (row.state !== "good" || row.error || !row.certificate_until || +row.certificate_until < now) && (!row.checked_at || now - +row.checked_at > PAUSE) && !begun.has(keyOf(row.name)));
  for (const { name } of open) begun.set(keyOf(name), now);
  await Promise.all(open.map(row => tend(siteId, row.name, limit).catch(error => console.error(`[frondsight] could not look at ${row.name}:`, error instanceof Error ? error.message : error))));
}
