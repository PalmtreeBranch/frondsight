/** Reading what the providers have, page by page in the background, and taking in what they send. */
import { tellOnce } from "../ads/broken.ts";
import { runSoon } from "../chores/soon.ts";
import { sql, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import type { Site } from "../core/sites.ts";
import { stripeMinutes } from "../stripe/run.ts";
import { refusal } from "../usage/meter.ts";
import { providerBy } from "./all.ts";
import { PaymentProblem } from "./ask.ts";
import { connections, linkOf, type Connection, type Counts } from "./connect.ts";
import { glance, save, settlePage, turn, type Kept } from "./keep.ts";
import { PAYMENTS } from "./names.ts";
import { settleSources } from "./owner.ts";
import { newlySold } from "./sold.ts";
import { toldAll } from "./twice.ts";
import type { Link, Message, PaymentProvider, Verified } from "./types.ts";
import { endWords } from "./words.ts";

const MINUTE = 60_000, DAY = 86_400_000;
/** Who looks right now sees what was paid since the last answer, and what took its buyer up to an hour. */
const BACK = 60 * MINUTE;
/** Another key was pasted in the meantime, it was disconnected, or somebody chose other products. What was read as it was before is not kept. */
class Replaced extends Error {}
/** Writes down how it stands, as long as it is still the same connection, and the same products count. */
async function note(db: Queryable, { id, connected_at, chosen }: Connection, set: string, values: unknown[] = []) {
  if (!(await db.query(`update frondsight.payment_connections set ${set} where id = $1 and connected_at = $2 and chosen is not distinct from $${values.length + 3}::jsonb`, [id, connected_at, ...values, chosen && JSON.stringify(chosen)])).rowCount) throw new Replaced();
}
/** What this page names that nobody had seen for sale before, for the settings to choose from. */
const seen = (provider: PaymentProvider, row: Connection, { products }: Kept) => (provider.names ? newlySold(row.sold, products) : null);
/** SQL that writes it down, and leaves the list alone when there is nothing new. */
const SEEN = (at: number) => `sold = case when $${at}::jsonb is null then sold else sold || $${at}::jsonb end`;
const own: Queryable = { query: async (text, values) => { const rows = await sql(`${text} returning 1`, values as unknown[]); return { rows, rowCount: rows.length } as never; } };

/** Has everything asked for once more, when its time has come: after an update that counts some of it in another way, or because somebody wants it. Nothing is taken away for that. What is there is put right. */
async function beginAgain(row: Connection, now: Date) {
  if (row.stage || !row.again_at || row.again_at > now) return;
  const again = now.getTime(), { settled, chose, ...counts } = row.counts;
  await note(own, row, "stage = 'past', after_id = null, again_at = null, counts = (counts - 'settled' - 'chose') || $3::jsonb", [JSON.stringify({ again, ...(row.after_id === null ? {} : { news: row.after_id }) } satisfies Counts)]);
  Object.assign(row, { stage: "past", after_id: null, again_at: null, counts: { ...counts, again, ...(row.after_id === null ? {} : { news: row.after_id }) } } satisfies Partial<Connection>);
}

/** Only what was paid just now, for somebody who looks at it. Everything else keeps to its own time. */
const readNewest = (site: Site, provider: PaymentProvider, link: Link, row: Connection, signal: AbortSignal, now: Date): Promise<void> =>
  glance(site, provider, link, row.after_id, new Date(Math.max((row.ok_at ?? now).getTime() - BACK, row.since?.getTime() ?? 0)), { since: row.since, only: row.chosen, signal }, (db, kept) => note(db, row, `ok_at = now(), ${FINE}, ${SEEN(3)}`, [json(seen(provider, row, kept))]));

const json = (value: object | null) => value && JSON.stringify(value);
const FINE = "error = null, counts = counts - 'failed' - 'next' - 'more'";
/** A round says how it was when it began. When it broke off, or had much to read, that can be longer ago. */
const LONG = 5 * MINUTE;
/** Reads on from where it stopped. True when there is more, which comes with the next turn. */
async function readOn(site: Site, provider: PaymentProvider, link: Link, row: Connection, until: number, signal: AbortSignal, now: Date): Promise<boolean> {
  let { stage, after_id: place } = row, began = row.counts.more === undefined ? now.getTime() : Number(row.counts.more);
  // Until when the payments are known once a round is through. In the usual case that is now.
  const late = () => now.getTime() - began > LONG, known = "case when $8::bigint is null then now() else to_timestamp($8::bigint / 1000.0) end", missing = "without = case when $5::text[] is null then without else $5 end";
  // While everything is asked for once more, what is new does not wait for the end of that. It has a place of its own until then, and is asked for once a minute.
  const { news: other, fresh = 0 } = row.counts, due = stage === "past" && other !== undefined && (row.asked_at === null || now.getTime() - fresh >= MINUTE);
  for (let news = other!, done = !due; !done;) {
    const { page, kept } = await turn(site, provider, link, news, { since: row.since, only: row.chosen, signal }, (db, { page, kept }) => note(db, row, `ok_at = now(), ${FINE} || jsonb_build_object('news', $3::text, 'fresh', $4::bigint), ${missing}, ${SEEN(6)}`, [page.place, page.done ? now.getTime() : fresh, page.without ?? null, json(seen(provider, row, kept))]));
    ({ place: news, done } = page); Object.assign(row.sold, seen(provider, row, kept));
    if (!done && performance.now() > until) return true;
  }
  while (stage !== "settle") {
    const { page, kept } = await turn(site, provider, link, place, { since: row.since, only: row.chosen, again: stage === "past" && row.counts.again !== undefined, signal }, (db, { page, kept }) => {
      const usual = stage === null, through = usual && page.done;
      stage = page.done && !usual ? "settle" : stage;
      // Until a round is through, nobody can say more about the payments than before it.
      return note(db, row, `after_id = $3, stage = $4, ok_at = case when $6 then ok_at else ${known} end, ${FINE} || $7::jsonb, ${missing}, ${SEEN(9)}`, [page.place, stage, page.without ?? null, usual && !through, JSON.stringify((through ? { whole: late() ? began : now.getTime() } : { more: began }) satisfies Counts), through && late() ? began : null, json(seen(provider, row, kept))]);
    });
    place = page.place; Object.assign(row.sold, seen(provider, row, kept));
    if (page.done && stage === null) {
      if (!late()) return false;
      // The next one is due by the time at which this one began. Whoever pressed the button, or pasted another key, does not wait for that either.
      if (row.asked_at !== null && row.counts.failed === undefined) return now.getTime() - began > (stripeMinutes() - 1) * MINUTE;
      began = now.getTime();
    }
    if (performance.now() > until) return true;
  }
  for (let after: string | null = row.counts.settled ?? ""; ;) {
    after = await settlePage(site, provider.id, after);
    // While the past came in for the first time, nobody asked for what is new.
    const more = late() && row.counts.again === undefined;
    await note(own, row, after !== null ? "counts = counts || jsonb_build_object('settled', $3::text)" : `stage = null, counts = counts - 'settled' - 'news' - 'fresh' - 'more'${more ? " || jsonb_build_object('more', $3::bigint), ok_at = to_timestamp($4::bigint / 1000.0)" : ""}`, after !== null ? [after] : more ? [now.getTime(), began] : []);
    // Somebody pressed the button while only this was left to do, which asks nobody.
    if (after === null) { await settleSources(site.id); await toldAll(site.id); return more || (row.stage === "settle" && row.asked_at === null); }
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
    // Somebody who looks has the newest payments asked for in between, and a whole round comes in its own time all the same.
    const provider = providerBy(row.provider)!, whole = (row.counts.whole ?? 0) + (every - 1) * MINUTE, usual = row.asked_at && !row.stage && !row.counts.more ? Math.min(row.asked_at.getTime() + (every - 1) * MINUTE, row.counts.whole ? whole : Infinity, row.again_at?.getTime() ?? Infinity) : 0, next = row.counts.next ? Date.parse(row.counts.next) : usual;
    let problem: string | null = row.error;
    if (next > now.getTime()) again = Math.min(again, Math.max(1, Math.ceil((next - now.getTime()) / MINUTE)));
    else if (performance.now() > end) again = 0;
    else try {
      const link = linkOf(row);
      if (!link) throw new PaymentProblem("key", "The saved key cannot be read any more, because APP_SECRET on the server is another one now. Paste the key again.");
      await note(own, row, `${row.stage === "settle" ? "" : "asked_at = now(), "}counts = counts - 'look'`);
      await beginAgain(row, now);
      if (row.counts.look && provider.newest && !row.stage && !row.counts.more && whole > now.getTime()) { await readNewest(site, provider, link, row, signal, now); again = Math.min(again, Math.ceil((whole - now.getTime()) / MINUTE)); }
      else if (await readOn(site, provider, link, row, end, signal, now)) again = 0;
      // Whoever chose other products was told when the rest is put right.
      if (row.again_at) again = Math.min(again, Math.max(1, Math.ceil((row.again_at.getTime() - now.getTime()) / MINUTE)));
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
        const { told: key } = await tellOnce(site, told[row.provider], { key: `broken ${row.connected_at.getTime()}`, subject: `${provider.name} can no longer be read`, text: error.why === "key" ? `${provider.name} does not take this key any more. Nothing new comes in until you paste another one.` : `Payments and subscriptions from ${provider.name} no longer come in. ${error.message}`, go: `settings?tab=payments&open=${provider.id}`, label: "Open the settings" });
        if (key) said[row.provider] = key;
      }
    }
    if (!problem && row.key_until && row.key_until.getTime() - now.getTime() < 14 * DAY) {
      const { told: key } = await tellOnce(site, told[row.provider], { key: `ends ${row.key_until.getTime()}`, subject: `The key for ${provider.name} ends soon`, text: `${endWords(row.key_until, site.timezone, now)}. Make a new one, and paste it under Use another key.`, go: `settings?tab=payments&open=${provider.id}`, label: "Open the settings" });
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
  // While the past comes in for the first time, nobody can tell yet whether a payment is the first one of a subscription. The reading that is under way says it.
  await save(site, provider.id, provider.read(message, link), { tests: link.test, whole: row.stage === null || row.counts.again !== undefined, past: row.stage !== null, only: row.chosen }, async (db, kept) => {
    // Without a time in the signature somebody could send an old one again, so each counts once.
    if (!timed && id && (await db.query("select 1 from frondsight.payment_connections where id = $1 and $2 = any(heard) for update", [row.id, id])).rowCount) throw new Again();
    await note(db, row, `${heard}, ${SEEN(3)}${timed || !id ? "" : ", heard = (heard || $4::text)[greatest(1, cardinality(heard) - 498):]"}`, [json(seen(provider, row, kept)), ...(timed || !id ? [] : [id])]);
  }).catch(error => { if (!(error instanceof Again) && !(error instanceof Replaced)) throw error; });
}
class Again extends Error {}
