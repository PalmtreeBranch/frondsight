import { json, noKey } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { answerTo } from "@/lib/reports/asked.ts";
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
  return answerTo(report, site, new URL(request.url).searchParams, request.signal);
}
