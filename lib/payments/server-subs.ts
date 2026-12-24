/**
 * Subscriptions and trials that somebody's own server tells of, for whoever is paid in a way that no provider here reads. It
 * sends the state whenever that changes, or all of them every night: the same state twice changes nothing. From there on they
 * are what a connected provider would have told, so Recurring revenue, trials and the events of a subscription follow.
 */
import { tx, type Queryable } from "../core/db.ts";
import type { Site } from "../core/sites.ts";
import { inOrder, readTime } from "../ingest/event.ts";
import { touchAccount } from "../ingest/identity.ts";
import { cleanProps } from "../ingest/privacy.ts";
import { skip } from "../ingest/skipped.ts";
import { dropSubscriptions, saveSubscription, subscriptionById, type Status, type Subscription } from "../ingest/subscriptions.ts";
import { countUsage, refusals, storing, tally } from "../usage/meter.ts";
import { periodOf, round } from "./common.ts";
import { PROVIDERS, type Provider } from "./names.ts";
import { Owners, type Paid } from "./owner.ts";
import { amountIn, connectedTo, currencyIn, customerHere, first, given, inServerTurn, keyFor, whoIn, whoseIs, type PaymentInput, type PaymentsResult, type Wrong } from "./server.ts";
import { namesOf, subscriptionName } from "./theirs.ts";
import type { Other } from "./types.ts";

const STATES: readonly Status[] = ["trial", "active", "late", "paused", "ended"], INTERVALS = ["week", "month", "quarter", "year"];
/** One that a provider can tell of as well goes by the name that it would have from there. */
const nameOf = (id: string) => subscriptionName(id, true) ?? keyFor(id);
const when = (at: Date, timezone: string) => at.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: timezone });

interface Checked { index: number; id: string; status: Status; monthly: number | null; currency: string; said: boolean; interval: string | null; plan: string | null; at: Date; /** They said when, so it can be old. */ timed: boolean; who: { account: string | null; user: string | null; customer: string | null; visit: string | null }; dates: Partial<Record<"startedAt" | "trialEndsAt" | "endsAt" | "endedAt", Date>> }

function read(site: Site, input: PaymentInput, index: number, now: Date, ignored: Set<string>): Checked | Wrong {
  const wrong = (field: string, message: string): Wrong => ({ index, field, message });
  if (!input || typeof input !== "object" || Array.isArray(input)) return wrong("", "Each subscription must be an object.");
  for (const field of ["email", "customer_email", "customerEmail", "name", "customer_name", "customerName"]) if (field in input) ignored.add(field);
  const raw = input.id, id = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : "";
  if (!id) return wrong("id", "id is needed: the number of the subscription, the same each time.");
  if (id.length > 200) return wrong("id", "id can have 200 characters.");
  const status = input.status as Status;
  if (!STATES.includes(status)) return wrong("status", `status must be one of ${STATES.join(", ")}.`);
  const who = whoIn(input, site);
  if ("field" in who) return wrong(who.field, who.message);
  if (!who.account && !who.user && !who.customer && who.visit === null) return wrong("accountId", "Say whose it is: send accountId, userId, customer or visit.");
  const month = given(input.monthly) ? amountIn(input.monthly) : null, amount = given(input.amount) ? amountIn(input.amount) : null, money = currencyIn(input.currency, site), interval = given(input.interval) ? String(input.interval) : null;
  if (typeof month === "string") return wrong("monthly", `monthly ${month}`);
  if (typeof amount === "string") return wrong("amount", `amount ${amount}`);
  if ((month ?? 0) < 0 || (amount ?? 0) < 0) return wrong(month !== null && month < 0 ? "monthly" : "amount", "A subscription cannot cost less than nothing.");
  if ("error" in money) return wrong("currency", `currency ${money.error}`);
  if (interval !== null && !INTERVALS.includes(interval)) return wrong("interval", `interval must be one of ${INTERVALS.join(", ")}.`);
  if (month === null && amount !== null && interval === null) return wrong("interval", "Say with interval how often amount is paid: week, month, quarter or year.");
  const dates: Checked["dates"] = {};
  for (const [field, other] of [["startedAt", "started_at"], ["trialEndsAt", "trial_ends_at"], ["endsAt", "ends_at"], ["endedAt", "ended_at"]] as const) {
    const value = first(input[field], input[other]);
    if (value === undefined) continue;
    // When a trial or a subscription ends is mostly still to come.
    const at = readTime(value, field === "endsAt" || field === "trialEndsAt" ? new Date(now.getTime() + 10 * 366 * 86_400_000) : now);
    if (typeof at === "string") return wrong(field, `${field} ${at}.`);
    dates[field] = at;
  }
  const at = given(input.timestamp) ? readTime(input.timestamp, now) : now;
  if (typeof at === "string") return wrong("timestamp", `timestamp ${at}.`);
  if (status === "trial" && dates.trialEndsAt && dates.startedAt && dates.trialEndsAt <= dates.startedAt) return wrong("trialEndsAt", "trialEndsAt has to be after startedAt.");
  const months = interval && amount !== null ? monthsOf(interval) : null, plan = given(input.plan) ? cleanProps({ plan: input.plan }, site.privacy_guard).props.plan : null;
  return { index, id, status, monthly: month ?? (months ? round(amount! / months, 4) : null), currency: money.currency, said: given(input.currency), interval: interval === "quarter" ? "3 months" : interval, plan: typeof plan === "string" ? plan : null, at, timed: given(input.timestamp), who, dates };
}
const monthsOf = (interval: string) => (interval === "quarter" ? periodOf("month", 3) : periodOf(interval))!.months;

