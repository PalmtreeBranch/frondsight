import type { Tally } from "@/lib/alerts/save.ts";
import { OTHERS, type Message } from "@/lib/alerts/sent.ts";
import { atTime } from "@/lib/alerts/words.ts";
import { can, type Role } from "@/lib/auth/roles.ts";
import type { Site } from "@/lib/core/sites.ts";
import { dateTime, several } from "@/lib/format.ts";
import type { SentRow } from "./alert-sent";

/** What was sent, as the list shows it. Who gets messages, and why one did not arrive, is for those who can change it. */
export const sentRows = (site: Site, role: Role, messages: Message[]): SentRow[] => messages.map(({ key, at, kind, rule, account, held, words, places }) => {
  const all = can(role, "manage"), name = rule?.name ?? OTHERS[kind] ?? "Message";
  return {
    key, when: dateTime(at, site.timezone), subject: words?.subject ?? (account ? `${name}: ${account}` : name), from: { name, ...(rule?.id ? { href: `/${site.id}/alerts/${rule.id}` } : {}) }, held,
    ...(words ? { words: { body: words.body, lines: words.lines, ...(words.footer ? { footer: words.footer } : {}), href: words.path } } : {}),
    places: places.map(place => ({ id: place.id, name: all ? place.name : place.sort, state: place.state, when: place.at ? dateTime(place.at, site.timezone) : "", why: all ? place.why : null, again: place.again })),
  };
});
export const tallyText = (site: Site, tally?: Tally) => (tally?.last ? `Sent ${several(tally.sent, "message")} in the last 30 days, the last one ${atTime(tally.last, site.timezone)}.` : "Nothing sent in the last 30 days.");
