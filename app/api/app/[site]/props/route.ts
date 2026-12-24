import { knownProps } from "@/lib/query/known.ts";
import { forMember } from "../../access.ts";
/** What the property filters offer to choose from. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, site => knownProps(site.id, (new URL(request.url).searchParams.get("event") ?? "").slice(0, 80)), { guests: true });
