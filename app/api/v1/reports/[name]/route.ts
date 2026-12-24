import { forKey, json, noRight, preflight } from "@/lib/api/http.ts";
import { forProgram, lockedOut } from "@/lib/api/run.ts";
import { answerTo } from "@/lib/reports/asked.ts";
import { reportByName, reports } from "@/lib/reports/registry.ts";
import { lacks } from "@/lib/reports/rights.ts";
import { didYouMean } from "@/lib/reports/wrong.ts";

/** One report, for a program. */
export const GET = (request: Request, { params }: { params: Promise<{ name: string }> }) => forProgram(request, async known => {
  const door = await forKey(request, "read", { known }); if (door instanceof Response) return door;
  const { site, opened } = door, locked = await lockedOut(site.workspace_id); if (locked) return locked;
  const { name } = await params, report = reportByName(name), names = reports.map(({ name }) => name);
  if (!report) return json({ error: `There is no such report.${didYouMean(name, names)}`, code: "unknown_name", known: names, reports: reports.map(({ name, description, input }) => ({ name, description, settings: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  const missing = lacks(report.name, opened.rights);
  if (missing) return json({ error: noRight(opened, missing), code: "no_right" }, 403);
  const settings = new URL(request.url).searchParams; settings.delete("site");
  return answerTo(report, site, settings, request.signal, opened.rights);
});
export const OPTIONS = preflight;
