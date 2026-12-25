import { json } from "@/lib/api/http.ts";
import { deleteSegment } from "@/lib/segments.ts";
import { forMember } from "../../../access.ts";

/** Deletes a saved filter segment. Requires `manage` right (admin or editor). */
export const DELETE = (_request: Request, { params }: { params: Promise<{ site: string; id: string }> }) =>
  forMember(
    params.then(({ site }) => ({ site })),
    async site => {
      const { id } = await params;
      const deleted = await deleteSegment(site.id, id);
      return deleted ? json({ ok: true }) : json({ error: "Segment not found." }, 404);
    },
    { right: "manage" },
  );
