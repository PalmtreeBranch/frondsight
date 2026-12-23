import type { MarkKind } from "@/components/app/series-math.ts";
import type { NoteKind } from "@/lib/notes/types.ts";

/** Which mark a kind of note has on a chart. */
export const MARK: Record<NoteKind, MarkKind> = { note: "note", release: "release", commit: "release", mention: "mention", source: "site" };
/** What the box and the page of notes ask for. */
export const REMOVE = { title: "Delete this note?", text: "It goes from every chart.", confirm: "Delete", done: "The note is deleted" };
