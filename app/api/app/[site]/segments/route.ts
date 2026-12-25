import { json, parse, readBody } from "@/lib/api/http.ts";
import { createSegment, listSegments } from "@/lib/segments.ts";
import { forMember } from "../../access.ts";

/** Lists saved filter segments for a site. */
export const GET = (_request: Request, { params }: { params: Promise<{ site: string }> }) =>
  forMember(params, async site => ({ segments: await listSegments(site.id) }));

/** Saves a new filter segment for a site. Requires `manage` right (admin or editor). */
export const POST = (request: Request, { params }: { params: Promise<{ site: string }> }) =>
  forMember(
    params,
    async (site, member) => {
      const body = parse((await readBody(request, 16_384)) ?? "");
      if (!body || typeof body !== "object") return json({ error: "Send JSON with name and filters." }, 400);
      try {
        const segment = await createSegment(site.id, member.id, {
          name: (body as { name?: unknown }).name,
          filters: (body as { filters?: unknown }).filters,
        });
        return json({ segment }, 201);
      } catch (error) {
        return json({ error: (error as Error).message }, 400);
      }
    },
    { right: "manage" },
  );
