import type { Site } from "../core/sites.ts";
import { titleOf } from "../notes/links.ts";
import { mayRead, momentOf, namesOf } from "../notes/store.ts";
import type { NoteKind } from "../notes/types.ts";
import type { Viewer } from "../share/view.ts";
import { ask } from "./ask.ts";
import { isoDate, slotAt, slotsOf, type Range } from "./range.ts";

/** What stands under one bar or point of a chart. */
export interface Mark {
  /** The number of the point, from 0 on. */ point: number; /** Where it begins, in local time as YYYY-MM-DDTHH:MM. */ at: string;
  /** The kind that says most among them, for the shape. */ kind: NoteKind; count: number; /** How many there are of each kind. */ kinds: Partial<Record<NoteKind, number>>;
  /** What the only one says, or "1 release, 3 commits". */ title: string; /** The first three of them in words. */ lines: string[];
  /** The first and the last day of the point, for the list that opens. */ from: string; to: string;
}
/** What somebody here wrote or built says more about a chart than what a robot counted. */
const FIRST: readonly NoteKind[] = ["note", "release", "mention", "source", "commit"];

/**
 * The notes of a period, counted together for each point of its chart, whatever that stands for: an hour, a day, a week or a
 * month. One about a whole day stands at the first point of that day. Hidden ones and those still to come are left out, and
 * whoever has only a link to the page sees nothing that others wrote. What the filters say does not matter to a note.
 */
export async function marks(site: Site, range: Pick<Range, "from" | "to" | "bucket">, viewer: Pick<Viewer, "kind">): Promise<Mark[]> {
  const slots = slotsOf(range, site.timezone), dayOf = (at: number) => isoDate(new Date(at), site.timezone), moment = momentOf("$6");
  if (!slots.length) return [];
  // The first week or month of a chart can begin before its period does.
  const first = range.from.getTime(), last = range.to.getTime() - 1;
  const rows = await ask<{ kind: NoteKind; body: string; link: string | null; at: number }>(site.id,
    `select n.kind, n.body, n.link, (extract(epoch from ${moment}) * 1000)::float8 as at from frondsight.notes n
     where n.site_id = $1 and not n.hidden and ${mayRead(viewer)} and (n.at >= $2 and n.at < $3 or n.day between $4::date and $5::date) order by ${moment}, n.id`, [site.id, range.from, range.to, dayOf(first), dayOf(last), site.timezone]);
  const found = new Map<number, typeof rows>();
  for (const row of rows) { const slot = Math.max(0, slotAt(slots, row.at)), there = found.get(slot); if (there) there.push(row); else found.set(slot, [row]); }
  return [...found].sort(([a], [b]) => a - b).map(([slot, notes]) => {
    const kinds: Partial<Record<NoteKind, number>> = {};
    for (const { kind } of notes) kinds[kind] = (kinds[kind] ?? 0) + 1;
    return {
      point: slot, at: slots[slot].at, kind: FIRST.find(kind => kinds[kind])!, count: notes.length, kinds, title: notes.length === 1 ? titleOf({ ...notes[0], text: notes[0].body }) : namesOf(kinds), lines: notes.slice(0, 3).map(note => titleOf({ ...note, text: note.body })),
      from: dayOf(Math.max(first, slots[slot].start)), to: dayOf(slot + 1 < slots.length ? slots[slot + 1].start - 1 : last),
    };
  });
}
