import { json } from "../api/http.ts";
import { hosted } from "../core/env.ts";
import { Gate, isBusy } from "../core/gate.ts";
import type { Site } from "../core/sites.ts";

/**
 * The line for what comes with a key, with the numbers and the place of lib/ingest/lines.ts. As soon as that file is here, the
 * route takes `inLine` from there, and this one goes.
 */
const all = () => ({ short: new Gate({ each: 3, all: 6, line: 100, lineAll: 300, patience: 8_000 }), long: new Gate({ each: 1, all: 2, line: 20, lineAll: 60, patience: 8_000 }) });
const holder = globalThis as unknown as { __frondsightLines?: ReturnType<typeof all> };
export async function inLine(line: "short" | "long", site: Pick<Site, "workspace_id">, work: () => Promise<Response>): Promise<Response> {
  if (!hosted()) return work();
  try { return await (holder.__frondsightLines ??= all())[line].run(site.workspace_id, work); }
  catch (error) { if (!isBusy(error)) throw error; return json({ error: error.message }, 503, { "retry-after": "5" }); }
}
