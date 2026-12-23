import { sendDue } from "../alerts/due.ts";
import { notify } from "../alerts/notify.ts";
import { publicUrl } from "../core/env.ts";
import type { Chore } from "./types.ts";

/** Messages to chats, programs and phones, and whatever of them has to be tried again. A new one asks for its turn at once. */
export const messages: Chore = {
  id: "messages", sites: null, everyMinutes: 1, outside: true,
  async run(_, { signal }) {
    const more = await sendDue(async (site, key, { subject, lines, go }) => {
      try { await notify(site, { subject, intro: lines.join(" "), lines: [], ...(publicUrl() ? { link: { label: "Open the settings", url: publicUrl() + go } } : {}) }); }
      catch (error) { console.error(`[frondsight] nobody of ${site.id} heard about "${key}":`, (error as Error).message); }
    }, signal);
    return more ? { again: 0 } : {};
  },
};
