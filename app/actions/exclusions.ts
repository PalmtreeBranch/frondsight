"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { sql } from "@/lib/core/db.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { asShown, readLeftOut, type LeftKind } from "@/lib/ingest/left-out.ts";
import { howMany, startRemoval, stopRemoval, wantEvents, wantVisits } from "@/lib/ingest/remove.ts";
import { isMode, setShield } from "@/lib/ingest/shield.ts";
import { NONE, readFilters } from "@/lib/query/filters.ts";
import { run, word } from "./run";

/** Stores what a site does not count. It holds from now on, and what was counted before stays. */
export async function saveExclusions(siteId: string, lists: Record<LeftKind, string>) {
  return run(async () => {
    const { site } = await openSite(siteId, "manage"), wanted = readLeftOut({ paths: lists?.paths, addresses: lists?.addresses, countries: lists?.countries, hosts: lists?.hosts });
    await sql("update frondsight.sites set left_out = $2 where id = $1", [site.id, wanted]); forgetSite(site.id);
    refresh();
  });
}

/** Turns the protection from made-up visits on or off, or leaves it to itself. */
export const switchShield = async (siteId: string, mode: string) => run(async () => {
  const { site } = await openSite(siteId, "manage");
  if (!isMode(mode)) throw new Error("Choose Automatic, On or Off.");
  await setShield(site.id, mode); refresh();
});

export interface WhichVisits { from: string; to: string; service: string; country: string; page: string; host: string; short: boolean }
/** The form in words that the reports know. */
function visitsIn(site: Parameters<typeof wantVisits>[0], given: WhichVisits) {
  const field = (name: "service" | "country" | "page" | "host") => word(given?.[name], 300), country = field("country"), service = field("service"), page = field("page");
  const [code] = readLeftOut({ paths: "", addresses: "", countries: country, hosts: "" }).countries ?? [];
  const filters = readFilters({ service: /^direct$/i.test(service) ? NONE : service, country: code ?? "", page: page && asShown(/^https?:|^\//i.test(page) ? page : `/${page}`), host: field("host").replace(/^https?:\/\//i, "").split("/")[0].toLowerCase() });
  return wantVisits(site, { from: given?.from, to: given?.to, filters, short: given?.short === true });
}
/** How many visits fit, before anybody decides. */
export const countVisits = async (siteId: string, given: WhichVisits) => run(async () => { const { site } = await openSite(siteId, "manage"); return { said: (await howMany(site, visitsIn(site, given).want)).said }; });
/** Takes them out for good. The name of the site is typed, because nothing brings them back. */
export const removeVisits = async (siteId: string, given: WhichVisits, typed: string) => run(async () => {
  const { site } = await openSite(siteId, "delete");
  if (word(typed, 100) !== site.name) throw new Error(`Write "${site.name}" to confirm.`);
  await startRemoval(site, visitsIn(site, given)); refresh();
});
export const stopRemoving = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "delete"); await stopRemoval(site.id); refresh(); });

export interface WhichEvents { name: string; from: string; to: string }
export const countEvents = async (siteId: string, given: WhichEvents) => run(async () => { const { site } = await openSite(siteId, "manage"); return { said: (await howMany(site, wantEvents(site, given ?? {}).want)).said }; });
/** Takes one event out between two days. */
export const deleteEvents = async (siteId: string, given: WhichEvents, typed: string) => run(async () => {
  const { site } = await openSite(siteId, "delete"), wanted = wantEvents(site, given ?? {});
  if (word(typed, 200) !== wanted.want.name) throw new Error(`Write "${wanted.want.name}" to confirm.`);
  await startRemoval(site, wanted); refresh();
});
