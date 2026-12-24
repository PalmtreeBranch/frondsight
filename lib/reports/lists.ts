/**
 * The long list in the answer of each report. `rows` is the one whose fields somebody can choose with `fields`, and "" stands for
 * an answer that is a list itself. `cut` is the one that is as long as `limit` says, `usual` how long it is when nobody says.
 */
export interface Lists { rows?: string; cut?: string; usual?: number }
export const LISTS: Record<string, Lists> = {
  get_breakdown: { rows: "rows", cut: "rows", usual: 25 }, get_visits: { rows: "visits" }, get_event: { rows: "rows", cut: "rows", usual: 25 }, get_stuck_accounts: { rows: "accounts", cut: "accounts", usual: 50 },
  list_accounts: { rows: "accounts" }, get_account: { cut: "timeline", usual: 50 }, get_sources: { rows: "rows", cut: "rows", usual: 50 }, get_leads: { rows: "rows", cut: "latest", usual: 20 }, get_revenue: { rows: "rows" }, get_payments: { rows: "payments" },
  get_recurring: { rows: "rows", cut: "latestChanges", usual: 20 }, get_bot_pages: { rows: "pages", cut: "pages", usual: 50 }, list_notes: { rows: "notes" }, get_sent_messages: { rows: "messages" }, list_events: { rows: "events" },
  list_links: { rows: "" }, get_ad_costs: { rows: "rows", cut: "rows", usual: 100 }, get_search_terms: { rows: "rows" },
};
/** The most rows of one list. */
export const MOST_ROWS = 1_000;
