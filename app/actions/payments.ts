"use server";
import { after } from "next/server";
import { refresh } from "next/cache";
import { openSite, staysOutside } from "@/lib/auth/access.ts";
import { can } from "@/lib/auth/roles.ts";
import { hosted } from "@/lib/core/env.ts";
import { connectStripe, disconnectStripe, saveStripeSecret } from "@/lib/stripe/connect.ts";
import { chooseProducts, readAgain } from "@/lib/payments/again.ts";
import { askProviderSoon, connectProvider, disconnectProvider, saveHookSecret, staysOut } from "@/lib/payments/connect.ts";
import { oldIn } from "@/lib/payments/held.ts";
import { MOST } from "@/lib/payments/sold.ts";
import { areDifferent, countBoth, countOnce } from "@/lib/payments/twice.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { askStripeSoon, readStripe, readStripeSoon } from "@/lib/stripe/run.ts";
import { run, word } from "./run.ts";

/** What becomes of the payments that are here when the key is that of another account. Taking them out deletes them for good, and that is more than to connect something. */
const oldOf = async (siteId: string, form: FormData) => { const old = oldIn(form.get("old")); if (old === "drop") await openSite(siteId, "remove"); return old; };

/** The Stripe account that belongs to a site: what its own customers pay. A service reads it in the background, and starts nothing here. */

export const linkStripe = async (siteId: string, form: FormData) => run(async () => {
  const { member, site } = await openSite(siteId, "share"), old = await oldOf(siteId, form), other = await connectStripe(site.id, word(form.get("key"), 300), undefined, old, false, member.id);
  // The payments that are here belong to another account. Nothing has changed yet, and somebody says first what becomes of them.
  if (other) return { ...other, keeps: !can(member.role, "remove") };
  // Years of payments can take minutes, so they are read after the answer. The page shows how far it got.
  if (!hosted()) after(() => readStripeSoon(site.id).catch(error => console.error("[frondsight] first read from Stripe failed:", error.message)));
  refresh();
});
/** `later` says that it is asked in the background. */
export const askStripe = async (siteId: string) => run(async () => {
  const { site } = await openSite(siteId, "share");
  await askStripeSoon(site.id);
  if (hosted()) { refresh(); return { busy: false, later: true }; }
  const round = await readStripe(site.id, { forMs: 20_000 }); refresh();
  if (round.error) throw new Error(round.error);
  return { busy: !!round.skipped, later: false };
});
export const unlinkStripe = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "share", { locked: "fine" }); await disconnectStripe(site.id); refresh(); });

/** The secret of a webhook, for who wants payments the moment they happen. */
export const saveStripe = async (siteId: string, form: FormData) => run(async () => {
  const { site } = await openSite(siteId, "share", { locked: "fine" }), secret = word(form.get("secret"), 200);
  // Taking the secret away goes without a plan, a new one does not.
  if (secret) await openSite(siteId, "share");
  await saveStripeSecret(site.id, secret || null); refresh();
});

/** The other companies that take payments, such as Polar or Paddle. All of them are read in the background. */
export const linkProvider = async (siteId: string, provider: string, form: FormData) => run(async () => {
  const { member, site } = await openSite(siteId, "share"), given = Object.fromEntries([...form].filter(([, value]) => typeof value === "string")), old = await oldOf(siteId, form);
  if (staysOutside(member)) await staysOut(provider, given.shop);
  const other = await connectProvider(site.id, provider, given, member.id, await requestOrigin(), old);
  if (other) return { ...other, keeps: !can(member.role, "remove") };
  refresh();
});
export const askProvider = async (siteId: string, provider: string) => run(async () => { const { site } = await openSite(siteId, "share"); await askProviderSoon(site.id, provider); refresh(); });
export const unlinkProvider = async (siteId: string, provider: string) => run(async () => { const { site } = await openSite(siteId, "share", { locked: "fine" }); await disconnectProvider(site.id, provider); refresh(); });
export const saveProviderSecret = async (siteId: string, provider: string, form: FormData) => run(async () => { const { site } = await openSite(siteId, "share"); await saveHookSecret(site.id, provider, word(form.get("secret"), 400)); refresh(); });

/** Everything since the first day once more, for Stripe and for the others alike. */
export const readEverythingAgain = async (siteId: string, provider: string) => run(async () => {
  const { site } = await openSite(siteId, "share"); await readAgain(site.id, provider);
  if (provider === "stripe" && !hosted()) after(() => readStripeSoon(site.id).catch(error => console.error("[frondsight] reading Stripe again failed:", error.message)));
  refresh();
});

const idsIn = (value: unknown): string[] => (Array.isArray(value) ? value.slice(0, MOST).filter((id): id is string => typeof id === "string") : []);
/** Which products of an account count here. What somebody leaves out goes, and it comes back from the provider when they tick it again, so this is no more than to connect. Somebody who is in for some sites chooses only from an account that they connected themselves. */
export const saveProducts = async (siteId: string, provider: string, given: { shown: string[]; ticked: string[]; nameless: boolean }) => run(async () => {
  const { member, site } = await openSite(siteId, "share"), reads = await chooseProducts(site.id, provider, { shown: idsIn(given?.shown), ticked: idsIn(given?.ticked), nameless: given?.nameless === true }, member);
  if (reads && provider === "stripe" && !hosted()) after(() => readStripeSoon(site.id).catch(error => console.error("[frondsight] reading some products of Stripe failed:", error.message)));
  refresh(); return { reads };
});

/** A payment that one's own server or database tells of as well. Whoever may connect a provider says which of the two counts, and it can be taken back. */
export const countOnlyTheirs = async (siteId: string, past: boolean) => run(async () => { const { site } = await openSite(siteId, "share"); await countOnce(site, past === true); refresh(); });
export const countBothAgain = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "share"); await countBoth(site); refresh(); });
export const keepBoth = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "share"); await areDifferent(site); refresh(); });
