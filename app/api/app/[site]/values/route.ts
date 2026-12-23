import { json } from "@/lib/api/http.ts";
import { placesTold } from "@/lib/places/told.ts";
import { FILTER_KEYS, NO_RIGHT, propOf, type FilterKey } from "@/lib/query/filters.ts";
import { propNames, valuesOf } from "@/lib/query/values.ts";
import { memberView } from "@/lib/share/view.ts";
import { forMember } from "../../access.ts";

/** What the menu of filters offers: with `by` the values of a field, and without it which properties accounts have. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const by = (new URL(request.url).searchParams.get("by") ?? "").slice(0, 120), viewer = memberView(member.role), prop = propOf(by);
  if (!by) return { props: await propNames(site, viewer) };
  if (prop === null ? !(FILTER_KEYS as string[]).includes(by) : !prop) return json({ error: "There is no such filter." }, 400);
  if (prop !== null && !viewer.accounts) return json({ error: NO_RIGHT }, 403);
  const [values, places] = await Promise.all([valuesOf(site, viewer, by as FilterKey), placesTold([by])]);
  return places ? { ...values, places } : values;
});
