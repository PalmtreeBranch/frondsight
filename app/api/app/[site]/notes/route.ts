import { isoDate } from "@/lib/query/range.ts";
import { ordinary, unusual } from "@/lib/query/unusual.ts";
import { brought } from "@/lib/notes/brought.ts";
import { postBehind } from "@/lib/notes/post.ts";
import { listNotes, noteById } from "@/lib/notes/store.ts";
import { memberView } from "@/lib/share/view.ts";
import { forMember } from "../../access.ts";

/** A day that a note can have. Whoever types another one into the address gets the nearest. */
function dayOf(value: string | null, today: string): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) !== value) return today;
  const last = new Date(Date.parse(`${today}T00:00:00Z`) + 364 * 86_400_000).toISOString().slice(0, 10);
  return value < "2000-01-01" ? "2000-01-01" : value > last ? last : value;
}

/** What happened from one day to another, for the box that a mark on a chart opens. With `note`, what stands behind a single one and what it brought. */
export const GET = (request: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async (site, member) => {
  const { searchParams } = new URL(request.url), viewer = memberView(member.role, member.all), id = searchParams.get("note");
  if (id !== null) {
    const note = await noteById(site, Number(id), viewer);
    if (!note) return Response.json({ error: "This note is not there any more." }, { status: 404 });
    const behind = await postBehind(site, note);
    return { behind, brought: behind.state === "gone" ? null : await brought(site, note, viewer) };
  }
  const today = isoDate(new Date(), site.timezone), given = [searchParams.get("from"), searchParams.get("to")].map(value => dayOf(value, today)), [from, to] = given[0] <= given[1] ? given : [given[1], given[0]];
  const [{ notes, next }, strange] = await Promise.all([listNotes(site, { from, to, limit: 50 }, viewer), from === to && from <= today ? unusual(site, from) : null]);
  return { notes, more: next !== null, unusual: strange?.text ?? null, ordinary: strange && ordinary(strange) };
}, { reader: request, guests: true });
