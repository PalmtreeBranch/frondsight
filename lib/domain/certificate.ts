import { connect } from "node:tls";
import { raise } from "../alerts/raise.ts";
import { tx } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { siteById } from "../core/sites.ts";
import { standing } from "../workspace/standing.ts";
import { forgetAllowed, OPEN } from "./allowed.ts";
import { tried } from "./look.ts";
import { target } from "./name.ts";
import { after, DAY, HOUR, look, MINUTE, nameOf, pageOf, put, type NameRow } from "./names.ts";
import { endingOf } from "./say.ts";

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

/** Tries in three hours. The authority gives 300, and the rest is for a Caddy that lost its disk. Workspaces that do not pay get none from the second half. */
export const MOST = 100;
/** After one that did not come: an hour, then two, then four, and a day at most. The authority wants no more than five that fail in an hour, and one try of Caddy can cost four. */
const rest = (misses: number) => Math.min(DAY, HOUR * 2 ** Math.min(misses - 1, 10));

/** Lets Caddy get a new certificate for a name, if there is room. It is counted in one place, so many at once never get more than there are. One that failed counts for as many as it took. */
async function letThrough(row: NameRow, now: Date): Promise<boolean> {
  const rested = row.waits === "rest" && row.asked_at ? after(row.asked_at, rest(row.misses)) : now;
  if (rested > now) { await put(row, { try_at: rested }); return false; }
  const pays = !hosted() || ["active", "past_due", "open"].includes((await standing(row.workspace_id)).state);
  const room = await tx(async db => {
    await db.query("select pg_advisory_xact_lock(718203992)");
    const { n } = (await db.query("select coalesce(sum(1 + misses), 0)::int as n from frondsight.site_names where asked_at > now() - interval '3 hours'")).rows[0], room = n < (pays ? MOST : MOST / 2);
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
  if (!goal || !row || row.closed || row.state !== "good" || row.error === "caa" && !row.certificate_until) return;
  const has = !!row.certificate_until && row.certificate_until > now, underWay = !row.certificate_until && !!row.asked_at && !row.waits;
  if (!has && !underWay && !(await letThrough(row, now))) return;
  let found = await certificateOf(name, goal, limit);
  // The process that Caddy asks may not have known a moment ago that it was let through.
  for (let tries = 0; found.state === "refused" && tries < 3 && Date.now() - began < limit - 4_000; tries++) { await pause(3_000); found = await certificateOf(name, goal, limit - (Date.now() - began)); }
  if (found.state === "ready") {
    await put(row, { certificate_until: found.until, waits: null, misses: 0, ...(has ? {} : { try_at: after(now, DAY) }) });
    // Caddy begins a month before the end, so by now something is in its way.
    if (found.until.getTime() - began < 7 * DAY) { const site = await siteById(siteId); if (site) await raise(site, "broken", { key: `name:${name}:ends:${found.until.toISOString().slice(0, 10)}`, ...endingOf(row, found.until, goal), path: pageOf(siteId) }); }
    return;
  }
  // Nobody answered yet, or nobody was there to ask. For a new one that is a miss once Caddy may not go on.
  if ((found.state === "late" || found.state === "away") && !(underWay && began - row.asked_at!.getTime() > (OPEN - 1) * MINUTE)) return;
  // One that has a certificate and does not show it right now keeps its date, and is looked at again tomorrow.
  if (has) return;
  await put(row, { certificate_until: null, asked_at: now, waits: "rest", misses: row.misses + 1, try_at: after(now, rest(row.misses + 1)) });
  forgetAllowed();
}

/** Everything that can be done for a name right now. */
export async function tend(siteId: string, name: string, limit: number): Promise<void> {
  const began = Date.now();
  await look(siteId, name, Math.min(limit, 10_000));
  await certify(siteId, name, Math.max(2_000, limit - (Date.now() - began)));
}
