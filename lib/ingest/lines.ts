import { json } from "../api/http.ts";
import { hosted } from "../core/env.ts";
import { Gate, isBusy } from "../core/gate.ts";
import type { Site } from "../core/sites.ts";

/** `short` is for what is stored in a moment, `long` for what can keep a connection for a while, such as a list of costs or erasing an account. */
const all = () => ({ short: new Gate({ each: 3, all: 6, line: 100, lineAll: 300, patience: 8_000 }), long: new Gate({ each: 1, all: 2, line: 20, lineAll: 60, patience: 8_000 }) });
// Pages and routes each have a copy of this file, and one of these lines counts for both.
const holder = globalThis as unknown as { __frondsightLines?: ReturnType<typeof all> };
const lines = (holder.__frondsightLines ??= all());

/**
 * What comes with a key or from Stripe goes through a line, so a customer who sends everything at once leaves connections to
 * the database for the page views of everybody else. A program sends again what it is told to send later, a browser does not.
 * Read the body as text before, and take it apart inside of `work`: 1 MB of text can become 21 MB of objects. A self-hosted
 * install has one customer and no line.
 */
export async function inLine(line: "short" | "long", site: Pick<Site, "workspace_id">, work: () => Promise<Response>): Promise<Response> {
  if (!hosted()) return work();
  try { return await lines[line].run(site.workspace_id, work); }
  catch (error) {
    if (!isBusy(error)) throw error;
    return json({ error: error.message }, 503, { "retry-after": "5" });
  }
}
