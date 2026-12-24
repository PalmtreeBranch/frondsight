import { forKey, json, noRight, preflight } from "@/lib/api/http.ts";
import { forProgram, lockedOut } from "@/lib/api/run.ts";
import { everyReport } from "@/lib/reports/all.ts";
import { answerTo, askedIn } from "@/lib/reports/asked.ts";
import { isHere, placeOf, placeReport, placeReportBy } from "@/lib/reports/manage.ts";
import { reportByName } from "@/lib/reports/registry.ts";
import { lacks } from "@/lib/reports/rights.ts";
import { didYouMean } from "@/lib/reports/wrong.ts";

/** One report, for a program. */
export const GET = (request: Request, { params }: { params: Promise<{ name: string }> }) => forProgram(request, async known => {
  const { name } = await params, whole = placeReportBy(name);
  // About the workspace and not about a site, so no site has to be named, and nothing of it is locked.
  if (whole && isHere(whole)) return json(await placeReport(whole, await placeOf(known), askedIn(new URL(request.url).searchParams)));
  const report = reportByName(name), all = everyReport(), names = all.map(({ name }) => name);
  // Which site it is about does not matter for a name that no report has.
  if (!report) return json({ error: `There is no such report.${didYouMean(name, names)}`, code: "unknown_name", known: names, reports: all.map(({ name, description, input }) => ({ name, description, settings: input.properties, ...(input.required ? { required: input.required } : {}) })) }, 404);
  const door = await forKey(request, "read", { known }); if (door instanceof Response) return door;
  const { site, opened } = door, locked = await lockedOut(site.workspace_id); if (locked) return locked;
  const missing = lacks(report.name, opened.rights);
  if (missing) return json({ error: noRight(opened, missing), code: "no_right" }, 403);
  const settings = new URL(request.url).searchParams; settings.delete("site");
  return answerTo(report, site, settings, request.signal, opened.rights);
});
export const OPTIONS = preflight;
