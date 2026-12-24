import { memberView } from "@/lib/share/view.ts";
import { accountText, visitText } from "@/lib/query/as-text.ts";
import { accountWay } from "@/lib/query/timeline.ts";
import { dayIn } from "@/lib/way.ts";
import { forMember } from "../../access.ts";

const asText = (text: string | null) => new Response(text ?? JSON.stringify({ error: "This is not here any more. It was erased, or it is older than what this site keeps." }), { status: text === null ? 404 : 200, headers: { "content-type": text === null ? "application/json" : "text/plain; charset=utf-8", "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
/** What an account did from one step on, or all that an account or a visit did as Markdown. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const query = new URL(request.url).searchParams, after = Number(query.get("after")), account = query.get("account") ?? "", visit = query.get("visit"), asked = { user: query.get("user"), day: dayIn(query.get("day")) };
  if (visit !== null) return asText(await visitText(site, memberView(member.role, member.all), visit));
  if (query.get("text")) return asText(await accountText(site, account, asked));
  return accountWay(site, account, { ...asked, after: Number.isSafeInteger(after) && after > 0 ? after : undefined, oldest: query.get("order") === "oldest", hidePages: query.get("pages") === "hide" });
}, { reader: request, guests: true });
