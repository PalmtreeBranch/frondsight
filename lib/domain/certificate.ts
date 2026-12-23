import { connect } from "node:tls";
import { raise } from "../alerts/raise.ts";
import { tx } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { siteById } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";
import { forgetAllowed } from "./allowed.ts";
import { tried } from "./look.ts";
import { ownHost, target } from "./name.ts";
import { after, DAY, HOUR, look, MINUTE, nameOf, pageOf, put, type NameRow } from "./names.ts";
import { bareOf, endingOf } from "./say.ts";

/**
 * Caddy asks for the certificate of a name when somebody connects with it for the first time. So this server connects first,
 * and no visitor has to wait. It goes to Caddy inside of our own network, because a server does not always reach itself through
 * its public address. Where nothing there is called `caddy`, it goes the way that visitors take.
 */
type Shaken = { state: "ready"; until: Date } | { state: "refused" | "late" | "wrong" | "away"; error: string };
function shake(name: string, host: string, port: number, limit: number): Promise<Shaken> {
  return new Promise(resolve => {
    // A certificate that is not right must not end the connection by itself, or it would look like none. `authorized` says what
    // the check found. Nothing is sent on this connection.
    const line = connect({ host, port, servername: name, ALPNProtocols: ["http/1.1"], rejectUnauthorized: false, ...(tried().ca ? { ca: tried().ca } : {}) });
    const done = (result: Shaken) => { clearTimeout(timer); line.destroy(); resolve(result); }, timer = setTimeout(() => done({ state: "late", error: "no answer yet" }), limit);
    line.once("secureConnect", () => done(line.authorized ? { state: "ready", until: new Date(line.getPeerCertificate().valid_to) } : { state: "wrong", error: String(line.authorizationError) }));
    // "internal error" is how Caddy ends a connection for which it has no certificate: we said no, or the authority did.
    line.on("error", (error: NodeJS.ErrnoException) => done({ state: /alert internal error/i.test(error.message) ? "refused" : "away", error: error.code ?? error.message }));
  });
}
export async function certificateOf(name: string, goal: string, limit: number): Promise<Shaken> {
  const caddy = tried().caddy, found = await shake(name, caddy?.host ?? "caddy", caddy?.port ?? 443, limit);
  return found.state === "away" && !caddy ? shake(name, goal, 443, limit) : found;
}

/** Orders in three hours. The authority takes 300, and the rest is for a Caddy that lost its disk. Workspaces that do not pay get none from the second half. */
export const MOST = 200;
/** What the tries for a name have cost lately. Caddy tries twice and in two ways, so one that failed is up to four orders with a check that failed in each. */
export const COST = "1 + 4 * least(n.misses, 2)";
/** By then, one that was begun has ended, however it went. */
const OVER = 5 * MINUTE;
/** After one that did not come: an hour, then two, then four, and a day at most. */
const rest = (misses: number) => Math.min(DAY, HOUR * 2 ** Math.min(misses - 1, 10));

/** Lets Caddy get a new certificate for a name, if there is room. It is counted in one place, so many at once never get more than there are. One workspace of many gets a fifth of what there is, and a twentieth while it does not pay. */
async function letThrough(row: NameRow, now: Date): Promise<boolean> {
  const rested = row.waits === "rest" && row.asked_at ? after(row.asked_at, rest(row.misses)) : now;
  if (rested > now) { await put(row, { try_at: rested }); return false; }
  const pays = !hosted() || ["active", "past_due", "open"].includes((await standing(row.workspace_id)).state);
  const room = await tx(async db => {
    await db.query("select pg_advisory_xact_lock(718203992)");
    const { all, own } = (await db.query(`select coalesce(sum(${COST}), 0)::int as all, coalesce(sum(${COST}) filter (where s.workspace_id = $1), 0)::int as own from frondsight.site_names n join frondsight.sites s on s.id = n.site_id where n.asked_at > now() - interval '3 hours'`, [row.workspace_id])).rows[0];
    const room = all < (pays ? MOST : MOST / 2) && (!hosted() || own < MOST / (pays ? 5 : 20));
    await put(row, room ? { asked_at: now, waits: null, certificate_until: null } : { waits: "room", try_at: after(now, 5 * MINUTE) }, db);
    return room;
  });
  if (room) forgetAllowed();
  return room;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Sees to it that a name that leads here has a certificate, and that Caddy renews it in time, which it does by itself when somebody connects. At most `limit` milliseconds. */
export async function certify(siteId: string, name: string, limit: number): Promise<void> {
  const goal = target(), row = await nameOf(siteId, name), began = Date.now(), now = new Date(began);
  if (!goal || !row || row.closed || row.suspended || row.state !== "good" || row.error === "caa" && !row.certificate_until) return;
  const has = !!row.certificate_until && row.certificate_until > now, underWay = !row.certificate_until && !!row.asked_at && !row.waits;
  if (!has && !underWay && !(await letThrough(row, now))) return;
  let found = await certificateOf(name, goal, limit);
  // The process that Caddy asks may hear a few seconds later than this one that it was let through.
  for (let tries = 0; !has && !underWay && found.state === "refused" && tries < 3 && Date.now() - began < limit - 4_000; tries++) { await pause(3_000); found = await certificateOf(name, goal, limit - (Date.now() - began)); }
  if (found.state === "ready") {
    await put(row, { certificate_until: found.until, waits: null, misses: 0, ...(has ? {} : { try_at: after(now, DAY) }) });
    // Caddy begins a month before the end, so by now something is in its way.
    if (found.until.getTime() - began < 7 * DAY) { const site = await siteById(siteId); if (site) await raise(site, "broken", { key: `name:${name}:ends:${found.until.toISOString().slice(0, 10)}`, ...endingOf(row, found.until, goal), path: pageOf(siteId) }); }
    return;
  }
  if (has) {
    // Caddy should have it. When Caddy is well and does not show it ten minutes later either, it is lost, and the name gets a new one in its turn.
    if (found.state === "away" || !["ready", "refused"].includes((await certificateOf(ownHost() || goal, goal, 2_000)).state)) return;
    await put(row, row.misses ? { certificate_until: null, asked_at: null, waits: "room", misses: 0, try_at: now } : { misses: 1, try_at: after(now, 10 * MINUTE) });
    return forgetAllowed();
  }
  // Nobody was there, so nothing has begun.
  if (found.state === "away" && !underWay) return put(row, { asked_at: row.asked_at, waits: row.waits, error: row.error ?? "away", try_at: after(now, MINUTE) });
  // It is on its way. Whether it failed shows only when its time is over, because until then Caddy tries again by itself.
  if (!underWay || began - row.asked_at!.getTime() < OVER) return;
  const again = after(now, rest(row.misses + 1));
  await put(row, { certificate_until: null, asked_at: now, waits: "rest", misses: row.misses + 1, try_at: again });
  forgetAllowed();
  // Visits came through it, so by now some are missing.
  if (row.seen_at) { const site = await siteById(siteId); if (site) await raise(site, "broken", { key: `name:${name}:bare:${now.toISOString().slice(0, 10)}`, ...bareOf(row, again, site.timezone), path: pageOf(siteId) }); }
}

/** Everything that can be done for a name right now. */
export async function tend(siteId: string, name: string, limit: number): Promise<void> {
  const began = Date.now();
  await look(siteId, name, Math.min(limit, 10_000));
  await certify(siteId, name, Math.max(2_000, limit - (Date.now() - began)));
}
