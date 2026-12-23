import { inLine } from "@/lib/ingest/lines.ts";
import { answerHook } from "@/lib/notes/hook.ts";

/** What GitHub, Gitea or Forgejo sends about a project: releases, commits and deployments become notes. */
export const POST = async (request: Request, { params }: { params: Promise<{ id: string }> }) => answerHook("github", (await params).id, request, { through: (site, work) => inLine("short", site, work) });
