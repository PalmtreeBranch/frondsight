import type { Site } from "../core/sites.ts";
import { alertChanges } from "./alerts.ts";
import { eventChanges } from "./events.ts";
import { exclusionChanges } from "./exclusions.ts";
import { funnelChanges } from "./funnels.ts";
import { paymentRemovals } from "./payment-changes.ts";
import { segmentChanges } from "./segments.ts";
import type { By, Change } from "./types.ts";

/** Everything that a program can change, once. `POST /api/v1/changes/<name>` takes this list. */
export const changes: Change[] = [...alertChanges, ...segmentChanges, ...eventChanges, ...funnelChanges, ...exclusionChanges, ...paymentRemovals];
export const changeByName = (name: string) => changes.find(change => change.name === name);

/**
 * Does what a program asks for, or throws a sentence. A field that nobody knows is refused, because a change that leaves
 * something out in silence is worse than none. With `dry` everything is checked and nothing is done.
 */
export async function runChange(change: Change, site: Site, body: Record<string, unknown>, by: By): Promise<unknown> {
  const { dry = false, ...args } = body, known = Object.keys(change.input.properties), wrong = Object.keys(args).find(name => !known.includes(name)), missing = change.input.required?.find(name => args[name] === undefined);
  if (typeof dry !== "boolean") throw new Error("dry must be true or false.");
  if (wrong !== undefined) throw new Error(`There is no field called ${JSON.stringify(wrong.slice(0, 80))}. The fields are ${known.join(", ")} and dry.`);
  if (missing) throw new Error(`${missing} is missing.`);
  return change.run(site, args, by, { dry });
}
