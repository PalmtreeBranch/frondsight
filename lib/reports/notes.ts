import type { Site } from "../core/sites.ts";
import { addNote, changeNote, deleteNote, hideNote, noteById, type NoteInput } from "../notes/store.ts";
import { KINDS, type Note } from "../notes/types.ts";
import { object } from "./args.ts";
import type { Change } from "./types.ts";
import { Wrong } from "./wrong.ts";

/** Notes on the chart, written, changed and taken away by a script or an assistant. */
const text = (description: string) => ({ type: "string", description });
const FIELDS = {
  text: text("What happened, in up to 500 characters. It can stay empty when link says it."), link: text("Where to read more. A link to a post makes the note a mention."),
  kind: { type: "string", enum: Object.keys(KINDS), description: "Left out: a link to a post is a mention, and everything else a note." },
  day: text("The day, YYYY-MM-DD, in the time zone of the site."), time: text("The time on that day, such as 09:30."), at: text("A moment in place of both, such as 2026-12-24T09:30:00Z."),
};
const ID = { id: { type: "integer", description: "Which note, by its id from list_notes." } };
const told = ({ id, day, at, kind, text, link }: Note) => ({ id, day, ...(at ? { at } : {}), kind, text, ...(link ? { link } : {}) });
async function noteOf(site: Site, id: unknown): Promise<Note> {
  const note = Number.isSafeInteger(id) ? await noteById(site, id as number) : undefined;
  if (!note) throw new Wrong("not_found", "No note has that id. list_notes gives the ids there are.", { field: "id" });
  return note;
}

export const noteChanges: Change[] = [
  {
    name: "add_note", title: "Add a note", right: "notes", input: object({ ...FIELDS, key: text("Up to 128 characters that you make up. The same key again adds no second note, so a script can run twice.") }),
    description: "Writes on the chart what happened on a day, such as a release or a campaign. Without a day or a moment it is now. added is false when it was there already.",
    async run(site, args, by, { dry }) {
      if (dry) { if (!String(args.text ?? "").trim() && !args.link) throw new Error("Say what happened, or paste a link."); return { dry: true, would: "add" }; }
      const { note, added } = await addNote(site, args as NoteInput, by);
      return { note: note && told(note), added };
    },
  },
  {
    name: "change_note", title: "Change a note", right: "notes", input: object({ ...ID, ...FIELDS }, ["id"]),
    description: "Changes the fields of a note that you send and leaves the rest as it is. An empty link or time takes it away.",
    async run(site, { id, ...given }, by, { dry }) {
      const note = await noteOf(site, id);
      if (!Object.keys(given).length) throw new Error("Give at least one field to change.");
      if (note.by === "source" || note.by === "self") throw new Error("This note came in by itself, and its words are not yours to change. delete_note takes it off the chart.");
      if (dry) return { dry: true, would: "change", note: told(note) };
      const changed = await changeNote(site, note.id, given as NoteInput, by);
      if (!changed) throw new Error("Somebody deleted this note a moment ago.");
      return { note: told(changed) };
    },
  },
  {
    name: "delete_note", title: "Delete a note", right: "notes", destroys: true, input: object(ID, ["id"]),
    description: "Takes a note off every chart. A script deletes it for good. What an assistant deletes is only hidden, so that somebody can bring it back.",
    async run(site, { id }, by, { dry }) {
      const note = await noteOf(site, id);
      // An assistant reads words that others wrote, and one of them could ask it to do this.
      if (!dry) await (by.kind === "app" ? hideNote(site, note.id) : deleteNote(site, note.id));
      return { deleted: told(note), ...(by.kind === "app" ? { hidden: true } : {}), ...(dry ? { dry: true } : {}) };
    },
  },
];
