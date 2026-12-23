"use server";
import { after } from "next/server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { encrypt } from "@/lib/core/secret.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { connectStripe, disconnectStripe } from "@/lib/stripe/connect.ts";
import { askProviderSoon, connectProvider, disconnectProvider, saveHookSecret } from "@/lib/payments/connect.ts";
import { oldIn } from "@/lib/payments/held.ts";
import { areDifferent, countBoth, countOnce } from "@/lib/payments/twice.ts";
import { requestOrigin } from "@/lib/origin.ts";
import { askStripeSoon, readStripe, readStripeSoon } from "@/lib/stripe/run.ts";
import { run, word } from "./run.ts";

/** The Stripe account that belongs to a site: what its own customers pay. A service reads it in the background, and starts nothing here. */

export const linkStripe = async (siteId: string, form: FormData) => run(async () => {
  const { site } = await openSite(siteId, "admin"), other = await connectStripe(site.id, word(form.get("key"), 300), undefined, oldIn(form.get("old")));
  // The payments that are here belong to another account. Nothing has changed yet, and somebody says first what becomes of them.
  if (other) return other;
  // Years of payments can take minutes, so they are read after the answer. The page shows how far it got.
  if (!hosted()) after(() => readStripeSoon(site.id).catch(error => console.error("[frondsight] first read from Stripe failed:", error.message)));
  refresh();
});
/** `later` says that it is asked in the background. */
export const askStripe = async (siteId: string) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  await askStripeSoon(site.id);
  if (hosted()) { refresh(); return { busy: false, later: true }; }
  const round = await readStripe(site.id, { forMs: 20_000 }); refresh();
  if (round.error) throw new Error(round.error);
  return { busy: !!round.skipped, later: false };
});
export const unlinkStripe = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "admin", { locked: "fine" }); await disconnectStripe(site.id); refresh(); });

/** The secret of a webhook, for who wants payments the moment they happen. */
export const saveStripe = async (siteId: string, form: FormData) => run(async () => {
  const { site } = await openSite(siteId, "admin", { locked: "fine" }), secret = word(form.get("secret"), 200);
  // Taking the secret away goes without a plan, a new one does not.
  if (secret) await openSite(siteId, "admin");
  if (secret && !secret.startsWith("whsec_")) throw new Error("The signing secret starts with whsec_. Copy it from the webhook in Stripe.");
  await sql("update frondsight.sites set stripe_secret_enc = $2 where id = $1", [site.id, secret ? encrypt(secret) : null]);
  // What was heard so far came from the former endpoint.
  await sql("delete from frondsight.signals where site_id = $1 and kind like 'stripe%'", [site.id]);
  forgetSite(site.id); refresh();
});

/** The other companies that take payments, such as Polar or Paddle. All of them are read in the background. */
export const linkProvider = async (siteId: string, provider: string, form: FormData) => run(async () => {
  const { member, site } = await openSite(siteId, "admin");
  const other = await connectProvider(site.id, provider, Object.fromEntries([...form].filter(([, value]) => typeof value === "string")), member.id, await requestOrigin(), oldIn(form.get("old")));
  if (other) return other;
  refresh();
});
export const askProvider = async (siteId: string, provider: string) => run(async () => { const { site } = await openSite(siteId, "admin"); await askProviderSoon(site.id, provider); refresh(); });
export const unlinkProvider = async (siteId: string, provider: string) => run(async () => { const { site } = await openSite(siteId, "admin", { locked: "fine" }); await disconnectProvider(site.id, provider); refresh(); });
export const saveProviderSecret = async (siteId: string, provider: string, form: FormData) => run(async () => { const { site } = await openSite(siteId, "admin"); await saveHookSecret(site.id, provider, word(form.get("secret"), 400)); refresh(); });

/** A payment that one's own server or database tells of as well. Whoever may connect a provider says which of the two counts, and it can be taken back. */
export const countOnlyTheirs = async (siteId: string, past: boolean) => run(async () => { const { site } = await openSite(siteId, "share"); await countOnce(site, past === true); refresh(); });
export const countBothAgain = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "share"); await countBoth(site); refresh(); });
export const keepBoth = async (siteId: string) => run(async () => { const { site } = await openSite(siteId, "share"); await areDifferent(site); refresh(); });
