import { tellWhatHappened } from "../alerts/happen.ts";
import type { Chore } from "./types.ts";

/** Whatever has just happened and somebody wants to hear about. It only writes the messages down, and `messages` sends them. */
export const alerts: Chore = {
  id: "alerts", sites: null, everyMinutes: 1 / 6,
  async run(_, { signal }) { if (await tellWhatHappened(signal)) return { again: 0 }; },
};
