import { sendDue, nextDue } from "../alerts/due.ts";
import { raiseOff } from "../alerts/raise.ts";
import type { Chore } from "./types.ts";

/** Every message that waits in `sent`, and whatever of them has to be tried again. A new one asks for its turn at once. */
export const messages: Chore = {
  id: "messages", sites: null, everyMinutes: 1, outside: true,
  async run(_, { signal }) {
    const more = await sendDue(raiseOff, signal);
    return { again: more ? 0 : await nextDue() };
  },
};
