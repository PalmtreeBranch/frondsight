import { json } from "@/lib/api/http.ts";
import { one } from "@/lib/core/db.ts";
import { forMember } from "../../access.ts";

/** The picture of a site, which came from its own website. Its address changes with it, so a browser asks once a day at most. Whatever is in it, a browser takes it for a picture and runs nothing. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site => {
  const icon = await one<{ type: string; body: Buffer<ArrayBuffer> }>("select type, body from frondsight.site_icons where site_id = $1 and type is not null", [site.id]);
  if (!icon) return json({ error: "This site has no picture." }, 404);
  return new Response(icon.body, { headers: { "content-type": icon.type, "content-length": String(icon.body.length), "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cache-control": "private, max-age=86400" } });
}, { locked: "fine", free: true });
