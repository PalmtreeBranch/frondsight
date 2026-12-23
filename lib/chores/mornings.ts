import { nextMorning, sendMornings } from "../alerts/morning.ts";
import type { Chore } from "./types.ts";

/** The numbers of the day before, for whoever wants them every morning. A new or changed one asks for its turn at once. */
export const mornings: Chore = {
  id: "mornings", sites: null, everyMinutes: 15, outside: true,
  async run(_, { signal, now }) { return { again: (await sendMornings(signal, now)) ? 0 : await nextMorning() }; },
};
