import { areAboutCustomers } from "../query/filters.ts";
import { addSegment, changeSegment, deleteSegment, segmentNamed, segmentsOf, type Segment } from "../segments.ts";
import { narrowBy, object } from "./args.ts";
import type { Change, Report } from "./types.ts";
import { quoted, Wrong } from "./wrong.ts";

const { filters } = narrowBy("money");
async function named(siteId: string, given: unknown): Promise<Segment> {
  const asked = String(given ?? ""), found = await segmentNamed(siteId, asked);
  if (!found) throw new Wrong("not_found", `There is no segment called ${quoted(asked)}. list_segments gives those there are.`, { field: "segment" });
  return found;
}

export const listSegments: Report & { everybody: string } = {
  name: "list_segments", title: "Segments", right: "read", input: object({}), everybody: "It lists the segments themselves. Give the name of one to another report as segment.",
  description: "The segments of the site: filters that somebody here gave a name, such as customers in the Nordic countries. Every report that takes filters also takes segment, with a name or an id from this list.",
  output: { segments: { type: "array", description: "Each with id, name and its filters, written as in the setting filters." }, leftOut: { type: "string", description: "Said when some are about customers and whoever asks may not see those." } },
  async run(site, _args, viewer) {
    const all = await segmentsOf(site.id), open = all.filter(item => viewer.accounts || !areAboutCustomers(item.filters)), left = all.length - open.length;
    return { segments: open, ...(left ? { leftOut: `${left} more ${left === 1 ? "is" : "are"} about customers, which nobody without the right to them may see.` } : {}) };
  },
};

/** What a program may change here. The list of changes takes them from this file. */
export const segmentChanges: Change[] = [
  {
    name: "save_segment", title: "Save a segment", right: "manage",
    input: object({ name: { type: "string", description: "1 to 60 characters. No two segments of a site have the same name." }, filters, segment: { type: "string", description: "The name or the id of one that is there, to give it this name or these filters. Left out: a new one." } }),
    description: "Gives filters a name, so that everybody who can open the site can choose them with one click, and every report takes them as segment. With segment it changes one that is there: name renames it, and filters take the place of those it has.",
    async run(site, args, by, { dry }) {
      const who = { accounts: true, member: by.kind === "member" ? by.id : null }, given = { name: args.name, filters: args.filters };
      if (!args.segment) return { segment: await addSegment(site, who, given, dry) };
      if (given.name === undefined && given.filters === undefined) throw new Error("Give a name or filters. Without either, nothing changes.");
      return { segment: await changeSegment(site, who, (await named(site.id, args.segment)).id, given, dry) };
    },
  },
  {
    name: "delete_segment", title: "Delete a segment", right: "manage", destroys: true, input: object({ segment: { type: "string", description: "Its name or its id, from list_segments." } }, ["segment"]),
    description: "Deletes a segment, for everybody who can open the site. No visit is lost. A page whose address still names it says so and shows everybody, and a report refuses it.",
    async run(site, args, _by, { dry }) {
      const { id, name } = await named(site.id, args.segment);
      if (!dry) await deleteSegment(site.id, id);
      return { deleted: { id, name } };
    },
  },
];
