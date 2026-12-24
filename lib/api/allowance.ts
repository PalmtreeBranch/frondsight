import type { Opened } from "../auth/keys.ts";
import { hosted } from "../core/env.ts";
import { limits } from "../ingest/ratelimit.ts";

/** Whether a program may ask right now, and how much it has left. `headers` go on every answer, also on the one that turns it away. */
export interface Turn { headers: Record<string, string>; refused?: { error: string; code: "too_many" | "too_much_work"; wait: number } }

const seconds = (count: number) => `${count} ${count === 1 ? "second" : "seconds"}`;
/**
 * Takes one of the requests that a key has in a minute, or several for a list of them. On a service all keys of a workspace
 * share twice as many, and the time that their questions take at the database, so that nobody gets more by making a second key.
 * Nothing is taken when one of them is used up.
 */
export function takeTurn({ id, workspaceId }: Pick<Opened, "id" | "workspaceId">, cost = 1): Turn {
  const own = hosted() ? limits.programs : limits.programsOwn, key = own.look(id, cost), all = hosted() ? limits.reports.look(workspaceId, cost) : null, work = hosted() ? limits.work.look(workspaceId, 0) : null;
  const say = ({ of, left, reset }: { of: number; left: number; reset: number }) => ({ "ratelimit-limit": String(of), "ratelimit-remaining": String(Math.max(0, Math.floor(left))), "ratelimit-reset": String(reset) });
  // One more than was worked out, because a bucket fills by parts of a second and a clock is never quite the same.
  if (work && work.left < 0) { const wait = work.wait + 1; return { headers: { ...say({ of: all!.of, left: 0, reset: wait }), "retry-after": String(wait) }, refused: { error: `This workspace has used its time at the database for this minute. Wait ${seconds(wait)}, or ask for a shorter period.`, code: "too_much_work", wait } }; }
  const [short] = [key, ...(all ? [all] : [])].filter(({ left }) => left < Math.min(cost, key.of));
  if (short) { const wait = short.wait + 1; return { headers: { ...say(short), "retry-after": String(wait) }, refused: { error: `${short.of} requests a minute for ${short === key ? "a key" : "all keys and apps of a workspace"}. Wait ${seconds(wait)}.`, code: "too_many", wait } }; }
  own.allow(id, cost); if (hosted()) limits.reports.allow(workspaceId, cost);
  const nearer = all && all.left / all.of < key.left / key.of ? [limits.reports, workspaceId] as const : [own, id] as const;
  return { headers: say(nearer[0].look(nearer[1])) };
}
/** What the questions of a program took at the database, once they are answered. */
export const spent = ({ workspaceId }: Pick<Opened, "workspaceId">, took: number): void => { if (hosted()) limits.work.charge(workspaceId, took); };
