import type { Site } from "../core/sites.ts";
import { several } from "../format.ts";
import { ask, askOne, step } from "../query/ask.ts";
import { isoDate, localMidnight } from "../query/range.ts";
import { Wrong } from "../reports/wrong.ts";

/**
 * The file that tells Google Ads or Microsoft Advertising which clicks on ads became customers. We send it to nobody. Whoever
 * runs the ads uploads it, and it holds only visitors who agreed to be recognised, on a site that keeps the ids of clicks.
 */
export const CLICK_DAYS = 90;
const DAY = 86_400_000, MOST = 100_000, STEP = 5_000;
/** Whether a visit has an id for the file. It ends in a table that somebody may open in a spreadsheet, so it has to look like one. */
const RIGHT = "(s.click_ids ->> $4 ~ '^[A-Za-z0-9][A-Za-z0-9_-]{9,}$' and length(s.click_ids ->> $4) <= 500)";
export type ConversionPlatform = "google" | "microsoft";
/** Which id the file takes. Google names clicks from apps by two others, and this file has no column for them. */
const FILE: Record<ConversionPlatform, { label: string; column: string; id: string; others: string[] }> = {
  google: { label: "Google Ads", column: "Google Click ID", id: "gclid", others: ["gbraid", "wbraid"] },
  microsoft: { label: "Microsoft Advertising", column: "Microsoft Click ID", id: "msclkid", others: [] },
};
export const CONVERSIONS_NONE = "No customer of these days came from an ad with a kept click id.";
export const CONVERSIONS_OFF = "This site does not keep the click ids of ads. An admin can switch that on under Sources, Ad spend.";

export interface ConversionAsk {
  platform: ConversionPlatform;
  /** The first and the last day, as 2026-12-31, in the time zone of the site. The first is at most ninety days ago. */ from: string; to: string;
  /** What the two are called in the ad account, exactly. One without a name is left out. */ names?: { signup?: string | null; purchase?: string | null };
  /** Only for Google: everybody in the file agreed that Google gets data about them for ads, and to ads made for them. Only the customer knows whether the banner asked for both. */ consent?: boolean;
  now?: Date;
}
export interface ConversionFile {
  name: string; type: string; text: string;
  /** How many rows there are of each. Without any, there is nothing to upload, and `notes` says so. */ signups: number; purchases: number;
  /** Sentences for whoever takes the file. */ notes: string[];
}
interface Row { kind: "signup" | "purchase"; at: Date; amount: number | null; currency: string | null; click: string | null; back: boolean }

