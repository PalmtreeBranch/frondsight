import { json, parse, readBody } from "@/lib/api/http.ts";
import { leave } from "@/lib/core/waits.ts";
import { forMember } from "../../access.ts";

/** Whoever asks has gone on before one of their own pages was there. Nobody can end what somebody else waits for. */
export const POST = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const { address } = Object(parse(await readBody(request, 20_000) ?? ""));
  if (typeof address !== "string" || !URL.canParse(address, "http://app")) return json({ error: "Say which page it was." }, 400);
  leave(member.id, address);
  return new Response(null, { status: 204 });
}, { free: true, guests: true });
