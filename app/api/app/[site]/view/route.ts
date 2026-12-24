import { json, parse, readBody } from "@/lib/api/http.ts";
import { keepView } from "@/lib/remember.ts";
import { forMember } from "../../access.ts";

/** Keeps for whoever asks how they left this site. It is their own and nobody else's, so everybody who may look may do this. */
export const POST = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const change = parse(await readBody(request, 4_000) ?? "");
  return change && typeof change === "object" ? json({ kept: await keepView(member.id, site.id, change) }) : json({ error: "Send what to keep." }, 400);
});
