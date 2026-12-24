import { domainToASCII } from "node:url";
import { outOfLists } from "../auth/rights.ts";
import { HISTORY_MONTHS } from "../billing/plans.ts";
import { ICON } from "../chores/icons.ts";
import { runSoon } from "../chores/soon.ts";
import { sql, tx, type Queryable } from "../core/db.ts";
import { hosted } from "../core/env.ts";
import { forgetKept } from "../core/kept.ts";
import { randomId, randomToken } from "../core/secret.ts";
import { forgetSite, type Site } from "../core/sites.ts";
import { countAgain, moneyChanged } from "../money/counted.ts";
import { endSearch } from "../search/connection.ts";
import { roomFor } from "./caps.ts";
import { closeSite } from "./close.ts";

/** Making, changing and deleting a site, the same for a form and for a program. Who may do it, whoever calls this has asked already. */

const word = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
/** As many domains as a site can have. */
export const DOMAINS = 20;

/** Domains as browsers write them, out of a text or a list. */
export function hostnamesOf(value: unknown): string[] {
  const hosts = String(value ?? "").split(/[\s,]+/).filter(Boolean).map(host => host.replace(/^https?:\/\//i, "").replace(/[/:].*$/, "").replace(/^www\./i, "").toLowerCase());
  // Browsers write å, ä and ö in a domain as xn--, so that is how it is kept and compared.
  const kept = hosts.map(host => { const plain = domainToASCII(host); if (!/^[a-z0-9.-]+$/.test(plain)) throw new Error(`"${host}" is not a domain.`); return plain; });
  return [...new Set(kept)].slice(0, DOMAINS);
}
/** What this runtime calls a time zone. Every name of the same one gives the same. */
const zoneCalled = (name: string): string | undefined => { try { return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone; } catch { return undefined; } };
/**
 * A time zone by a name that the database knows, because retention, accounts and others work out their days there. Browsers go on calling some by
 * the old name, such as Asia/Calcutta for all of India, and the lists of many servers only have the new one, Asia/Kolkata.
 */
export async function timezoneOf(value: unknown): Promise<string> {
  const zone = word(value, 60) || "UTC", called = zoneCalled(zone);
  if (!called) throw new Error(`"${zone}" is not a time zone. Write it like Europe/Stockholm.`);
  const known = (await sql<{ name: string }>("select name from pg_timezone_names where name !~ '^(posix|right)/' order by name")).map(({ name }) => name), found = known.includes(zone) ? zone : known.find(name => zoneCalled(name) === called);
  if (!found) throw new Error(`The database does not know the time zone "${zone}". Choose another one with the same clock.`);
  return found;
}
export function currencyOf(value: unknown): string {
  const code = word(value, 60).toUpperCase();
  try { new Intl.NumberFormat("en", { style: "currency", currency: code }); return code; } catch { throw new Error("Write the currency as three letters, such as EUR."); }
}
export function siteName(value: unknown): string { const name = word(value, 60); if (!name) throw new Error("Give the site a name."); return name; }

export interface NewSite { name: string; hostnames: string[]; timezone: string; currency: string; noun?: string }
/** Adds a site to a workspace and says its id. `check` looks at what has to be true at that moment, in the same transaction. */
export async function addSite(workspaceId: string, { name, hostnames, timezone, currency, noun = "account" }: NewSite, check?: (db: Queryable) => Promise<void>): Promise<string> {
  // The id stands on every page of the website, so with many customers it says nothing about them.
  const id = hosted() ? randomId(12) : `${name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "site"}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
  // A site of today converts what comes in another currency. Those from before keep what they were set to.
  await tx(async db => {
    await roomFor("sites", workspaceId, db); await check?.(db);
    await db.query("insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_noun, retention_months, convert) values ($1, $2, $3, $4, $5, $6, $7, $8, true)", [id, workspaceId, name, hostnames, timezone, currency, noun, hosted() ? HISTORY_MONTHS : null]);
  });
  await runSoon(ICON, id);
  return id;
}

const COLUMNS = ["name", "hostnames", "timezone", "currency", "account_noun", "signup_event", "account_label_prop", "account_link_template", "privacy_guard", "retention_months", "short_days", "aim", "convert"] as const;
export type Stored = Partial<Record<(typeof COLUMNS)[number], unknown>>;
/** Stores what is given and leaves the rest. Another currency counts every amount again. `more` belongs to the same transaction. */
export async function storeSite(site: Site, values: Stored, more?: (db: Queryable) => Promise<unknown>): Promise<void> {
  const names = COLUMNS.filter(name => values[name] !== undefined);
  const counts = await tx(async db => {
    const { rows: [was] } = await db.query("select currency, convert from frondsight.sites where id = $1 for update", [site.id]);
    if (names.length) await db.query(`update frondsight.sites set ${names.map((name, i) => `${name} = $${i + 2}`).join(", ")} where id = $1`, [site.id, ...names.map(name => values[name])]);
    await more?.(db);
    const { currency = was.currency, convert = was.convert } = values as { currency?: string; convert?: boolean };
    if (was.currency === currency && was.convert === convert) return null;
    await moneyChanged(db, site.id, was.currency, currency); return { convert };
  });
  forgetSite(site.id);
  if (values.hostnames && (values.hostnames as string[])[0] !== site.hostnames[0]) await runSoon(ICON, site.id);
  // A small site is right at once. The rest of a large one follows in the background.
  if (counts) { if (counts.convert) await runSoon("rates", null); await countAgain(site.id, { forMs: 3_000 }); await runSoon("money", site.id); forgetKept(site.id); }
}

/** Ends a site. A service closes it and keeps it for some days, in case it was a mistake. `by` is who did it, for the mail about it. */
export async function endSite(site: Pick<Site, "id">, by?: string): Promise<void> {
  if (hosted()) return closeSite(site.id, by);
  await tx(async db => { await outOfLists(db, [site.id]); await endSearch(db, { sites: [site.id] }); await db.query("delete from frondsight.sites where id = $1", [site.id]); }); forgetSite(site.id);
}
