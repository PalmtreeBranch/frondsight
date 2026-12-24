import { json } from "../api/http.ts";
import type { Right } from "../auth/roles.ts";
import { isBusy } from "../core/gate.ts";
import type { Site } from "../core/sites.ts";
import { whileWaited } from "../core/waits.ts";
import { isLost } from "../ingest/lines.ts";
import { isOurs, publicMessage } from "./mcp.ts";
import type { Report } from "./registry.ts";
import { reportFor } from "./rights.ts";

/**
 * The settings of a report as they stand in an address, where everything is text and every filter is a setting of its own:
 * `filter.channel=Email`. Written twice, a filter takes either value. Yes and no become what a report expects them to be.
 */
export function askedIn(search: URLSearchParams, report: Report): Record<string, unknown> {
  const settings = new Map<string, unknown>(), filters = new Map<string, string[]>(), known = report.input.properties as Record<string, { type?: string }>;
  for (const [name, value] of search) {
    if (name.startsWith("filter.")) { filters.set(name.slice(7), search.getAll(name)); continue; }
    const yes = Object.hasOwn(known, name) && known[name].type === "boolean"; if (yes && !["true", "1", "false", "0", ""].includes(value)) throw new Error(`${name} must be true or false.`);
    settings.set(name, yes ? value === "true" || value === "1" : value);
  }
  if (filters.size) settings.set("filters", Object.fromEntries(filters));
  return Object.fromEntries(settings);
}

/** What a program gets for it, whoever asks: the numbers, or what was wrong with the settings. When it went wrong on this side the status says so, and the same question can be asked again. When `signal` ends, nobody waits for it any more, and it is given up. */
export async function answerTo(report: Report, site: Site, search: URLSearchParams, signal: AbortSignal, rights: readonly Right[]): Promise<Response> {
  try { return json(await whileWaited(signal, () => reportFor(report, site, askedIn(search, report), rights))); } catch (error) {
    // Nobody reads this answer.
    if (signal.aborted) return new Response(null, { status: 499 });
    const body = { error: publicMessage(error) };
    return isBusy(error) || isLost(error) ? json(body, 503, { "retry-after": "5" }) : json(body, isOurs(error) ? 400 : 500);
  }
}
