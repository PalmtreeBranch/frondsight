import { segmentsOf, usedBy } from "@/lib/segments.ts";
import { forMember } from "../../access.ts";

/** Every segment of the site with its filters, and what else goes by it, for the window in which they are kept in order. */
export const GET = (_request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site => ({ segments: await Promise.all((await segmentsOf(site.id)).map(async item => ({ ...item, uses: await usedBy(site.id, item.id) }))) }), { guests: true });
