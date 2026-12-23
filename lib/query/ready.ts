import { CHANNELS } from "../ingest/channel.ts";
import type { Filters } from "./filters.ts";

/** Filters that one press sets, on top of the menu. A site is offered those that it has something for, see `readyFor` in `values.ts`. */
export interface Ready { id: string; label: string; filters: Filters }
export const READY: Ready[] = [
  { id: "customers", label: "Customers", filters: { reached: "paid" } },
  { id: "signed-up", label: "Signed up", filters: { reached: "signed_up" } },
  { id: "ads", label: "From ads", filters: { channel: CHANNELS.filter(name => /^(Paid |Display$)/.test(name)) } },
  { id: "assistants", label: "From AI assistants", filters: { channel: "AI assistants" } },
  { id: "phone", label: "On a phone", filters: { device: "Mobile" } },
];
