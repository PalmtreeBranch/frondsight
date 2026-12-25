import { AsyncLocalStorage } from "node:async_hooks";
import { poolSize, sql, tx, type Queryable, type Row } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { Busy, Gate, isBusy } from "../core/gate.ts";
import { siteById } from "../core/sites.ts";
import { waiting, whileWaited } from "../core/waits.ts";
import { asCrowd } from "../demo/crowd.ts";
import { isOpenDemo } from "../demo/open.ts";
import { BUSY, TooMuch } from "./busy.ts";

/**
 * With many customers in one place, the reports of one must not take the connection that a page view of another needs. So all
 * questions of reports go through here, and wait their turn without a connection. On an install of your own nobody waits.
 *
 * Pages and the API each have a copy of this file. Two gates would let twice as many through, so they stand outside.
 */
const holder = globalThis as unknown as { __frondsightAsk?: Gate; __frondsightFunnel?: Gate; __frondsightSteps?: Gate; __frondsightPatient?: AsyncLocalStorage<number>; __frondsightClock?: AsyncLocalStorage<{ ms: number }> };
const questions = () => (holder.__frondsightAsk ??= new Gate({ each: 3, all: Math.max(1, Math.floor(poolSize() * .7)), line: 1_000, patience: 30_000 }));
/** The page with all funnels of a site works them out one after the other, so the last one has to wait for longer. */
const funnels = () => (holder.__frondsightFunnel ??= new Gate({ each: 1, all: 2, line: 1_000, patience: 120_000 }));
/** Nobody gives up waiting here. Two in all, or whoever sorts a long history would slow down the reports of everybody. */
const steps = () => (holder.__frondsightSteps ??= new Gate({ each: 1, all: 2 }));
const patient = () => (holder.__frondsightPatient ??= new AsyncLocalStorage());

/**
 * For work that nobody sits and waits for, such as alerts. It never hears that the reports are busy, and it waits in a line of
 * its own, so whoever fills the line of their workspace with reports cannot stop its alerts. After `forMs` it gets no more
 * answers, so one customer with a lot to look through does not hold up the next.
 */
export const patiently = <T>(work: () => Promise<T>, forMs = Infinity): Promise<T> => whileWaited(null, () => patient().run(performance.now() + forMs, work));

async function turn<T>(gate: Gate, siteId: string, work: () => Promise<T>, until = patient().getStore(), signal = waiting()): Promise<T> {
  const workspace = (await siteById(siteId))?.workspace_id ?? siteId, waits = until !== undefined;
  for (;;) {
    if (waits && performance.now() > until) throw new Error("There was too much to look through for one round. The rest has to wait for the next one.");
    try { return await gate.run(waits ? `patient:${workspace}` : workspace, work, signal); }
    catch (error) { if (!isBusy(error) || !waits) throw isBusy(error) ? new Busy(BUSY) : error; }
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
}

/** What takes too long is given up, by the database or, behind a pooler, by us. Nothing is broken then, and whoever asked can do something about it. */
const read = <T>(text: string, values: unknown[]) => {
  const clock = clocks().getStore(), began = clock ? performance.now() : 0;
  return sql<T>(text, values, waiting()).catch(error => { throw error?.code === "57014" || error?.message === "Query read timeout" ? new TooMuch(error) : error; }).finally(() => { if (clock) clock.ms += performance.now() - began; });
};
const clocks = () => (holder.__frondsightClock ??= new AsyncLocalStorage());
/** Does something and tells `after` how long its questions kept the database busy, in seconds, however it ended. Waiting in line does not count. */
export async function timed<T>(work: () => Promise<T>, after: (seconds: number) => void): Promise<T> { const clock = { ms: 0 }; try { return await clocks().run(clock, work); } finally { after(clock.ms / 1_000); } }
/** A question of a report about one site: three at once for a workspace, and seven tenths of the pool in all. When nobody waits for the answer any more, it ends. */
export function ask<T = Row>(siteId: string, text: string, values: unknown[] = []): Promise<T[]> {
  if (!hosted()) return read<T>(text, values);
  const work = () => turn(questions(), siteId, () => read<T>(text, values));
  return isOpenDemo(siteId) && waiting() ? asCrowd(text, values, work) : work();
}
export const askOne = async <T = Row>(siteId: string, text: string, values: unknown[] = []): Promise<T | undefined> => (await ask<T>(siteId, text, values))[0];

/** A funnel holds up to a million rows in memory, so one at a time is worked out for a workspace, and two in all. Its questions still go through `ask`. */
export const workOut = <T>(siteId: string, work: () => Promise<T>): Promise<T> => (hosted() ? turn(funnels(), siteId, work) : work());

/**
 * For what has to be done and can keep a connection for a while, such as bringing in a list of costs. One at a time for a
 * workspace, and each takes the place of a question, so page views keep their connections. Never one inside of another. It is
 * done to its end, also when whoever began it has gone.
 */
export const alone = <T>(siteId: string, work: () => Promise<T>): Promise<T> => (hosted() ? turn(steps(), siteId, () => turn(questions(), siteId, work, Infinity, null), undefined, null) : work());
/**
 * Work on everything a site has, such as sorting its history by new rules, goes in steps that are committed one by one. So a
 * page view that meets the same rows waits for a moment and not for minutes. `slow` is for one that cannot be made smaller.
 */
export const step = <T>(siteId: string, run: (db: Queryable) => Promise<T>, options: { slow?: boolean } = {}): Promise<T> => alone(siteId, () => tx(run, options));
