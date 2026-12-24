import { json, preflight } from "@/lib/api/http.ts";
import { forProgram } from "@/lib/api/run.ts";
import { askedIn } from "@/lib/reports/asked.ts";
import { placeOf, placeReport, placeReportBy } from "@/lib/reports/manage.ts";

/** The sites that a key opens, the same as the report list_sites. */
export const GET = (request: Request) => forProgram(request, async opened => json(await placeReport(placeReportBy("list_sites")!, await placeOf(opened), askedIn(new URL(request.url).searchParams))));
export const OPTIONS = preflight;
