import { insert, makeSite } from "./helpers.ts";

export const day = (days: number) => new Date(Date.now() - days * 86_400_000);
/**
 * A site that is small enough to be counted by hand. a1 came by a mail from Kiruna, sent a form and pays 100. a2 paid 40 without a
 * visit that anybody knows of, and a3 did nothing. Two more visitors came by the same mail: one from Stockholm, and one from
 * nowhere, who agreed to be known again and came twice. Everybody looked.
 */
export async function threeVisitors() {
  const site = await makeSite("s1", { single_visits: true, currency: "SEK", account_noun: "company" });
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, came = { channel: "Email", entry_path: "/", exit_path: "/", pageviews: 1 };
  const account = (id: string, extra: object = {}) => insert("accounts", { site_id: "s1", id, first_seen_at: day(9), created_at: day(9), props: "{}", ...extra });
  await account("a1", { channel: "Email", auto_channel: "Email", landing_path: "/", country: "SE", region: "Norrbotten", device: "Mobile", props: '{"plan":"Pro"}', attributed_by: "visit" }); await account("a2", { props: '{"plan":"Free"}' }); await account("a3");
  // Three visitors, one of them of a1 from Kiruna, one from Stockholm, one from nowhere. The last came twice, and agreed to be known again.
  for (const [n, visitor, who, place] of [[1, "p1", "a1", ["SE", "Norrbotten", "Kiruna"]], [2, "p2", null, ["SE", "Stockholm", "Stockholm"]], [3, "p3", null, [null, null, null]], [4, "p3", null, [null, null, null]]] as [number, string, string | null, (string | null)[]][]) {
    await insert("sessions", { site_id: "s1", id: uuid(n), visitor_id: visitor.padEnd(19, "0"), account_id: who, started_at: day(9 - n), last_at: new Date(+day(9 - n) + 300_000), ...came, country: place[0], region: place[1], city: place[2], device: "Mobile" });
    await insert("events", { site_id: "s1", ts: day(9 - n), name: "$pageview", source: "browser", visitor_id: visitor.padEnd(19, "0"), session_id: uuid(n), account_id: who, path: "/", country: place[0], device: "Mobile", props: "{}" });
    await insert("events", { site_id: "s1", ts: new Date(+day(9 - n) + 60_000), name: "looked", source: "browser", visitor_id: visitor.padEnd(19, "0"), session_id: uuid(n), account_id: who, path: "/", country: place[0], device: "Mobile", props: "{}" });
  }
  // a1 pays and has a subscription, and sent a form. a2 pays without a visit that anybody knows of.
  for (const [id, revenue] of [["a1", 100], ["a2", 40]] as const) await insert("events", { site_id: "s1", ts: day(2), name: "invoice_paid", source: "stripe", account_id: id, revenue, currency: "SEK", props: "{}" });
  await insert("subscriptions", { site_id: "s1", id: "sub1", source: "stripe", account_id: "a1", status: "active", currency: "SEK", monthly: 100, started_at: day(8), props: "{}" }); await insert("subscription_changes", { site_id: "s1", subscription_id: "sub1", at: day(8), monthly: 100, how: "start" });
  await insert("leads", { site_id: "s1", id: "l1", at: day(8), source: "browser", kind: "Demo", kind_key: "demo", visitor_id: "p1".padEnd(19, "0"), session_id: uuid(1), account_id: "a1", props: "{}" });
  await insert("events", { site_id: "s1", ts: day(1), name: "report_made", source: "server", account_id: "a2", props: "{}" });
  return site;
}
