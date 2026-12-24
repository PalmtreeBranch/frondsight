/**
 * Answers that several people want at the same time: a screen on a wall, a page that somebody shared, the tabs of a whole team.
 * Whoever asks while an answer is being worked out waits for the same one, and for some seconds after that it is given again.
 *
 * They are kept as text. So nobody can change what somebody else reads, and their size is known: when they take up too much, the
 * oldest go. Pages and routes each have a copy of this file, so the store stands outside.
 */
import { whileWaited } from "./waits.ts";

interface Kept { text?: string; until: number; work?: Promise<string> }
const ALL = 100_000_000, ONE = 20_000_000;
const holder = globalThis as unknown as { __frondsightKept?: { answers: Map<string, Kept>; size: number } };
const store = () => (holder.__frondsightKept ??= { answers: new Map(), size: 0 });

function drop(key: string, only?: Kept) {
  const { answers } = store(), there = answers.get(key);
  if (!there || (only && there !== only)) return;
  answers.delete(key);
  store().size -= there.text?.length ?? 0;
}

/**
 * The answer to `what` about a site, at most so many seconds old. `what` names everything that the answer depends on, also who
 * is asking: a member may see more than somebody with a link. Whether they may ask at all is decided before this.
 * What comes out has been text in between, so a date is a text too. An error is told to all who wait for it and is not kept.
 * How long it is good for can depend on the answer.
 */
export async function kept<T>(siteId: string, what: string, good: number | ((answer: T) => number), work: () => Promise<T>): Promise<T> {
  const key = `${siteId}\n${what}`, there = store().answers.get(key);
  if (there?.work) return JSON.parse(await there.work);
  if (there && performance.now() < there.until) return JSON.parse(there.text!);
  drop(key);
  const mine: Kept = { until: 0 };
  // Others may wait for it by the time the first one has gone.
  mine.work = whileWaited(null, work).then(answer => JSON.stringify(answer ?? null));
  store().answers.set(key, mine);
  try {
    const text = await mine.work, seconds = typeof good === "number" ? good : good(JSON.parse(text));
    // Somebody may have changed the site in the meantime. Then this answer is only for those who asked before.
    if (store().answers.get(key) === mine) {
      if (text.length > ONE || seconds <= 0) drop(key, mine);
      else {
        Object.assign(mine, { text, until: performance.now() + seconds * 1_000, work: undefined });
        store().size += text.length;
        for (const [oldest, { work }] of store().answers) { if (store().size <= ALL) break; if (!work && oldest !== key) drop(oldest); }
      }
    }
    return JSON.parse(text);
  } catch (error) { drop(key, mine); throw error; }
}

/** After a change of a site nothing that was worked out before may be seen again, and when it goes, nothing stays. */
export function forgetKept(siteId: string) { for (const key of [...store().answers.keys()]) if (key.startsWith(`${siteId}\n`)) drop(key); }
