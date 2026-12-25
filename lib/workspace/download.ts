import { siteFor } from "../auth/rights.ts";
import { can } from "../auth/roles.ts";
import { one } from "../core/db.ts";
import { Busy, Gate } from "../core/gate.ts";
import type { Site } from "../core/sites.ts";
import { limits } from "../ingest/ratelimit.ts";
import { placesNamed } from "../places/credit.ts";
import { isoDate, localMidnight } from "../query/range.ts";
import { zip } from "../zip.ts";

/**
 * What is stored of a site, as files of JSON lines, with every value as it stands in the database. CSV would lose which
 * empty text was nothing and which number was a text.
 */

export interface File {
  /** For the page that offers it. */
  title: string; holds: string;
  /** Where it comes from, when the table goes by another name. */
  from?: string;
  /** One by one, so what a table gets one day is in no file before somebody thought about it, and no secret slips in. */
  columns: string;
  /** The order. Never empty, and together there is only one of them in a site: the next page begins after them. */
  by: string[];
  /** What the chosen days are about. A file without it is always whole. */
  at?: string;
  /** Leaves out rows that only the program needs. */
  only?: string;
}
export const CAME = "channel auto_channel referrer_host utm_source utm_medium utm_campaign utm_content utm_term";

const files: Record<string, File> = {
  events: { title: "Events", holds: "Every page view and every event, with its properties and what was paid.", by: ["ts", "id"], at: "ts",
    columns: "id ts received_at name source visitor_id session_id user_id account_id path hostname channel country device props revenue currency was was_currency dedupe_key" },
  sessions: { title: "Visits", holds: "When each one was, where it came from, and its first and last page.", by: ["started_at", "id"], at: "started_at",
    columns: `id visitor_id user_id account_id started_at last_at pageviews custom_events entry_path exit_path ${CAME} click_id click_ids campaign_id auto_campaign country region city lat lon device browser os hostname ended` },
  users: { title: "Users", holds: "Who was signed in or was named by a payment, their account, and what you sent about them.", by: ["id"], columns: "id account_id props first_seen_at last_seen_at" },
  accounts: { title: "Accounts", holds: "Your customers, what you sent about them, and where they came from.", by: ["id"],
    columns: `id props created_at first_seen_at last_seen_at excluded excluded_by ${CAME} landing_path attributed_by campaign_id country region device browser os hostname score score_why trusted_keys made_by is_user` },
  leads: { title: "Leads", holds: "Who asked for something, what became of it, and where they came from.", by: ["at", "id"], at: "at",
    columns: `id source at kind kind_key visitor_id session_id user_id account_id path status props ${CAME} landing_path campaign_id told` },
  subscriptions: { title: "Subscriptions", holds: "What each one brings in a month, since when and until when.", by: ["id"],
    columns: "id source account_id customer_id plan status currency monthly started_at trial_ends_at canceled_at ends_at ended_at props lasting line was_monthly was_currency told kept" },
  subscription_changes: { title: "Changes of subscriptions", holds: "Every time that one began, got another price or plan, or ended.", by: ["subscription_id", "at"], at: "at", columns: "subscription_id at monthly plan how was_monthly was_currency" },
  stripe_customers: { title: "Customers at payment providers", holds: "Which one of them pays for which account.", by: ["customer_id"], columns: "customer_id account_id made_by free" },
  spend: { title: "Ad spend", holds: "What was spent, by days and campaign.", by: ["first_day", "id"], at: "first_day",
    columns: "id first_day last_day channel auto_channel utm_source utm_campaign campaign_id title amount was was_currency impressions clicks external_id created_at" },
  links: { title: "Links", holds: "The links that you made for your campaigns.", by: ["created_at", "id"], columns: "id name url utm_source utm_medium utm_campaign utm_content utm_term created_at" },
  campaigns: { title: "Campaigns", holds: "Their ids, and the names that they go by.", by: ["id"], columns: "id title name by_hand" },
  channel_rules: { title: "Channel rules", holds: "Which visits belong to which channel.", by: ["position", "id"], columns: "id field op value channel position created_at" },
  funnels: { title: "Funnels", holds: "Their steps, and how they count.", by: ["position", "id"], columns: "id name entity ordering window_hours steps position off_at created_at" },
  alerts: { title: "Alerts", holds: "What each one looks for.", from: "alert_rules", by: ["created_at", "id"], columns: "id name kind config subject body enabled created_at" },
  sent_alerts: { title: "Sent alerts", holds: "Which alerts and summaries of the last 90 days went out, when, where to, and for 30 days what they said.", from: "sent", by: ["at", "id"], at: "at", only: "t.place <> 'raised'", columns: "id rule_id rule kind key place account_id event_id events about at delivered_at last_error" },
  segments: { title: "Saved filters", holds: "The filters that you gave a name.", by: ["id"], columns: "id name filters position created_at" },
  event_names: { title: "Names of events", holds: "What you call them, and which ones you hid.", by: ["name"], columns: "name title note color hidden" },
  notes: { title: "Notes", holds: "What happened on a day: your own notes, releases and mentions.", by: ["id"], columns: "id day at kind body link word key source_id link_id made_by hidden created_at" },
  note_sources: { title: "Where notes come from", holds: "What you connected for them. Not its secrets.", by: ["id"], columns: "id kind settings enabled last_at asked_at ok_at error created_at" },
  crawls: { title: "Bots", holds: "Which pages bots fetched, by the hour, and older ones by the month.", by: ["span", "hour", "bot", "proof", "path", "status"], at: "hour", columns: "span hour bot proof path status hits" },
  skipped: { title: "What was left out", holds: "How much there was on a day, and why: your exclusions, a domain that is not on your list, or a property that can name a person. Nothing else is known about it.", by: ["day", "why"], columns: "day why hits" },
  imports: { title: "Imports", holds: "What you brought along from another tool, and the days that it covers. The one with the source own are the totals of your days here.", by: ["id"], columns: "id source first_day last_day days timezone rows ready pieces error created_at" },
  imported: { title: "Imported figures", holds: "The sums from those files, and those of days whose visits are gone.", by: ["kind", "day", "id"], columns: `id import_id day kind value rest ${CAME} visitors visits pageviews bounces seconds events seen_by` },
  databases: { title: "Your own database", holds: "Which tables are read, and what their columns mean. Not its address.", from: "sources", by: ["created_at", "id"], columns: "id name mapping enabled created_at" },
  settings: { title: "Settings", holds: "Name, domains, time zone and the rest. No keys and no secrets.", from: "sites", by: ["id"],
    columns: "id name hostnames timezone currency privacy_guard signup_event account_noun account_label_prop account_link_template alert_emails weekly_summary monthly_summary retention_months keep_totals gone_until lost_until short_days aim color single_visits own_accounts accounts_fixed own_payments score joined new_sites left_out shield bots convert keep_click_ids created_at" },
};
/** What there is, for the page. `days` says whether the chosen days count for it. */
export const FILES = Object.entries(files).map(([table, { title, holds, at }]) => ({ table, title, holds, days: !!at }));
/** Asked for instead of a table: all of these files in one archive. It counts as one download. */
export const EVERYTHING = "everything";

