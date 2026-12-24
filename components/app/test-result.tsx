import { Alert } from "@/components/arc/alert/alert";
import type { Tried } from "@/lib/alerts/due.ts";

export const listed = (names: string[]) => new Intl.ListFormat("en-GB").format(names);

/** What came of sending something at once, place by place. */
export function TestResult({ sent, none = "The test did not arrive" }: { sent: Tried[]; /** What it is called when it arrived nowhere. */ none?: string }) {
  const arrived = sent.filter(one => one.ok), failed = sent.filter(one => !one.ok);
  return <Alert tone={failed.length ? (arrived.length ? "warning" : "danger") : "success"} title={arrived.length ? `Sent to ${listed(arrived.map(one => one.name))}` : none}>{failed.length > 0 && failed.map(one => <span key={one.name} style={{ display: "block" }}>{one.why?.startsWith(one.name) ? one.why : `${one.name}: ${one.why}`}</span>)}</Alert>;
}
