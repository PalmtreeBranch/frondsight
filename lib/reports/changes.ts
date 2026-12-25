import { alertChanges } from "./alerts.ts";
import { botChanges } from "./bots.ts";
import { eventChanges } from "./events.ts";
import { exclusionChanges } from "./exclusions.ts";
import { funnelChanges } from "./funnels.ts";
import { noteChanges } from "./notes.ts";
import { paymentRemovals } from "./payment-changes.ts";
import { paymentChanges } from "./payments.ts";
import { segmentChanges } from "./segments.ts";
import { shareChanges } from "./shares.ts";
import { siteChanges } from "./sites.ts";
import type { Right } from "../auth/roles.ts";
import type { By, Change, How } from "./types.ts";
import { didYouMean, quoted, Wrong } from "./wrong.ts";

/** Everything that a program can change, once. `POST /api/v1/changes/<name>` takes this list. */
export const changes: Change[] = [...alertChanges, ...segmentChanges, ...eventChanges, ...funnelChanges, ...noteChanges, ...siteChanges, ...exclusionChanges, ...paymentRemovals, ...paymentChanges, ...botChanges, ...shareChanges];
/** What there was when keys had no rights yet. A key for sending from then goes on doing it. */
export const BEFORE: readonly Change[] = [...alertChanges, ...segmentChanges, ...eventChanges, ...funnelChanges];
export const changeByName = (name: string) => changes.find(change => change.name === name);

/**
 * Does what a program asks for, or throws a sentence. A field that nobody knows is refused, because a change that leaves
 * something out in silence is worse than none. With `dry` everything is checked and nothing is done. `rights` is what whoever asks
 * may do, for a change that needs more than its own right for some of what it does.
 */
export async function runChange<T>(change: Pick<Change, "input"> & { run(about: T, args: Record<string, unknown>, by: By, how: How): Promise<unknown> }, about: T, body: Record<string, unknown>, by: By, rights: readonly Right[] = []): Promise<unknown> {
  const { dry = false, ...args } = body, known = Object.keys(change.input.properties), wrong = Object.keys(args).find(name => !known.includes(name)), missing = change.input.required?.find(name => args[name] === undefined);
  if (typeof dry !== "boolean") throw new Wrong("wrong_value", "dry must be true or false.", { field: "dry" });
  if (wrong !== undefined) throw new Wrong("unknown_argument", `There is no field called ${quoted(wrong)}.${didYouMean(wrong, known)} The fields are ${known.join(", ")} and dry.`, { field: wrong.slice(0, 80), known: [...known, "dry"] });
  if (missing) throw new Wrong("missing", `${missing} is missing.`, { field: missing });
  return change.run(about, args, by, { dry, may: right => rights.includes(right) });
}