/** As YYYY-MM-DD, both included, in the time zone of the site. An empty one leaves that side open. */
export interface Days { from?: string | null; to?: string | null }
type Place = Pick<Site, "id" | "workspace_id" | "name" | "timezone">;
export interface Download { name: string; type: string; stream: ReadableStream<Uint8Array> }

const ROWS = 5_000, FEW = 100, PAGE = 4_000_000, PIECE = 65_536;
/**
 * Each holds one page in memory while its browser takes it. When there are more of them than this, their pages get smaller, so
 * a lot of slow browsers neither fill the memory nor keep anybody else from a file.
 */
const MANY = 25;
/** In milliseconds. What is between us and a browser holds megabytes, so one that takes 5 kB a second seems to take nothing for four minutes. */
const PATIENCE = 5 * 60_000;
// Pages and routes each have a copy of this file. In two copies, two files of one workspace would run beside each other.
const holder = globalThis as unknown as { __frondsightDownloads?: { running: Set<string>; pages: Gate } };
/** Which workspaces have a file on its way, and the line for the pages of it. Pages for programs stand in the same one. */
export const { running, pages } = (holder.__frondsightDownloads ??= { running: new Set(), pages: new Gate({ each: 1, all: 2 }) });

const midnight = (day: string, timeZone: string, later = 0) => { const [year, month, date] = day.split("-").map(Number); return localMidnight(year, month, date + later, timeZone); };
export const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && isoDate(midnight(text, "UTC"), "UTC") === text;

