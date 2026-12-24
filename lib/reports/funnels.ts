import { isUuid } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { addFunnel, changeFunnel, deleteFunnel, orderFunnels, switchFunnel, type SavedFunnel } from "../funnels.ts";
import { getFunnel, MAX_STEPS } from "../query/funnels.ts";
import { PER_SITE } from "../workspace/caps.ts";
import { object } from "./args.ts";
import type { Change } from "./types.ts";
import { Wrong } from "./wrong.ts";

const OPS = ["is", "is_not", "contains", "gt", "lt", "exists", "not_exists"];
/** A step as a question and a change take it. */
export const STEP = {
  type: "object", additionalProperties: false, properties: {
    event: { type: "string", description: 'The name of an event. "paid", "renewed" and "refunded" stand for every payment of that kind, whichever company sent it, and "trial_converted" for a trial that went on to pay.' },
    page: { type: "string", description: 'A path such as "/pricing". "/blog/*" is every page under it, and "/*" is any page.' },
    match: { type: "string", enum: ["is", "not", "has", "ends"], description: "How the page is compared: it is this one (default), any other one, one with this text in it, or one that ends with it." },
    host: { type: "string", description: 'Only on this host, such as "app.example.com".' },
    label: { type: "string" },
    absent: { type: "boolean", description: "true for something that should not happen between the step before and the step after. As the last step it is reached when the time to finish is over. Never the first step, and only where the order matters." },
    filters: { type: "array", maxItems: 5, items: { type: "object", properties: { key: { type: "string" }, op: { type: "string", enum: OPS }, value: { type: "string" } }, required: ["key", "op"], additionalProperties: false } },
  },
};
const id = { type: "string", description: "Its id, from list_funnels." };
/** A saved funnel as an answer names it. */
export const plainFunnel = ({ id, name, entity, ordering, window_hours, steps, off_at }: Omit<SavedFunnel, "id"> & { id?: string }) => ({ ...(id ? { id } : {}), name, counts: entity, ordering, window_hours, steps, off: !!off_at });

/** The saved funnel of this site with that id. A strange id, one of another site and one that is gone are answered alike. */
async function theirs(site: Site, id: unknown): Promise<SavedFunnel> {
  const found = isUuid(id) ? await getFunnel(site.id, id) : undefined; if (!found) throw new Wrong("not_found", "No funnel has that id. list_funnels gives those there are.", { field: "id" }); return found;
}

/** What a program may do with saved funnels. The list of changes takes them from this file. */
export const funnelChanges: Change[] = [
  {
    name: "save_funnel", title: "Save a funnel", right: "manage",
    input: object({
      name: { type: "string", description: "1 to 80 characters. A new funnel needs a name that no other one has." }, steps: { type: "array", minItems: 2, maxItems: MAX_STEPS, items: STEP, description: 'First to last. Example: [{"page":"/pricing"},{"event":"signup_completed"}].' },
      counts: { type: "string", enum: ["account", "user", "visitor", "mixed"], description: "mixed follows a visitor into the account they create. Default account." }, window_hours: { type: "integer", minimum: 1, maximum: 8760, description: "The time to finish, from the first step. Default 720, which is 30 days." },
      ordering: { type: "string", enum: ["sequential", "any"], description: "Whether the order matters. Default sequential." }, id: { type: "string", description: "The id of a saved funnel, to change that one. What is left out stays as it is. Without an id it is a new one." },
    }),
    description: `Saves a funnel, or changes one. On a service, a site has room for ${PER_SITE.funnels} of them. A new one whose name is taken is refused with the id of the one that has it, so a script can run twice. Try the steps with run_funnel first.`,
    async run(site, args, _by, { dry }) {
      const was = args.id === undefined ? undefined : await theirs(site, args.id);
      if (was && [args.name, args.steps, args.counts, args.window_hours, args.ordering].every(value => value === undefined)) throw new Error("Give something to change. With the id alone, nothing changes.");
      if (args.ordering !== undefined && args.ordering !== "any" && args.ordering !== "sequential") throw new Error("ordering must be sequential or any.");
      const draft = { name: args.name ?? was?.name, entity: args.counts ?? was?.entity ?? "account", ordering: args.ordering ?? was?.ordering, window_hours: args.window_hours ?? was?.window_hours ?? 720, steps: args.steps ?? was?.steps };
      return { funnel: plainFunnel(was ? await changeFunnel(site, was.id, draft, dry) : { off_at: null, ...await addFunnel(site, draft, { dry, once: true }) }) };
    },
  },
  {
    name: "switch_funnel", title: "Switch a funnel off or on", right: "manage", input: object({ id, on: { type: "boolean", description: "false switches it off, true on again." } }, ["id", "on"]),
    description: "Takes a funnel out of the list of those that are worked out and out of the weekly message, or brings it back. Its steps and its place stay, and run_funnel still answers for it. The first one that is on is the main funnel.",
    async run(site, args, _by, { dry }) { return { funnel: plainFunnel(await switchFunnel(site, (await theirs(site, args.id)).id, args.on, dry)) }; },
  },
  {
    name: "order_funnels", title: "Order the funnels", right: "manage", input: object({ ids: { type: "array", items: { type: "string" }, description: "The ids, the first one first. Those that are left out come after them, in the order that they have." } }, ["ids"]),
    description: "Puts the saved funnels in an order. The first one that is on is the main funnel: the weekly message compares it, and its steps are signs for how likely an account is to pay.",
    async run(site, args, _by, { dry }) { return { ids: await orderFunnels(site, args.ids, dry) }; },
  },
  {
    name: "delete_funnel", title: "Delete a funnel", right: "manage", destroys: true, input: object({ id }, ["id"]),
    description: "Deletes a saved funnel. The events that it was made of stay, so the same funnel can be written again.",
    async run(site, args, _by, { dry }) { return { deleted: await deleteFunnel(site, (await theirs(site, args.id)).id, dry) }; },
  },
];
