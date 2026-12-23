import { TAGS } from "../links.ts";
import { rowText } from "./csv.ts";
import { COLUMNS, type LISTS } from "./rows.ts";

/** The file that somebody downloads to bring numbers from a tool of their own. It is text and no loose file, so a page can hand it out by itself. */
export const TEMPLATE_FILE = "history.csv";
type Cells = Partial<Record<(typeof COLUMNS)[number], string | number>> & { list: keyof typeof LISTS };
/** One day and the beginning of the next, with every list once. What the lists say of a day comes to what its total says. */
const DAYS: [day: string, rows: Cells[]][] = [
  ["2025-01-01", [
    { list: "total", visitors: 120, visits: 140, pageviews: 310, bounces: 60, visit_duration: 9800 },
    { list: "source", value: "google.com", visitors: 70, visits: 80, pageviews: 190, bounces: 30, visit_duration: 6100 },
    { list: "source", value: "", utm_source: "newsletter", utm_medium: "email", utm_campaign: "january", visitors: 20, visits: 22, pageviews: 50, bounces: 9, visit_duration: 1500 },
    { list: "source", value: "", visitors: 32, visits: 38, pageviews: 70, bounces: 21, visit_duration: 2200 },
    { list: "page", value: "/pricing", visitors: 45, visits: 50, pageviews: 62 },
    { list: "entry_page", value: "/", visitors: 90, visits: 100, bounces: 41, visit_duration: 7200 },
    { list: "exit_page", value: "/pricing", visitors: 30, visits: 31 },
    { list: "country", value: "SE", visitors: 40, visits: 48, pageviews: 101, bounces: 20, visit_duration: 3100 },
    { list: "device", value: "Mobile", visitors: 66, visits: 72, pageviews: 140, bounces: 35, visit_duration: 4000 },
    { list: "browser", value: "Safari", visitors: 50, visits: 55, pageviews: 120, bounces: 22, visit_duration: 3900 },
    { list: "operating_system", value: "iOS", visitors: 48, visits: 52, pageviews: 111, bounces: 21, visit_duration: 3600 },
    { list: "host", value: "example.com", visitors: 118, visits: 137, pageviews: 300 },
    { list: "event", value: "signup", visitors: 6, visits: 6, events: 7 },
  ]],
  ["2025-01-02", [{ list: "total", visitors: 98, visits: 110, pageviews: 251, bounces: 49, visit_duration: 7700 }]],
];
export const TEMPLATE = [COLUMNS as readonly unknown[], ...DAYS.flatMap(([day, rows]) => rows.map(row => { const cells: Record<string, unknown> = { ...row, date: day }; return COLUMNS.map(name => cells[name] ?? ""); }))].map(rowText).join("");

/** What stands in a column, for the page and the guide. Only the first and `visitors` have to be there. */
export const COLUMN_NOTES: [columns: string, meaning: string][] = [
  ["date", "The day, as 2025-01-31."],
  ["list", "What the row is about: total, source, page, entry_page, exit_page, country, device, browser, operating_system, host or event. Without this column every row is the total of a day."],
  ["value", "Which page, country or browser it was. For a source it is the site that the visit came from, and empty when there was none."],
  [TAGS.join(", "), "The campaign tags of a source, when it had any."],
  ["visitors", "How many people it were on that day."],
  ["visits, pageviews, bounces", "Bounces are visits with one page view and nothing else."],
  ["visit_duration", "The seconds of all visits of the row together."],
  ["events", "How often an event happened."],
];
