import { json, noKey } from "@/lib/api/http.ts";
import { siteForKey } from "@/lib/auth/keys.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { publicMessage } from "@/lib/reports/mcp.ts";
import { reportByName, reports } from "@/lib/reports/registry.ts";

export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const site = await siteForKey(request.headers, "read");
  if (!site) return noKey("read", request);
  if (!limits.reports.allow(site.id)) return json({ error: "Too many requests." }, 429, { "retry-after": "10" });
  const report = reportByName((await params).name);
  if (!report) return json({ error: "There is no such report.", reports: reports.map(({ name, description, input }) => ({ name, description, settings: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  const { searchParams } = new URL(request.url), args: Record<string, any> = {}, filters: Record<string, string[]> = {};
  for (const [key, value] of searchParams) if (!key.startsWith("filter.")) args[key] = value; else filters[key.slice(7)] = searchParams.getAll(key);
  if (Object.keys(filters).length) args.filters = filters;
  try { return json(await report.run(site, args)); } catch (error) { return json({ error: publicMessage(error) }, 400); }
}
