"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { HISTORY_MONTHS } from "@/lib/billing/plans.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { dropTotals, wouldGo } from "@/lib/history/totals.ts";
import { run } from "./run.ts";

const monthsOf = (value: unknown): number | null => {
  const months = Number(value);
  if (!Number.isInteger(months) || months < 0 || months > 120) throw new Error("Choose how long visits and events are kept.");
  return months || null;
};
const named = (typed: unknown, name: string) => { if (typeof typed !== "string" || typed.trim() !== name) throw new Error(`Write "${name}" to confirm.`); };

/** How many visits would be deleted after a change, for the question that stands before it. */
export const whatGoes = async (siteId: string, months: number) => run(async () => { const { site } = await openSite(siteId, "plan"); return { goes: await wouldGo(site, monthsOf(months)) }; });

/** `typed` is the name of the site. It is needed when visits go that would stay otherwise. */
export const saveKeep = async (siteId: string, { months: wanted, totals, typed }: { months: number; totals: boolean; typed?: string }) => run(async () => {
  const { site } = await openSite(siteId, "plan"), months = monthsOf(wanted);
  // A site from before the install had many customers keeps what it has.
  if (hosted() && (months ?? Infinity) > HISTORY_MONTHS && months !== site.retention_months) throw new Error(`Visits and events are kept for at most ${HISTORY_MONTHS} months.`);
  if ((months ?? Infinity) < (site.retention_months ?? Infinity) && (await wouldGo(site, months))?.visits) named(typed, site.name);
  await sql("update frondsight.sites set retention_months = $2, keep_totals = $3 where id = $1", [site.id, months, totals === true]);
  forgetSite(site.id); refresh();
});

/** Takes away the totals of days whose visits are gone. Nothing can make them again. */
export const deleteTotals = async (siteId: string, typed: string) => run(async () => {
  const { site } = await openSite(siteId, "remove");
  named(typed, site.name);
  await dropTotals(site.id); refresh();
});