export async function recordSubscriptions(site: Site, inputs: PaymentInput[], now = new Date()): Promise<PaymentsResult> {
  const ignored = new Set<string>(), all = inputs.map((input, index) => read(site, input, index, now, ignored)), errors = all.filter((item): item is Wrong => "field" in item), checked = all.filter((item): item is Checked => "id" in item);
  const result = (rest: Partial<PaymentsResult> = {}): PaymentsResult => ({ accepted: 0, duplicates: 0, erased: 0, unknownVisits: 0, ignored: [...ignored], droppedProps: [], errors, ...rest });
  const full = await refusals(site, "payments", checked, item => item.at), stopped = [...full.values()].find(no => no.reason !== "full");
  if (stopped) { for (const item of checked) countUsage(site.workspace_id, item.at, { refused: 1 }); return result({ refused: stopped.text }); }
  if (!checked.length) return result();
  checked.sort((a, b) => a.at.getTime() - b.at.getTime() || a.index - b.index);
  const stored = await storing(site, async db => {
    await inServerTurn(db, site.id);
    const connected = new Set((await connectedTo(db, site.id)).filter((name): name is Other => name !== "stripe"));
    const whose = new Map(checked.map((item): [Checked, Paid] => { const customer = item.who.customer && customerHere(item.who.customer, connected); return [item, { who: whoseIs({ ...item.who, customer }), customer, at: item.at }]; }));
    const rows = new Map((await db.query("select id, source, told_at, account_id from frondsight.subscriptions where site_id = $1 and id = any($2) order by id for update", [site.id, [...new Set(checked.flatMap(({ id }) => namesOf(nameOf(id))))]])).rows.map(row => [row.id as string, row as { source: string; told_at: Date | null; account_id: string | null }]));
    const took = { accepted: 0, duplicates: 0, erased: 0, unknownVisits: 0 }, wrong: Wrong[] = [], refused: Wrong[] = [], accounts = new Set<string>(), owners = await Owners.of(db, site, [...whose.values()]);
    await owners.seat([...whose.values()].map(({ who }) => who));
    const said = new Set<Checked>();
    for (const item of checked) {
      const { index, id } = item, name = nameOf(id), other = namesOf(name).flatMap(key => rows.get(key) ?? []).find(({ source }) => source !== "server"), old = rows.get(name), no = full.get(item);
      if (other) { wrong.push({ index, field: "id", message: `${other.source === "sync" ? "Your database tells" : `${PROVIDERS[other.source as Provider] ?? "A provider"} tells`} us this subscription. Nothing to send.` }); continue; }
      // Without a time it says how things stand now, and it may have waited here while another one was written.
      if (old?.told_at && item.at < old.told_at && !item.timed) item.at = old.told_at;
      if (old?.told_at && item.at < old.told_at) { wrong.push({ index, field: "timestamp", message: `This is older than what is known (${when(old.told_at, site.timezone)}). Send the latest state.` }); continue; }
      if (no && !old) { tally(db, item.at, { refused: 1 }); refused.push({ index, field: "", message: no.text }); continue; }
      const known = old ? await subscriptionById(db, site.id, name) : undefined, monthly = item.monthly ?? known?.monthly ?? null;
      if (monthly === null && (item.status === "active" || item.status === "late")) { wrong.push({ index, field: "monthly", message: "Say what it is worth: monthly, or amount with interval." }); continue; }
      const owner = await owners.find(whose.get(item)!, known?.accountId ?? null);
      if (!owner) { took.erased++; continue; }
      if (item.who.visit !== null && !owner.visit) took.unknownVisits++;
      await owners.save();
      const next = shape(name, item, monthly ?? 0, known, owner.account, whose.get(item)!.customer);
      if (known && facts(known) === facts(next)) took.duplicates++;
      else {
        // An amount in another currency cannot be compared with the one before it, so it begins anew.
        if (known && known.currency !== next.currency) await dropSubscriptions(db, site.id, [name]);
        await saveSubscription(db, site.id, next, item.at, now);
        took.accepted++;
      }
      said.add(item); rows.set(name, { source: "server", told_at: item.at, account_id: owner.account });
      if (owner.account) accounts.add(owner.account);
    }
    // The last word about each, so that an older one that comes later is known to be older.
    const last = new Map([...said].map(({ id, at }) => [nameOf(id), at]));
    if (last.size) await db.query("update frondsight.subscriptions s set told_at = t.at from unnest($2::text[], $3::timestamptz[]) as t (id, at) where s.site_id = $1 and s.id = t.id", [site.id, [...last.keys()], [...last.values()]]);
    for (const id of [...accounts].sort()) await touchAccount(db, site.id, { id, trusted: true, user: owners.isUser(id) });
    return { ...took, errors: inOrder(errors, wrong, refused), ...(refused.length ? { refused: refused[0].message } : {}) };
  });
  if (stored.unknownVisits) skip(site.id, "property:visit", now, stored.unknownVisits);
  return result(stored);
}

