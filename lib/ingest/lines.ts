import { setTimeout as pause } from "node:timers/promises";
import { json } from "../api/http.ts";
import { hosted, numberEnv } from "../core/env.ts";
import { Busy, Gate, isBusy } from "../core/gate.ts";
import type { Site } from "../core/sites.ts";

/** `short` is for what is stored in a moment, `long` for what can keep a connection for a while, such as a list of costs or erasing an account. */
const all = () => ({ short: new Gate({ each: 3, all: 6, line: 100, lineAll: 300, patience: 8_000 }), long: new Gate({ each: 1, all: 2, line: 20, lineAll: 60, patience: 8_000 }) });
// Pages and routes each have a copy of this file, and one of these lines counts for both.
const holder = globalThis as unknown as { __frondsightLines?: ReturnType<typeof all> };
const lines = (holder.__frondsightLines ??= all());

/**
 * What comes with a key or from Stripe goes through a line, so a customer who sends everything at once leaves connections to
 * the database for the page views of everybody else. A program sends again what it is told to send later, a browser does not.
 * Read the body as text before, and take it apart inside of `work`: 1 MB of text can become 21 MB of objects. A self-hosted
 * install has one customer and no line.
 */
export async function inLine(line: "short" | "long", site: Pick<Site, "workspace_id">, work: () => Promise<Response>): Promise<Response> {
  if (!hosted()) return work();
  try { return await lines[line].run(site.workspace_id, work); }
  catch (error) {
    if (isGone(error)) return json({ error: "This site no longer exists." }, 404);
    if (!isBusy(error)) throw error;
    return json({ error: error.message }, 503, { "retry-after": "5" });
  }
}

/** The site was deleted after this had begun, so nothing can be stored for it any more. */
export const isGone = (error: unknown) => { const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown }; return code === "23503" && String(constraint).endsWith("_site_id_fkey"); };

/** Runs something that needs the database, and runs it again for as long as only the connection was lost. `again` says that an earlier try may have gone through without anybody hearing of it. */
export type Patience = <T>(run: (again: boolean) => Promise<T>) => Promise<T>;
/** Nobody waits on an install of one's own. */
export const once: Patience = run => run(false);

/** The database went away, is starting or stopping, or had no connection left. Nothing was wrong with the question. A pooler says the same in words of its own, and with a code that means many things. */
const LOST = /^(08\d{3}|57P0[1-3]|25P03|53300|ECONN|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)|^(Connection terminated|timeout (expired|exceeded when trying to connect)|Query read timeout|Client (was closed|has encountered a connection error))/;
const POOLER = /^(server login has been failing|no more connections allowed|query_wait_timeout|client_login_timeout|server conn(ection)? crashed|pgbouncer cannot connect to server|\((EMAXCONN\w*|EMAXPOOLSREACHED|ECHECKOUT\w*|EPOOL(CHECKOUT|TERMINATING|RANCHNOTFOUND)|EDBHANDLEREXITED|ECLIENTSOCKETCLOSED|ESUBSCRIBERETRIES|EWORKERNOTFOUND|EHANDSHAKETIMEOUT|EAUTH(TIMEOUT|QUERY)|ECIRCUITBREAKER|EPROXY\w*)\))/;
export const isLost = (error: unknown) => { const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }, said = String(message ?? ""); return LOST.test(String(code ?? "")) || LOST.test(said) || POOLER.test(said); };
/** The database was there, but had no time for the question: it gives up after nearly a minute, for example when something holds a whole table. */
const gaveUp = (error: unknown) => (error as { code?: unknown } | null | undefined)?.code === "57014";

const MINUTE = 60_000, AGAIN = 500;
const patiently = (until: number): Patience => async run => {
  for (let again = false; ; again = true) {
    if (Date.now() > until) throw new Busy();
    try { return await run(again); } catch (error) { if (gaveUp(error)) throw new Busy(); if (!isLost(error)) throw error; }
    await pause(AGAIN);
  }
};

// The script has two addresses, one of them for sites that pass the visits on. This is one line for both.
const PER_SITE = 1_000, IN_ALL = 5_000, open = () => ({ gate: new Gate({ each: 4, all: numberEnv("DATABASE_POOL_SIZE", 10, 1, 200), patience: MINUTE }), visitors: new Map<string, Promise<void>>(), sites: new Map<string, number>(), all: 0 });
const hits = ((globalThis as unknown as { __frondsightHits?: ReturnType<typeof open> }).__frondsightHits ??= open());
/**
 * The messages of one visitor go one after the other, as they came. A page says at the same moment that it was opened and who
 * is there. The second would often overtake the first at the database, and then the page looked like the visit of a stranger.
 * Besides, they would only wait for the lock on the visit, each with a connection in its hand.
 */
export function inTurn<T>(visitor: string, work: () => Promise<T>): Promise<T> {
  const mine = (hits.visitors.get(visitor) ?? Promise.resolve()).then(work), over: Promise<void> = mine.then(() => {}, () => {}).then(() => { if (hits.visitors.get(visitor) === over) hits.visitors.delete(visitor); });
  hits.visitors.set(visitor, over);
  return mine;
}
/**
 * A page view is sent once and never again, so one that is turned away is lost. It waits for its turn for up to a minute, and
 * just as long for a database that is away. Four of a site are at the database at once, so the traffic of one customer leaves
 * connections to the others. Whoever finds the line full gets `Busy`. A list of messages takes the room of as many as its text is long for.
 */
export async function inHitLine<T>(site: string, visitor: string, work: (patient: Patience) => Promise<T>, room = 1): Promise<T> {
  const until = Date.now() + MINUTE, inside = hits.sites.get(site) ?? 0;
  if (inside + room > PER_SITE || hits.all + room > IN_ALL) throw new Busy();
  hits.sites.set(site, inside + room); hits.all += room;
  const turn = () => { if (Date.now() > until) throw new Busy(); return hits.gate.run(site, () => work(patiently(until))); };
  try { return await inTurn(visitor, turn); }
  finally {
    const left = hits.sites.get(site)! - room;
    if (left) hits.sites.set(site, left); else hits.sites.delete(site);
    hits.all -= room;
  }
}
