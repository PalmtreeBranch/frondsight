import { json, preflight } from "@/lib/api/http.ts";
import { forProgram } from "@/lib/api/run.ts";
import { everyChange } from "@/lib/reports/all.ts";

/** Everything that a program can change, for any key. `open` says whether this one may. */
export const GET = (request: Request) => forProgram(request, async ({ rights }) => json(everyChange().map(({ name, title, description, right, destroys = false, input }) => ({ name, title, description, needs: [right], open: rights.includes(right), destroys, fields: input.properties, ...(input.required ? { required: input.required } : {}) }))));
export const OPTIONS = preflight;