/** A name that the ad platform looks up. It must not turn into a formula when somebody opens the file. */
function nameOf(field: "signup" | "purchase", value: string | null | undefined): string | null {
  const name = (value ?? "").trim();
  if (!name) return null;
  if (name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name) || /^[=+\-@]/.test(name)) throw new Wrong("wrong_value", "Give the conversion the name that it has in the ad account: up to 100 letters, and none of = + - @ at the beginning.", { field });
  return name;
}
const midnight = (field: "from" | "to", day: string, after: number, zone: string): Date => {
  const [, year, month, date] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day) ?? [];
  if (!year || Number.isNaN(Date.parse(day))) throw new Wrong("wrong_value", "Give the days as 2026-12-31.", { field });
  return localMidnight(+year, +month, +date + after, zone);
};
const cell = (value: string | number | null) => (value === null ? "" : /[",\r\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value));
/** In UTC, and it says so itself. */
const time = (at: Date) => `${at.toISOString().slice(0, 19).replace("T", " ")}+0000`;

/**
 * One row for each new account and one for the first payment of each customer, with the last click on an ad of this platform in
 * the ninety days before. Whoever may export and see money may have it. Throws a sentence when something was asked that cannot be.
 */
export async function conversionFile(site: Site, { platform, from, to, names = { signup: "Signup", purchase: "Purchase" }, consent = false, now = new Date() }: ConversionAsk): Promise<ConversionFile> {
  if (!site.keep_click_ids) throw new Wrong("switched_off", CONVERSIONS_OFF);
  const { label, column, id, others } = FILE[platform], begin = midnight("from", from, 0, site.timezone), end = new Date(Math.min(midnight("to", to, 1, site.timezone).getTime(), now.getTime())), called = { signup: nameOf("signup", names.signup), purchase: nameOf("purchase", names.purchase) };
  const oldest = isoDate(new Date(now.getTime() - CLICK_DAYS * DAY), site.timezone);
  if (from < oldest) throw new Wrong("wrong_value", `Click ids are kept for ${CLICK_DAYS} days, so the first day can be ${oldest} at the earliest.`, { field: "from" });
  if (begin >= end) throw new Wrong("wrong_value", "The first day has to come before the last one, and before today is over.", { field: "to" });
  if (!called.signup && !called.purchase) throw new Wrong("missing", "Say what a signup or a purchase is called in the ad account.", { field: "purchase" });
  // The visits with a click are few beside all others, so everything begins with them. What somebody paid stays in the currency they paid in.
  const rows = await ask<Row>(site.id, `with clicks as materialized (
      select v.who, s.started_at as at, case when ${RIGHT} then s.click_ids ->> $4 end as click
      from frondsight.sessions s cross join lateral (values ('a:' || s.account_id), ('u:' || s.user_id)) v (who)
      where s.site_id = $1 and s.click_ids is not null and s.started_at >= $2::timestamptz - interval '${CLICK_DAYS} days' and s.started_at < $3 and starts_with(s.visitor_id, 'p') and (${RIGHT} or s.click_ids ?| $5) and v.who is not null),
    money as (select p.who, p.id, p.ts, p.amount, p.currency, sum(p.amount) over (partition by p.who, p.currency) as stayed from (
        select 'a:' || e.account_id as who, e.id, e.ts, coalesce(e.was, e.revenue) as amount, coalesce(e.was_currency, e.currency) as currency
        from frondsight.events e left join frondsight.accounts a on a.site_id = e.site_id and a.id = e.account_id
        where e.site_id = $1 and e.revenue is not null and e.account_id in (select substr(who, 3) from clicks where starts_with(who, 'a:')) and not coalesce(a.excluded, false)
        union all
        select 'u:' || e.user_id, e.id, e.ts, coalesce(e.was, e.revenue), coalesce(e.was_currency, e.currency) from frondsight.events e
        where e.site_id = $1 and e.revenue is not null and e.account_id is null and e.user_id in (select substr(who, 3) from clicks where starts_with(who, 'u:'))) p),
    done as (select 'signup' as kind, 'a:' || a.id as who, a.created_at as at, null::numeric as amount, null::text as currency, false as back from frondsight.accounts a
        where $6 and a.site_id = $1 and a.created_at >= $2 and a.created_at < $3 and not a.excluded
      union all
      select 'purchase', who, ts, amount, currency, stayed <= 0 from (select distinct on (who) who, ts, amount, currency, stayed from money where amount > 0 order by who, ts, id) f where $7 and ts >= $2 and ts < $3)
    select kind, at, amount::float8 as amount, currency, click, back from (
      select distinct on (d.kind, d.who) d.kind, d.who, d.at, d.amount, d.currency, d.back, c.click from done d join clicks c on c.who = d.who and c.at < d.at and c.at >= d.at - interval '${CLICK_DAYS} days'
      order by d.kind, d.who, (c.click is null), c.at desc) f
    order by at, who, kind limit ${MOST + 1}`, [site.id, begin, end, id, others, !!called.signup, !!called.purchase]);
  if (rows.length > MOST) throw new Wrong("too_large", `These are more than ${MOST.toLocaleString("en")} conversions, and ${label} takes no more at a time. Choose fewer days.`);

  const kept = rows.filter(({ click, back }) => click && !back), back = rows.filter(row => row.back).length, unnamed = rows.filter(row => !row.click && !row.back).length, granted = consent && platform === "google";
  const signups = kept.filter(({ kind }) => kind === "signup").length, head = [column, "Conversion Name", "Conversion Time", "Conversion Value", "Conversion Currency", ...(granted ? ["Ad User Data", "Ad Personalization"] : [])];
  return {
    name: `${platform}-conversions-${from}-to-${to}.csv`, type: "text/csv; charset=utf-8", signups, purchases: kept.length - signups,
    // Neither a mark for Excel at the beginning nor an apostrophe before anything, because a program reads it.
    text: ["Parameters:TimeZone=+0000", ...[head, ...kept.map(({ kind, at, amount, currency, click }) => [click, called[kind], time(at), amount, currency, ...(granted ? ["Granted", "Granted"] : [])])].map(row => row.map(cell).join(","))].join("\r\n") + "\r\n",
    notes: [
      ...(kept.length ? [] : [CONVERSIONS_NONE]),
      ...(back ? [`${several(back, "purchase was", "purchases were")} paid back and ${back === 1 ? "is" : "are"} left out.`] : []),
      ...(unnamed ? [`${several(unnamed, "conversion", "conversions")} came from ${unnamed === 1 ? "a click" : "clicks"} that ${label} names in a way this file has no column for (${others.join(" or ")}).`] : []),
    ],
  };
}

/** How many visits have an id of a click on an ad. */
export const countClickIds = async (siteId: string): Promise<number> => (await askOne<{ n: number }>(siteId, "select count(*)::int as n from frondsight.sessions where site_id = $1 and click_ids is not null", [siteId]))!.n;
/**
 * Empties the ids of clicks: all of them, right after the switch went off, or those of visits that began before `before`. What
 * is left when the time is up is done by the chore. The switch has to be off first, or new ones keep coming.
 */
export async function dropClickIds(siteId: string, { before = null, forMs = 5_000 }: { before?: Date | null; forMs?: number } = {}): Promise<{ gone: number; left: boolean }> {
  const started = performance.now();
  for (let gone = 0; ;) {
    const { rowCount } = await step(siteId, db => db.query(`update frondsight.sessions set click_ids = null where id = any(array(
      select id from frondsight.sessions where site_id = $1 and click_ids is not null and started_at < coalesce($2::timestamptz, 'infinity') order by started_at limit ${STEP}))`, [siteId, before]));
    gone += rowCount ?? 0;
    if ((rowCount ?? 0) < STEP) return { gone, left: false };
    if (performance.now() - started > forMs) return { gone, left: true };
  }
}
