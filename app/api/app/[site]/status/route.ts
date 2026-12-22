import { one } from "@/lib/core/db.ts";
import { forMember } from "../../access.ts";
/** Tells the install page when the first event has arrived. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site =>
  one("select exists (select 1 from frondsight.events where site_id = $1) as events, exists (select 1 from frondsight.events where site_id = $1 and source = 'browser') as browser", [site.id]));
