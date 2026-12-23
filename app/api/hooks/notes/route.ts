import { inLine } from "@/lib/ingest/lines.ts";
import { answerHook } from "@/lib/notes/hook.ts";

/** The same for a tool that can send a header: the key stands in "Authorization: Bearer". */
export const POST = (request: Request) => answerHook("posts", "", request, { through: (site, work) => inLine("short", site, work) });
