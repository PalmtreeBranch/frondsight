import { json, preflight } from "@/lib/api/http.ts";
import { forProgram } from "@/lib/api/run.ts";
import { everyReport, scopeOf } from "@/lib/reports/all.ts";
import { lacks, wants } from "@/lib/reports/rights.ts";

/** Every report there is, for any key. `open` says whether this one may ask for it, `scope` whether it is about one site or about the workspace, where no site is named. */
export const GET = (request: Request) => forProgram(request, async ({ rights }) => json(everyReport().map(({ name, title, description, input, ...rest }) => ({ name, title, description, scope: scopeOf(rest), needs: wants(name), open: !lacks(name, rights), settings: input.properties, ...(input.required ? { required: input.required } : {}) }))));
export const OPTIONS = preflight;
