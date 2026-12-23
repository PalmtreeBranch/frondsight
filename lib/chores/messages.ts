import { sendDue, nextDue } from "../alerts/due.ts";
import { raise } from "../alerts/raise.ts";
import type { Chore } from "./types.ts";

/** Every message that waits in `sent`, and whatever of them has to be tried again. A new one asks for its turn at once. */
export const messages: Chore = {
  id: "messages", sites: null, everyMinutes: 1, outside: true,
  async run(_, { signal }) {
    // Switched off, put right and switched off again is news every time, so the hour stands in the key.
    const more = await sendDue((site, key, { subject, lines, go }) => raise(site, "broken", { key: `${key} ${new Date().toISOString().slice(0, 13)}`, subject, lines, path: go }), signal);
    return { again: more ? 0 : await nextDue() };
  },
};
