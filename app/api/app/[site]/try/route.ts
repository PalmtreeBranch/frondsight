import { json, parse, readBody } from "@/lib/api/http.ts";
import { ROLES } from "@/lib/auth/roles.ts";
import { answerTo } from "@/lib/reports/asked.ts";
import { reportByName } from "@/lib/reports/registry.ts";
import { forMember } from "../../access.ts";

/** Asks a report for whoever reads about it in the documentation. A program whose key may do the same gets the same answer, word for word. */
export const POST = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, { role }) => {
  const text = await readBody(request, 40_000);
  if (text === null) return json({ error: "The settings are larger than 40 kB. Ask for less at once." }, 413);
  const { report: name, settings } = parse(text) ?? {}, report = typeof name === "string" ? reportByName(name) : undefined;
  if (!report) return json({ error: "There is no such report." }, 404);
  return answerTo(report, site, new URLSearchParams(typeof settings === "string" ? settings : ""), request.signal, ROLES[role].rights);
});
