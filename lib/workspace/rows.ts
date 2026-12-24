import type { Site } from "../core/sites.ts";
import { Busy } from "../core/gate.ts";
import { placesNamed } from "../places/credit.ts";
import { placeOf } from "../places/show.ts";
import { didYouMean, quoted, Wrong } from "../reports/wrong.ts";
import { CAME, isDay, pages, read, running, type File } from "./download.ts";

/**
 * Raw rows for a program that keeps a copy in a warehouse of its own, page by page. Every column is named here, so none gets out
 * by itself. Where somebody was is only told as far as a list of single visits tells it, and ids of clicks stay here.
 */
interface Rows extends File { /** Rows about single visits, which a site can have switched off. */ single?: true; /** Has a place in it. */ placed?: true }
const PLACE = "country region city";
export const ROWS: Record<string, Rows> = {
  visits: { title: "Visits", holds: "When each one was, where it came from, and what it saw first and last.", from: "sessions", by: ["started_at", "id"], at: "started_at", single: true, placed: true,
    columns: `id visitor_id user_id account_id started_at last_at pageviews custom_events entry_path exit_path ${CAME} campaign_id ${PLACE} device browser os hostname` },
  events: { title: "Events", holds: "Every page view and every event, with its properties.", by: ["ts", "id"], at: "ts", single: true,
    columns: "id ts received_at name source visitor_id session_id user_id account_id path hostname channel country device props revenue currency" },
  payments: { title: "Payments", holds: "What was paid and paid back. A refund is less than nothing.", from: "events", by: ["ts", "id"], at: "ts", only: "t.revenue is not null",
    columns: "id ts received_at name source user_id account_id channel revenue currency was was_currency dedupe_key" },
  accounts: { title: "Accounts", holds: "Your customers, what you sent about them, and where they came from.", by: ["id"], placed: true,
    columns: `id props created_at first_seen_at last_seen_at excluded ${CAME} landing_path campaign_id country region device browser os hostname score` },
  leads: { title: "Leads", holds: "Who asked for something, what became of it, and where they came from.", by: ["at", "id"], at: "at",
    columns: `id source at kind visitor_id session_id user_id account_id path status props ${CAME} landing_path campaign_id` },
  subscriptions: { title: "Subscriptions", holds: "What each one brings in a month, since when and until when.", by: ["id"],
    columns: "id source account_id customer_id plan status currency monthly started_at trial_ends_at canceled_at ends_at ended_at props" },
};
export interface RowsAsked { from?: string; to?: string; after?: string }
const KNOWN = ["from", "to", "after"];

/** What stands in an address, checked. */
export function rowsAsked(table: string, search: URLSearchParams): { file: Rows; from?: string; to?: string; after?: unknown[] } {
  const names = Object.keys(ROWS);
  if (!Object.hasOwn(ROWS, table)) throw new Wrong("unknown_name", `There are no rows called ${quoted(table)}.${didYouMean(table, names) || ` There are ${names.join(", ")}.`}`, { known: names });
  const file = ROWS[table], asked: RowsAsked = {};
  for (const [name, value] of search) {
    if (!KNOWN.includes(name)) throw new Wrong("unknown_argument", `There is no setting called ${quoted(name)}.${didYouMean(name, KNOWN) || " The settings are from, to and after."}`, { field: name.slice(0, 80), known: KNOWN });
    if (Object.hasOwn(asked, name)) throw new Wrong("twice", `${name} is there twice.`, { field: name });
    if (name !== "after") {
      if (!file.at) throw new Wrong("unknown_argument", `${file.title} always come whole, because they change long after they began. Leave ${name} out.`, { field: name });
      if (!isDay(value)) throw new Wrong("wrong_value", `${name} must be a day, written like 2026-12-31.`, { field: name });
    }
    asked[name as keyof RowsAsked] = value;
  }
  const { from, to } = asked;
  if (from && to && from > to) throw new Wrong("wrong_value", "The last day is before the first one.", { field: "to" });
  return { file, from, to, after: asked.after === undefined ? undefined : unmarked(asked.after, file.by.length) };
}
const marked = (after: unknown[]) => Buffer.from(JSON.stringify(after)).toString("base64url");
function unmarked(text: string, length: number): string[] {
  let mark: unknown; try { mark = JSON.parse(Buffer.from(text, "base64url").toString()); } catch { mark = null; }
  if (!Array.isArray(mark) || mark.length !== length || !mark.every(one => typeof one === "string" || typeof one === "number")) throw new Wrong("wrong_value", "after must be what the header x-after of the last answer said.", { field: "after" });
  return mark.map(String);
}

/** One row with no more of a place than may be said of one person. The rest of the line stays as Postgres wrote it, so no number is rounded. */
function withoutTowns(line: string): string {
  const { country, region, city } = JSON.parse(line), shown = placeOf({ country, region, city });
  for (const [name, had, may] of [["region", region, shown.region], ["city", city, shown.city]] as const) if (had && !may) line = line.replace(new RegExp(`(?<=[{,]"${name}":)"(?:[^"\\\\]|\\\\.)*"`), "null");
  return line;
}

export interface RowsPage { lines: Uint8Array; count: number; /** The mark that the next page begins after. Empty on the last. */ after?: string; /** Whose places these are, where they have to be named. */ places: string[] }
/** One page. Only one is written at a time for a workspace, beside the files that somebody downloads, and `Busy` says so. */
export async function rowsOf(site: Site, table: string, search: URLSearchParams): Promise<RowsPage> {
  const { file, from, to, after } = rowsAsked(table, search), key = site.workspace_id;
  if (file.single && !site.single_visits) throw new Wrong("switched_off", "This site does not show visits one by one. An editor or an admin can switch that on in Settings.");
  if (running.has(key)) throw new Busy("Another download of this workspace is running. Try again in a few seconds.");
  running.add(key);
  try {
    const page = await pages.run(key, () => read(table, { file: { ...file, from: file.from ?? table }, from, to }, site, { bytes: new Uint8Array(), rows: 5_000, after })).catch((error: { code?: unknown }) => {
      // A mark that somebody wrote by hand, with a moment or an id in it that is none.
      if (after && typeof error?.code === "string" && error.code.startsWith("22")) throw new Wrong("wrong_value", "after must be what the header x-after of the last answer said.", { field: "after" });
      throw error;
    });
    const lines = file.placed ? Buffer.from(Buffer.from(page.bytes).toString().split("\n").map(line => line && withoutTowns(line)).join("\n")) : page.bytes;
    return { lines, count: page.rows, after: page.after && marked(page.after), places: file.placed ? (await placesNamed()).places_from ?? [] : [] };
  } finally { running.delete(key); }
}
