import { choicesFor } from "@/lib/alerts/choices.ts";
import { previewRule } from "@/lib/alerts/preview.ts";
import { parseRule } from "@/lib/alerts/rules.ts";
import { json, parse, readBody } from "@/lib/api/http.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { forMember } from "../../access.ts";

/** What an alert would do that is still being written: how often, and what its message looks like. */
export const POST = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  if (!limits.preview.allow(member.id)) return json({ error: "That is a lot of changes at once. The preview comes back in a moment." }, 429);
  const input = parse(await readBody(request, 20_000) ?? "") ?? {};
  let rule: ReturnType<typeof parseRule>;
  try { rule = parseRule(input); } catch (error) { return json({ error: (error as Error).message }, 400); }
  return previewRule(site, rule, input);
});
/** Countries, sources and plans to choose from. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, site => choicesFor(site.id));