/** What is not said stays as it was, but for an end that is still to come: a state without one says that it goes on. */
function shape(id: string, { status, currency, said, interval, plan, at, dates }: Checked, monthly: number, old: Subscription | undefined, accountId: string | null, customerId: string | null): Subscription {
  const before = <T>(value: T | null | undefined) => value ?? null, endsAt = status === "ended" ? null : before(dates.endsAt), ended = status === "ended" ? dates.endedAt ?? before(old?.endedAt) ?? (dates.endsAt && dates.endsAt <= at ? dates.endsAt : at) : null;
  const startedAt = dates.startedAt ?? old?.startedAt ?? (ended && ended < at ? ended : at), length = interval ?? old?.props?.interval;
  return {
    id, source: "server", accountId, customerId: customerId ?? before(old?.customerId), plan: plan ?? before(old?.plan), status, currency: said || !old ? currency : old.currency, monthly, startedAt, trialEndsAt: dates.trialEndsAt ?? before(old?.trialEndsAt),
    // Whoever says when it ends has heard that it was called off, and the first time that this was said is when.
    canceledAt: endsAt || ended ? before(old?.canceledAt) ?? (endsAt ? at : null) : null, endsAt, endedAt: ended, pausedAt: status === "paused" ? (old?.status === "paused" ? before(old.pausedAt) : at) : null,
    byDates: true, props: length ? { interval: length } : {},
  };
}
/** What makes two states the same. */
const facts = ({ accountId, customerId, plan, status, currency, monthly, startedAt, trialEndsAt, canceledAt, endsAt, endedAt, props }: Subscription) =>
  JSON.stringify([accountId, customerId ?? null, plan, status, currency, round(monthly, 4), startedAt, trialEndsAt ?? null, canceledAt ?? null, endsAt ?? null, endedAt ?? null, props?.interval ?? null]);

/** Takes one out with everything that it told, or says why not. The month stays as it was, see drop.ts. */
export async function dropSubscription(site: Site, id: string): Promise<{ status: 200 | 404 | 409; message: string }> {
  return tx(async (db: Queryable) => {
    await inServerTurn(db, site.id);
    const names = namesOf(nameOf(id)), rows = (await db.query("select id, source from frondsight.subscriptions where site_id = $1 and id = any($2) for update", [site.id, names])).rows, own = rows.find(row => row.source === "server"), other = rows.find(row => row.source !== "server");
    if (own) { await dropSubscriptions(db, site.id, [own.id]); return { status: 200, message: "" }; }
    return other ? { status: 409, message: `${other.source === "sync" ? "Your database tells" : `${PROVIDERS[other.source as Provider] ?? "A provider"} tells`} us this subscription, and would bring it back. Take it out there.` } : { status: 404, message: "There is no subscription with this id." };
  }, { slow: true });
}
