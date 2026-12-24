import { json, parse, readBody } from "@/lib/api/http.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { doneAfter, reachedStep } from "@/lib/query/funnel-insights.ts";
import { beyondText, beyondVisitors, parseShape, runFunnel, type FunnelShape } from "@/lib/query/funnels.ts";
import { periodOf } from "@/lib/query/period.ts";
import { forMember } from "../../access.ts";

/** The numbers of a funnel that is still being written, and what usually comes after its last step. */
export const POST = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  if (!limits.preview.allow(member.id)) return json({ error: "That is a lot of changes at once. The numbers come back in a moment." }, 429);
  const input = parse(await readBody(request, 20_000) ?? "");
  let funnel: FunnelShape;
  try { funnel = parseShape(input, 1); } catch (error) { return json({ error: (error as Error).message }, 400); }
  const range = await periodOf(site, input?.range ?? {}), [{ progress, segments: _, ...result }, beyond] = await Promise.all([runFunnel(site, funnel, range), beyondVisitors(site, funnel)]);
  return { ...result, beyond: beyond.map(({ step, money }) => ({ step, text: beyondText(money) })), next: funnel.steps.length < 12 ? await doneAfter(site, funnel, reachedStep(progress, funnel.steps.length - 1, false, funnel.steps)) : [] };
}, { reader: request });
