"use server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { howMany, startRemoval, wantPayments } from "@/lib/ingest/remove.ts";
import { countAgain, countAllAgain, dropPayment } from "@/lib/payments/drop.ts";
import { run, word } from "./run";

const GONE = "This payment is not here any more.";
/** Takes one payment out, with its refunds. */
export const takeOutPayment = async (siteId: string, event: string) => run(async () => {
  const { site } = await openSite(siteId, "remove");
  if (!(await dropPayment(site, { event: word(event, 20) }))) throw new Error(GONE);
  refresh();
});
/** Lets one count again that a payment company or a database still tells of. */
export const countPaymentAgain = async (siteId: string, event: string) => run(async () => {
  const { site } = await openSite(siteId, "remove");
  if (!(await countAgain(site, word(event, 20)))) throw new Error(GONE);
  refresh();
});
/** The same for everything that somebody took out. A long list goes in steps, and `left` says how many are still to come. */
export const countAllPaymentsAgain = async (siteId: string) => run(async () => {
  const { site } = await openSite(siteId, "remove"), left = await countAllAgain(site);
  refresh();
  return { left };
});

export interface WhichPayments { from: string; to: string; source: string; account: string }
const wanted = (site: Parameters<typeof wantPayments>[0], given: WhichPayments) => wantPayments(site, { from: word(given?.from, 40), to: word(given?.to, 40), source: word(given?.source, 40), account: word(given?.account, 300) });
/** How many payments fit and what they come to, before anybody decides. */
export const countPayments = async (siteId: string, given: WhichPayments) => run(async () => { const { site } = await openSite(siteId, "manage"); return { said: (await howMany(site, (await wanted(site, given)).want)).said }; });
export const removePayments = async (siteId: string, given: WhichPayments, typed: string) => run(async () => {
  const { site } = await openSite(siteId, "remove");
  if (word(typed, 100) !== site.name) throw new Error(`Write "${site.name}" to confirm.`);
  await startRemoval(site, await wanted(site, given)); refresh();
});
