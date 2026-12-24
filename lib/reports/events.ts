import { COLORS } from "../colors.ts";
import { hiddenEvents, nameEvent, NOTE, TITLE, titles, type EventName } from "../event-names.ts";
import { eventTitle } from "../query/conditions.ts";
import { object } from "./args.ts";
import type { Change } from "./types.ts";

/** How an event is called and shown, for an answer about it. */
export async function calledIn(siteId: string): Promise<(name: string) => { name: string; title: string; hidden?: true }> {
  const [named, hidden] = await Promise.all([titles(siteId), hiddenEvents(siteId)]);
  return name => ({ name, title: eventTitle(name, named), ...(hidden.has(name) ? { hidden: true as const } : {}) });
}

const event = { type: "string", description: "The name that it is sent with, as list_events gives it." };
const plain = ({ name, title, note, color, hidden }: EventName) => ({ name, title, note, color, hidden });

/** What a program may change about how events are shown. The list of changes takes them from this file. */
export const eventChanges: Change[] = [
  {
    name: "name_event", title: "Name an event", right: "manage",
    input: object({
      event, title: { type: "string", description: `What people read instead of it, up to ${TITLE} characters. Empty takes it away.` }, note: { type: "string", description: `When it is sent or what it stands for, up to ${NOTE} characters. Empty takes it away.` },
      color: { type: "string", enum: ["", ...Object.keys(COLORS)], description: "The colour of its line in charts. Empty leaves the choice to FrondSight." },
    }, ["event"]),
    description: "Gives an event a name that everybody on the site reads in lists, charts, funnels and alerts, a note and a colour. What is left out stays as it is. The event is still sent, stored and asked for by its own name, so nothing that uses it has to change.",
    async run(site, { event, title, note, color }, _by, { dry }) {
      if (title === undefined && note === undefined && color === undefined) throw new Error("Give a title, a note or a color. Without any of them, nothing changes.");
      return { event: plain(await nameEvent(site, event, { title, note, color }, dry)) };
    },
  },
  {
    name: "hide_event", title: "Hide an event", right: "manage", input: object({ event, hidden: { type: "boolean", description: "Default true. false brings it back." } }, ["event"]),
    description: "Takes an event out of lists, menus, charts and suggestions, or brings it back. It is still counted, and funnels, alerts and filters that use it go on.",
    async run(site, { event, hidden = true }, _by, { dry }) { return { event: plain(await nameEvent(site, event, { hidden }, dry)) }; },
  },
];