export interface Chosen { file: File; from?: string; to?: string }
function chosen(table: string, { from, to }: Days): Chosen {
  if (!Object.hasOwn(files, table)) throw new Error("There is no such file.");
  const file = files[table];
  if (!file.at) return { file };
  if ([from, to].some(day => day && !isDay(day))) throw new Error("Write the days like 2027-03-31.");
  if (from && to && from > to) throw new Error("The last day is before the first one. Choose them the other way round.");
  return { file, from: from || undefined, to: to || undefined };
}

/**
 * Throws the sentence that stands in the way of a download right now. A page asks this first: a browser that gets an error
 * where it expected a file leaves the page and shows what a program would read.
 */
export function mayDownload(site: Pick<Site, "workspace_id">, table: string, days: Days = {}): void {
  chosen(table === EVERYTHING ? "events" : table, days);
  if (running.has(site.workspace_id)) throw new Busy("Another file of this workspace is being downloaded right now. Try again in a few minutes.");
  // Asking is free, so what was taken is given back at once.
  if (!limits.download.allow(site.workspace_id)) throw new Busy("This workspace has downloaded a lot of files in the last hour. Try again in a few minutes.");
  limits.download.allow(site.workspace_id, -1);
}

export interface Page { bytes: Uint8Array; rows: number; /** Where the next one begins, when there is one. */ after?: unknown[] }
const NOTHING: Page = { bytes: new Uint8Array(), rows: ROWS };
/** With all six digits. A date in JavaScript has three, and a page that begins after a rounded moment repeats rows or leaves some out. */
const MOMENT = /(^|_)at$|^(ts|since|hour)$/, column = (name: string) => (MOMENT.test(name) ? `to_char(t.${name} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as ${name}` : `t.${name}`);

/** Postgres writes the lines, so no number is rounded on the way, and it ends a page that gets too large to hold. */
export async function read(table: string, { file, from, to }: Chosen, site: Place, before: Page): Promise<Page> {
  const order = file.by.map(name => `t.${name}`).join(", "), values: unknown[] = [site.id], given = (value: unknown) => `$${values.push(value)}`;
  const where = [`t.${table === "settings" ? "id" : "site_id"} = $1`, ...(file.only ? [file.only] : []), ...(before.after ? [`(${order}) > (${before.after.map(given).join(", ")})`] : [])];
  // Costs are written for days and not for moments, and one of them can reach over many days.
  const [last, first] = table === "spend" ? ["last_day", "first_day"] : [file.at, file.at], moment = table !== "spend";
  if (from) where.push(`t.${last} >= ${given(moment ? midnight(from, site.timezone) : from)}`);
  if (to) where.push(`t.${first} ${moment ? "<" : "<="} ${given(moment ? midnight(to, site.timezone, 1) : to)}`);
  // Where rows are large, most of a full page would be written for nothing.
  const most = Math.min(ROWS, Math.max(FEW, before.rows * 2)), room = Math.ceil(PAGE * Math.min(1, MANY / running.size));
  const { lines, rows, found } = (await one<{ lines: string; rows: number; found: number }>(`select coalesce(string_agg(line, '' order by n), '') as lines, count(*) as rows, coalesce(max(found), 0) as found from (
    select n, line, count(*) over () as found, sum(octet_length(line)) over (order by n) - octet_length(line) as size from (
      select row_number() over (order by ${order}) as n, (select row_to_json(r)::text || e'\\n' from (select ${file.columns.split(" ").map(column).join(", ")}) r) as line
      from (select * from frondsight.${file.from ?? table} t where ${where.join(" and ")} order by ${order} limit ${given(most)}) t) x) y where size < ${room}`, values))!;
  const end = rows === most || rows < found ? JSON.parse(lines.slice(lines.lastIndexOf("\n", lines.length - 2) + 1)) : undefined;
  return { bytes: Buffer.from(lines), rows, after: end && file.by.map(name => end[name]) };
}

