import { forKey, json, noRight } from "@/lib/api/http.ts";
import { limitKey, limits } from "@/lib/ingest/ratelimit.ts";
import { answerTo } from "@/lib/reports/asked.ts";
import { reportByName, reports } from "@/lib/reports/registry.ts";
import { lacks } from "@/lib/reports/rights.ts";
import { lockedText, standing } from "@/lib/workspace/standing.ts";

export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const door = await forKey(request, "read"); if (door instanceof Response) return door;
  const { site, opened } = door;
  if (!limits.reports.allow(limitKey(site))) return json({ error: "Too many requests." }, 429, { "retry-after": "10" });
  const now = await standing(site.workspace_id);
  if (!now.reports) return json({ error: lockedText(now) }, 402);
  const report = reportByName((await params).name);
  if (!report) return json({ error: "There is no such report.", reports: reports.map(({ name, description, input }) => ({ name, description, settings: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  const missing = lacks(report.name, opened.rights);
  if (missing) return json({ error: noRight(opened, missing), code: "no_right" }, 403);
  const settings = new URL(request.url).searchParams; settings.delete("site");
  return answerTo(report, site, settings, request.signal, opened.rights);
}
