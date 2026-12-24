import { sha256 } from "../core/secret.ts";
import { whileWaited } from "../core/waits.ts";

/**
 * Many people can look at the open demo in the same minute, and all of them ask the same. So a question of its pages is asked
 * once in half a minute, whoever else asks it gets the same answer, and the reports of customers do not feel it. The live page
 * has a rule of its own, in lib/query/live.ts.
 */
const HALF_MINUTE = 30_000, MOST = 300;
interface Answer { until: number; rows: Promise<unknown[]> }
const holder = globalThis as unknown as { __frondsightCrowd?: Map<string, Answer> };
const answers = () => (holder.__frondsightCrowd ??= new Map());

/** Everybody who asks in the same half minute has the same period, down to its last second. */
export const sameNow = (now = Date.now()): Date => new Date(Math.floor(now / HALF_MINUTE) * HALF_MINUTE);
/** A report may change the rows it gets, so each has a copy. */
export async function asCrowd<T>(text: string, values: unknown[], work: () => Promise<T[]>): Promise<T[]> {
  const key = sha256(JSON.stringify([text, values])), now = performance.now(), there = answers().get(key);
  if (there && now < there.until) return structuredClone(await there.rows) as T[];
  // Others may wait for it by the time the first one has gone.
  const mine: Answer = { until: now + HALF_MINUTE, rows: whileWaited(null, work) };
  answers().delete(key); answers().set(key, mine);
  for (const [oldest, { until }] of answers()) { if (answers().size <= MOST && until > now) break; answers().delete(oldest); }
  try { return structuredClone(await mine.rows) as T[]; } catch (error) { if (answers().get(key) === mine) answers().delete(key); throw error; }
}
