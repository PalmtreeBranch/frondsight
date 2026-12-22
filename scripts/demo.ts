import { randomUUID } from "node:crypto";
import { sql, tx } from "../lib/core/db.ts";

/** A made-up product with six months of history, so every report has something to show. Nothing in it is real. */
export async function demo(now = new Date()): Promise<{ id: string; accounts: number; visits: number }> {
  const id = "demo", day = 86_400_000;
  let state = 20_261;
  const random = () => { state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296; return state / 4_294_967_296; };
  const chance = (p: number) => random() < p, between = (a: number, b: number) => a + random() * (b - a);
  const pick = <T>(rows: [T, number][]): T => { let left = random() * rows.reduce((sum, row) => sum + row[1], 0); for (const [value, weight] of rows) if ((left -= weight) <= 0) return value; return rows[0][0]; };
  const uuid = () => randomUUID();

  type Source = { channel: string; referrer?: string; source?: string; medium?: string; campaign?: string };
  const sources: [Source, number][] = [[{ channel: "Organic search", referrer: "google.com" }, 34], [{ channel: "Direct" }, 24], [{ channel: "Paid search", referrer: "google.com", source: "google", medium: "cpc", campaign: "bookings-se" }, 13], [{ channel: "Social", referrer: "linkedin.com" }, 9], [{ channel: "Referral", referrer: "producthunt.com" }, 7], [{ channel: "Email", source: "newsletter", medium: "email", campaign: "autumn-update" }, 6], [{ channel: "AI assistants", referrer: "chatgpt.com" }, 7]];
  const countries: [string, number][] = [["SE", 46], ["NO", 13], ["DK", 11], ["DE", 10], ["GB", 8], ["US", 7], ["FI", 5]], browsers: [string, number][] = [["Chrome", 55], ["Safari", 28], ["Edge", 10], ["Firefox", 7]];
  const pages: [string, number][] = [["/", 40], ["/pricing", 22], ["/features/calls", 14], ["/customers", 9], ["/blog/missed-calls", 9], ["/blog/opening-hours", 6]];
  const appPages: [string, number][] = [["/app/inbox", 34], ["/app/calls", 26], ["/app/bookings", 18], ["/app/settings", 9], ["/app/reports", 13]];

  const sessions: unknown[][] = [], events: unknown[][] = [], accounts: unknown[][] = [], users: unknown[][] = [];
  const event = (ts: number, name: string, source: string, rest: { visitor?: string; session?: string; user?: string; account?: string; path?: string; channel?: string; country?: string; device?: string; props?: object; revenue?: number } = {}) => {
    if (ts > now.getTime()) return;
    events.push([id, new Date(ts), name, source, rest.visitor ?? null, rest.session ?? null, rest.user ?? null, rest.account ?? null, rest.path ?? null, rest.channel ?? null, rest.country ?? null, rest.device ?? null, JSON.stringify(rest.props ?? {}), rest.revenue ?? null, rest.revenue === undefined ? null : "EUR"]);
  };
  const visit = (start: number, from: Source, path: [string, number][], length: number, who: { visitor?: string; user?: string; account?: string; country?: string; device?: string } = {}) => {
    if (start > now.getTime()) return start;
    const visitor = who.visitor ?? `demo-${uuid()}`, session = uuid(), country = who.country ?? pick(countries), device = who.device ?? pick([["Desktop", 58], ["Mobile", 38], ["Tablet", 4]]), browser = pick(browsers);
    let at = start, first = "", last = "", views = 0;
    for (let i = 0; i < length; i++) {
      const next = pick(path); if (next === last && i) continue;
      last = next; first ||= next; views++;
      event(at, "$pageview", "browser", { visitor, session, user: who.user, account: who.account, path: next, channel: from.channel, country, device });
      at += between(12, 150) * 1000;
    }
    if (path === pages && last === "/pricing" && chance(.24)) event(at, "signup_clicked", "browser", { visitor, session, path: last, channel: from.channel, country, device });
    else if (path === pages && views > 2 && chance(.12)) event(at, "demo_played", "browser", { visitor, session, path: last, channel: from.channel, country, device });
    at = Math.min(at, now.getTime());
    sessions.push([session, id, visitor, who.user ?? null, who.account ?? null, new Date(start), new Date(at), views, first, last, from.channel, from.referrer ?? null, from.source ?? null, from.medium ?? null, from.campaign ?? null, country, device, browser, device === "Mobile" ? pick([["iOS", 6], ["Android", 4]]) : pick([["macOS", 5], ["Windows", 5]])]);
    return at;
  };

  let visits = 0;
  for (let back = 180; back >= 0; back--) {
    const date = new Date(now.getTime() - back * day), midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const weekend = [0, 6].includes(date.getUTCDay()), growth = 1 + (180 - back) / 150;
    const today = Math.round((weekend ? 24 : 46) * growth * between(.8, 1.2)); visits += today;
    for (let i = 0; i < today; i++) visit(midnight + (6 + random() * 9 + random() * 6) * 3_600_000, pick(sources), pages, chance(.46) ? 1 : 2 + Math.floor(random() * 5));
  }
  // A few people right now, so the live view is not empty.
  for (let i = 0; i < 9; i++) visit(now.getTime() - between(.5, 4) * 60_000, pick(sources), pages, 1);
  for (let i = 0; i < 40; i++) visit(now.getTime() - between(5, 30) * 60_000, pick(sources), pages, 1 + Math.floor(random() * 3));

  const plans = { starter: 49, pro: 129, business: 349 }, total = 124;
  for (let n = 0; n < total; n++) {
    const account = uuid(), user = uuid(), from = pick(sources), country = pick(countries), start = now.getTime() - (between(0, 1) ** 1.35) * 172 * day - 2 * 3_600_000;
    const good = from.channel === "Referral" || from.channel === "Email" ? .16 : from.channel === "Paid search" ? -.14 : 0;
    const plan = pick<keyof typeof plans>([["starter", 52], ["pro", 36], ["business", 12]]), device = pick<string>([["Desktop", 8], ["Mobile", 2]]), who = { visitor: `demo-${uuid()}`, user, account, country, device };
    const end = visit(start - 9 * 60_000, from, [["/", 3], ["/pricing", 5], ["/signup", 2]], 4, who);
    event(end, "signup_completed", "server", { user, account, props: { plan } });
    let at = end + between(2, 40) * 60_000, live = false, last = end;
    const step = (name: string, p: number, hours: [number, number], props?: object) => { if (!chance(Math.min(.98, p + good))) return false; at += between(...hours) * 3_600_000; event(at, name, "server", { user, account, props }); last = at; return true; };
    if (step("website_imported", .9, [.02, .4], { pages: Math.round(between(4, 60)) }) && step("test_call_made", .78, [.05, 30]) && step("number_connected", .66, [1, 90], { provider: pick<string>([["Existing number", 6], ["New number", 4]]) })) live = step("first_real_call", .86, [2, 60]);
    if (live) {
      const loyal = random(), lifetime = loyal < .24 ? between(9, 45) * day : 400 * day, pace = between(.5, 3.4);
      for (let t = at + day * .3; t < now.getTime() && t < at + lifetime; t += between(.2, 1.8) * day / pace * 2) {
        const calls = 1 + Math.floor(random() * 4);
        for (let c = 0; c < calls; c++) { const moment = t + c * between(4, 50) * 60_000; event(moment, "call_answered", "sync", { account, props: { minutes: Math.round(between(1, 7)), outcome: pick<string>([["Booked", 4], ["Answered", 5], ["Passed on", 1]]) } }); if (chance(.4)) event(moment + 60_000, "booking_created", "sync", { account }); last = Math.min(now.getTime(), moment); }
        if (chance(.4)) visit(t + 3 * 3_600_000, { channel: "Direct" }, appPages, 2 + Math.floor(random() * 4), who);
        if (chance(.05)) event(t + 4 * 3_600_000, "report_exported", "browser", { user, account, props: { format: "pdf" } });
      }
      if (chance(.74 + good)) for (let t = at + 14 * day; t < now.getTime() && t < at + lifetime; t += 30 * day) event(t, "invoice_paid", "stripe", { account, revenue: plans[plan], props: { plan } });
    }
    accounts.push([id, account, JSON.stringify({ plan, country, team_size: pick<string>([["1", 5], ["2-5", 4], ["6-20", 2]]) }), new Date(end), new Date(start), new Date(Math.min(last, now.getTime())), n === 0, n === 0 ? "manual" : null, from.channel, from.referrer ?? null, from.source ?? null, from.medium ?? null, from.campaign ?? null, "/", "visit"]);
    users.push([id, user, account, new Date(start), new Date(Math.min(last, now.getTime()))]);
  }

  await tx(async db => {
    await db.query("delete from frondsight.sites where id = $1", [id]);
    await db.query("insert into frondsight.sites (id, name, timezone, currency, account_label_prop) values ($1, 'Demo', 'Europe/Stockholm', 'EUR', 'plan')", [id]);
    const many = async (table: string, columns: string, types: string[], rows: unknown[][]) => {
      for (let i = 0; i < rows.length; i += 5000) { const part = rows.slice(i, i + 5000); await db.query(`insert into frondsight.${table} (${columns}) select * from unnest(${types.map((type, c) => `$${c + 1}::${type}[]`).join(", ")})`, types.map((_, c) => part.map(row => row[c]))); }
    };
    await many("sessions", "id, site_id, visitor_id, user_id, account_id, started_at, last_at, pageviews, entry_path, exit_path, channel, referrer_host, utm_source, utm_medium, utm_campaign, country, device, browser, os", ["uuid", "text", "text", "text", "text", "timestamptz", "timestamptz", "int", ...Array(11).fill("text")], sessions);
    await many("accounts", "site_id, id, props, created_at, first_seen_at, last_seen_at, excluded, excluded_by, channel, referrer_host, utm_source, utm_medium, utm_campaign, landing_path, attributed_by", ["text", "text", "jsonb", "timestamptz", "timestamptz", "timestamptz", "boolean", ...Array(8).fill("text")], accounts);
    await many("users", "site_id, id, account_id, first_seen_at, last_seen_at", ["text", "text", "text", "timestamptz", "timestamptz"], users);
    events.sort((a, b) => Number(a[1]) - Number(b[1]));
    await many("events", "site_id, ts, name, source, visitor_id, session_id, user_id, account_id, path, channel, country, device, props, revenue, currency", ["text", "timestamptz", "text", "text", "text", "uuid", "text", "text", "text", "text", "text", "text", "jsonb", "numeric", "text"], events);
    const funnels: [string, string, number, object[]][] = [
      ["Signup to first real call", "account", 336, [{ event: "signup_completed" }, { event: "website_imported" }, { event: "test_call_made" }, { event: "number_connected" }, { event: "first_real_call" }]],
      ["Pricing to paying customer", "mixed", 1440, [{ page: "/pricing", label: "Viewed pricing" }, { event: "signup_completed" }, { event: "first_real_call" }, { event: "invoice_paid" }]],
    ];
    for (const [i, [name, entity, hours, steps]] of funnels.entries()) await db.query("insert into frondsight.funnels (site_id, name, entity, window_hours, steps, position) values ($1, $2, $3, $4, $5, $6)", [id, name, entity, hours, JSON.stringify(steps), i]);
    await db.query("insert into frondsight.alert_rules (site_id, name, kind, config) values ($1, 'Stuck before connecting a number', 'stuck', $2), ($1, 'Gone quiet', 'quiet', $3)", [id, JSON.stringify({ after: { event: "test_call_made" }, until: { event: "number_connected" }, hours: 48 }), JSON.stringify({ event: "any", days: 7 })]);
  });
  await sql("analyze frondsight.events"); await sql("analyze frondsight.sessions");
  return { id, accounts: total, visits };
}
