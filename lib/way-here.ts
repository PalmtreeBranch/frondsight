import { date } from "./format.ts";

/** What the credit of an account stands on, in one sentence. `first` is when its first visit or lead was, as far as it is still kept, and `born` when it signed up. */
export function creditWords(by: string | null, { first, seen, born, timezone }: { first: Date | null; seen: Date | null; born: Date | null; timezone: string }): string {
  const gone = "Came with a visit that is older than what this site keeps.", on = (what: string, at: Date | null) => (at ? `Came with the ${what} of ${date(at, timezone)}.` : gone);
  switch (by) {
    case "visit": return on("visit", first);
    case "lead": return on("lead", first);
    case "day": return "Credited by an earlier visit that day from the same browser and network. That can have been somebody else in the same office.";
    case "api": return "Your server said so when it sent this account.";
    case "sync": return "Read from your database.";
    case "import": return `Brought along from another tool${seen ? `, which first saw it on ${date(seen, timezone)}` : ""}.`;
    default: return !first ? "Its source is unknown. No visit was linked to this account." : born ? "Its source is unknown. This account is older than its first visit here." : "Its source is unknown. Nobody said when this account signed up, so it may be older than its first visit here.";
  }
}
