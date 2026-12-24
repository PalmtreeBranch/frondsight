import { json } from "../api/http.ts";
import { Refused } from "../auth/keys.ts";
import type { Right } from "../auth/roles.ts";
import { isBusy } from "../core/gate.ts";
import type { Site } from "../core/sites.ts";
import { whileWaited } from "../core/waits.ts";
import { isLost } from "../ingest/lines.ts";
import { isTooMuch } from "../query/busy.ts";
import { isFilterName } from "../query/filters.ts";
import { isOurs, publicMessage } from "./mcp.ts";
import type { Report } from "./registry.ts";
import { reportFor } from "./rights.ts";
import { isWrong, Wrong } from "./wrong.ts";

/**
 * The settings of a report as they stand in an address, where everything is text and every filter is a setting of its own:
 * `filter.channel=Email`. Written twice, a filter takes either value. Whether a report knows them, it says itself.
 */
export function askedIn(search: URLSearchParams): Record<string, unknown> {
  const settings = new Map<string, unknown>(), filters = new Map<string, string[]>();
  for (const [name, value] of search) {
    if (name.startsWith("filter.")) { filters.set(name.slice(7), search.getAll(name)); continue; }
    // Two readers could each believe another one, and the numbers would not say which it was.
    if (settings.has(name)) throw new Wrong("twice", `${name.slice(0, 80)} is there twice. Only a filter can be, for several values${isFilterName(name) ? `, and that is written as filter.${name}=…` : ""}.`, { field: name.slice(0, 80) });
    settings.set(name, value);
  }
  if (filters.size && settings.has("filters")) throw new Wrong("twice", "Write the filters one by one, as in filter.channel=Email, or all of them as filters. Not both.", { field: "filters" });
  if (filters.size) settings.set("filters", Object.fromEntries(filters));
  return Object.fromEntries(settings);
}

/** What went wrong, for a program: a sentence, a word that never changes, and a status. What only the log should know stays there. */
export function refusal(error: unknown): Response {
  if (isWrong(error)) return json({ error: error.message, code: error.word, ...(error.field ? { field: error.field } : {}), ...(error.known ? { known: error.known } : {}) }, error.status);
  if (error instanceof Refused) return json({ error: error.message, code: error.code, ...(error.known ? { known: error.known } : {}) }, error.status);
  const said = { error: publicMessage(error) };
  if (isBusy(error) || isLost(error)) return json({ ...said, code: "busy" }, 503, { "retry-after": "5" });
  return isTooMuch(error) ? json({ ...said, code: "too_slow" }, 400) : isOurs(error) ? json({ ...said, code: "wrong_value" }, 400) : json({ ...said, code: "our_fault" }, 500);
}

/** What a program gets for it, whoever asks: the numbers, or what was wrong with the settings. When it went wrong on this side the status says so, and the same question can be asked again. When `signal` ends, nobody waits for it any more, and it is given up. */
export async function answerTo(report: Report, site: Site, search: URLSearchParams, signal: AbortSignal, rights: readonly Right[]): Promise<Response> {
  try { return json(await whileWaited(signal, () => reportFor(report, site, askedIn(search), rights))); } catch (error) {
    // Nobody reads this answer.
    return signal.aborted ? new Response(null, { status: 499 }) : refusal(error);
  }
}
