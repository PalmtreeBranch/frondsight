/** Reading what the providers have, page by page in the background, and taking in what they send. */
import { tellOnce } from "../ads/broken.ts";
import { runSoon } from "../chores/soon.ts";
import { sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { dateTime } from "../format.ts";
import { stripeMinutes } from "../stripe/run.ts";
import { refusal } from "../usage/meter.ts";
import { providerBy } from "./all.ts";
import { PaymentProblem } from "./ask.ts";
import { connections, linkOf, type Connection, type Counts } from "./connect.ts";
import { save, settlePage, turn } from "./keep.ts";
import { PAYMENTS } from "./names.ts";
import { settleSources } from "./owner.ts";
import { toldAll } from "./twice.ts";
import type { Link, Message, PaymentProvider, Verified } from "./types.ts";

const MINUTE = 60_000, DAY = 86_400_000;
/** Another key was pasted in the meantime, or it was disconnected. What was read with the old one is not kept. */
class Replaced extends Error {}
/** Writes down how it stands, as long as it is still the same connection. */
async function note(db: Queryable, { id, connected_at }: Connection, set: string, values: unknown[] = []) {
  if (!(await db.query(`update frondsight.payment_connections set ${set} where id = $1 and connected_at = $2`, [id, connected_at, ...values])).rowCount) throw new Replaced();
}
const own: Queryable = { query: async (text, values) => { const rows = await sql(`${text} returning 1`, values as unknown[]); return { rows, rowCount: rows.length } as never; } };

/** Reads on from where it stopped. True when there is more, which comes with the next turn. */
async function readOn(site: Site, provider: PaymentProvider, link: Link, row: Connection, until: number, signal: AbortSignal): Promise<boolean> {
  let { stage, after_id: place } = row;
  while (stage !== "settle") {
    const { page } = await turn(site, provider, link, place, { since: row.since, signal }, (db, { page }) => {
      stage = page.done ? (stage === "past" ? "settle" : null) : stage;
      return note(db, row, "after_id = $3, stage = $4, ok_at = now(), error = null, counts = counts - 'failed' - 'next', without = case when $5::text[] is null then without else $5 end", [page.place, stage, page.without ?? null]);
    });
    place = page.place;
    if (page.done && stage === null) return false;
    if (performance.now() > until) return true;
  }
  for (let after: string | null = row.counts.settled ?? ""; ;) {
    after = await settlePage(site, provider.id, after);
    await note(own, row, after === null ? "stage = null, counts = counts - 'settled'" : "counts = counts || jsonb_build_object('settled', $3::text)", after === null ? [] : [after]);
    if (after === null) { await settleSources(site.id); await toldAll(site.id); return false; }
    if (performance.now() > until) return true;
  }
}

export interface Told { [provider: string]: string }
/** One turn for all that a site has connected. Gives back in how many minutes to come again, and which messages were sent about keys that stopped working. */
export async function readProviders(site: Site, { signal, told = {}, forMs = 9_000, now = new Date() }: { signal: AbortSignal; told?: Told; forMs?: number; now?: Date }): Promise<{ again: number; told: Told }> {
  const every = stripeMinutes(), end = performance.now() + forMs, said: Told = {};
  let again = every;
  // Nothing is taken in for now. It goes on where it stopped once there is room again.
  if (hosted() && await refusal(site, "payments", now)) return { again, told };
  for (const row of await connections(site.id)) {
    const provider = providerBy(row.provider)!, next = row.counts.next ? Date.parse(row.counts.next) : row.asked_at && !row.stage ? row.asked_at.getTime() + (every - 1) * MINUTE : 0;
    let problem: string | null = row.error;
    if (next > now.getTime()) again = Math.min(again, Math.max(1, Math.ceil((next - now.getTime()) / MINUTE)));
    else if (performance.now() > end) again = 0;
    else try {
      const link = linkOf(row);
      if (!link) throw new PaymentProblem("key", "The saved key cannot be read any more, because APP_SECRET on the server is another one now. Paste the key again.");
      await note(own, row, "asked_at = now()");
      if (await readOn(site, provider, link, row, end, signal)) again = 0;
      problem = null;
    } catch (error) {
      // It took too long, or somebody changed it while it was read. Both go on in a minute.
      if (error instanceof Replaced || signal.aborted) { again = Math.min(again, 1); continue; }
      const ours = !(error instanceof PaymentProblem), failed = (row.counts.failed ?? 0) + 1, wait = Math.min(1_440, error instanceof PaymentProblem && error.wait ? Math.ceil(error.wait / MINUTE) + 1 : Math.max(5, every) * 2 ** Math.min(failed - 1, 10));
      if (ours) console.error(`[frondsight] reading ${provider.name} for ${site.id} failed:`, (error as Error).message);
      // Being busy for once is nothing that somebody has to know.
      problem = ours ? "Something went wrong here. It is tried again by itself." : error.lasting || failed > 1 ? error.message : row.error;
      await note(own, row, "error = $3, counts = counts || $4::jsonb", [problem, JSON.stringify({ failed, next: new Date(now.getTime() + wait * MINUTE).toISOString() } satisfies Counts)]).catch(gone => { if (!(gone instanceof Replaced)) throw gone; });
      again = Math.min(again, wait);
      if (error instanceof PaymentProblem && error.lasting && failed > 1) {
        const { told: key } = await tellOnce(site, told[row.provider], { key: `broken ${row.connected_at.getTime()}`, subject: `${provider.name} can no longer be read`, text: `Payments and subscriptions from ${provider.name} no longer come in. ${error.message}`, go: "settings?tab=stripe", label: "Open the settings" });
        if (key) said[row.provider] = key;
      }
    }
    if (!problem && row.key_until && row.key_until.getTime() - now.getTime() < 14 * DAY) {
      const { told: key } = await tellOnce(site, told[row.provider], { key: `ends ${row.key_until.getTime()}`, subject: `The key for ${provider.name} ends soon`, text: `The key for ${provider.name} works until ${dateTime(row.key_until, site.timezone)}. Make a new one and paste it in the settings, or payments no longer come in.`, go: "settings?tab=stripe", label: "Open the settings" });
      if (key) said[row.provider] = key;
    }
    if (problem && !said[row.provider] && told[row.provider]) said[row.provider] = told[row.provider];
  }
  return { again, told: said };
}

/** Takes in a message that was signed. What only says that something happened is asked for at once. */
export async function hear(site: Site, provider: PaymentProvider, row: Connection, link: Link, message: Message, { id, timed }: Verified): Promise<void> {
  const heard = "heard_at = now(), counts = counts || jsonb_build_object('messages', coalesce((counts ->> 'messages')::int, 0) + 1)";
  if (provider.hook.wakes?.(message)) { await note(own, row, `${heard}, asked_at = null`); await runSoon(PAYMENTS, site.id); return; }
  await save(site, provider.id, provider.read(message, link), { tests: link.test, whole: true, past: row.stage !== null }, async db => {
    // Without a time in the signature somebody could send an old one again, so each counts once.
    if (!timed && id && (await db.query("select 1 from frondsight.payment_connections where id = $1 and $2 = any(heard) for update", [row.id, id])).rowCount) throw new Again();
    await note(db, row, timed || !id ? heard : `${heard}, heard = (heard || $3::text)[greatest(1, cardinality(heard) - 498):]`, timed || !id ? [] : [id]);
  }).catch(error => { if (!(error instanceof Again) && !(error instanceof Replaced)) throw error; });
}
class Again extends Error {}
