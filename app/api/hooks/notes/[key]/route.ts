import { inLine } from "@/lib/ingest/lines.ts";
import { answerHook } from "@/lib/notes/hook.ts";

/** Links and notes from a tool that can send no header, so the address holds the key. */
export const POST = async (request: Request, { params }: { params: Promise<{ key: string }> }) => answerHook("posts", (await params).key, request, { through: (site, work) => inLine("short", site, work) });
