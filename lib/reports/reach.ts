import type { Opened } from "../auth/keys.ts";
import type { Site } from "../core/sites.ts";
import { quoted, Wrong } from "./wrong.ts";

/** How far a key reaches, for what is about a workspace as a whole. */

/** What is for a key of every site. One for some sites would learn or do more than its list says. */
export function forEvery({ reach }: Opened, what: string): void { if (reach) throw new Wrong("no_right", `${what} is for a key that opens every site, and this one opens some.`); }
/** What the form checks in words about ticks and pages, said for a program. */
export function sitesIn(value: unknown, sites: Site[]): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || !value.length || value.some(one => typeof one !== "string")) throw new Wrong("wrong_value", "sites must be a list of at least one id of a site, or null for every site.", { field: "sites" });
  const strange = value.find(one => !sites.some(({ id }) => id === one));
  if (strange !== undefined) throw new Wrong("wrong_value", `There is no site with the id ${quoted(strange)}.`, { field: "sites", known: sites.slice(0, 100).map(({ id }) => id) });
  return value;
}
