import { json, noKey } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { isBusy } from "@/lib/core/gate.ts";
import { whileWaited } from "@/lib/core/waits.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { publicMessage } from "@/lib/reports/mcp.ts";
import { reportByName, reports } from "@/lib/reports/registry.ts";
import { lockedText, standing } from "@/lib/workspace/standing.ts";

export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const site = await siteForKey(request.headers, "read");
  if (!site) return noKey("read", request);
  if (!limits.reports.allow(limitKey(site))) return json({ error: "Too many requests." }, 429, { "retry-after": "10" });
  const now = await standing(site.workspace_id);
  if (!now.reports) return json({ error: lockedText(now) }, 402);
  const report = reportByName((await params).name);
  if (!report) return json({ error: "There is no such report.", reports: reports.map(({ name, description, input }) => ({ name, description, settings: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  // Without a prototype, so that filter.__proto__ is a name like any other, and refused like any other that does not exist.
  const { searchParams } = new URL(request.url), args: Record<string, any> = {}, filters: Record<string, string[]> = Object.create(null);
  for (const [key, value] of searchParams) if (!key.startsWith("filter.")) args[key] = value; else filters[key.slice(7)] = searchParams.getAll(key);
  if (Object.keys(filters).length) args.filters = filters;
  try { return json(await whileWaited(request.signal, () => report.run(site, args))); } catch (error) { return isBusy(error) ? json({ error: error.message }, 503, { "retry-after": "5" }) : json({ error: publicMessage(error) }, 400); }
}
