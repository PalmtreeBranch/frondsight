import { withPayers } from "@/lib/payments/payer.ts";
import { accountTimeline } from "@/lib/query/accounts.ts";
import { forMember } from "../../access.ts";
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site => {
  const query = new URL(request.url).searchParams, before = Number(query.get("before"));
  return withPayers(site.id, await accountTimeline(site, query.get("account") ?? "", { before: Number.isSafeInteger(before) && before > 0 ? before : undefined, hidePages: query.get("pages") === "hide", limit: 100 }));
}, { reader: request });