const plain = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/gi, "-").slice(0, 40).replace(/^-|-$/g, "").toLowerCase();
const named = (site: Place, table: string, { from, to }: Days, kind: string) => `${[plain(site.name) || site.id, table.replaceAll("_", "-"), from, from || to ? "to" : "", to || isoDate(new Date(), site.timezone)].filter(Boolean).join("-")}.${kind}`;

/** What a browser gets next, and whether that is all. */
interface Step { bytes: Uint8Array; last: boolean }
const DONE: Step = { bytes: new Uint8Array(), last: true };
async function* pagesOf(site: Place, table: string, wanted: Chosen): AsyncGenerator<Step> {
  let page = NOTHING;
  do { page = await read(table, wanted, site, page); yield { bytes: page.bytes, last: !page.after }; } while (page.after);
}
async function* bytesOf(steps: AsyncIterable<Step>) { for await (const { bytes } of steps) yield bytes; }
async function* textOf(text: string) { yield Buffer.from(text); }
/** Every file in it is named as it would be on its own, and holds the same. */
async function* archiveOf(site: Place, days: Days): AsyncGenerator<Step> {
  const parts = Object.keys(files).map(table => { const wanted = chosen(table, days); return { name: named(site, table, wanted, "jsonl"), pages: bytesOf(pagesOf(site, table, wanted)) }; });
  // Whoever passes the regions and cities on has to say it too.
  const { places_from } = await placesNamed();
  if (places_from) parts.push({ name: "places.txt", pages: textOf(`Regions and cities are estimated from the network of a visitor.\n${places_from.join("\n")}\n`) });
  for await (const bytes of zip(parts)) yield { bytes, last: false };
  yield DONE;
}

/**
 * One file of a site, or everything. What comes first is there before this answers, so whatever goes wrong at the start is an
 * error and not a broken file. The next page is only read when the browser has taken the last. One that takes nothing for
 * `patience` is cut off, and so is whoever may no longer have the data.
 */
export async function download(memberId: string, site: Place, table: string, days: Days = {}, patience = PATIENCE): Promise<Download> {
  mayDownload(site, table, days);
  const all = table === EVERYTHING, wanted = chosen(all ? "events" : table, days), steps = all ? archiveOf(site, days) : pagesOf(site, table, wanted), key = site.workspace_id;
  let step: Step = { ...DONE, last: false }, at = 0, over = false, timer: NodeJS.Timeout | undefined;
  const end = () => { clearTimeout(timer); running.delete(key); over = true; step = DONE; };
  const next = () => pages.run(key, async () => {
    const found = await siteFor(memberId, site.id, true);
    if (!found || !can(found.role, "export")) throw new Error("This site is gone, or its data is no longer for whoever downloads it.");
    step = (await steps.next()).value; at = 0;
  });
  limits.download.allow(key); running.add(key);
  try { await next(); } catch (error) { end(); throw error; }

  type To = ReadableStreamDefaultController<Uint8Array>;
  const wait = (browser: To) => { timer = setTimeout(() => { end(); browser.error(new Error("The browser has taken nothing for too long.")); }, patience); timer.unref(); };
  return { name: named(site, all ? "" : table, wanted, all ? "zip" : "jsonl"), type: all ? "application/zip" : "application/x-ndjson; charset=utf-8", stream: new ReadableStream<Uint8Array>({
    start: wait, cancel: end,
    async pull(browser) {
      clearTimeout(timer);
      try {
        if (at >= step.bytes.length && !step.last) await next();
        if (over) return;
        if (at < step.bytes.length) browser.enqueue(step.bytes.subarray(at, (at += PIECE)));
        if (at < step.bytes.length || !step.last) return wait(browser);
        end(); browser.close();
      } catch (error) {
        if (over) return;
        console.error(`[frondsight] ${site.id}: the download of ${table} broke off:`, error); end(); browser.error(error);
      }
    },
  }, { highWaterMark: 0 }) };
}
