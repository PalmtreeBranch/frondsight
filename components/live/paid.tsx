import { ui } from "@/components/app/ui";
import { clock, date, dateTime } from "@/lib/format.ts";
import type { PaidUntil } from "@/lib/payments/soon.ts";

/** How fresh the payments among the events are. Those from a provider come later than what a website sends. */
export function Paid({ paid: { at, first }, now, timezone }: { paid: PaidUntil; now: string; timezone: string }) {
  return <span className={ui.hint}>{first || !at ? "Earlier payments are still being read, and new ones come after them" : `Payments as of ${date(at, timezone) === date(now, timezone) ? clock(at, timezone) : dateTime(at, timezone)}`}</span>;
}
