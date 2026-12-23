"use server";
import { after } from "next/server";
import { refresh } from "next/cache";
import { openSite } from "@/lib/auth/access.ts";
import { sql } from "@/lib/core/db.ts";
import { hosted } from "@/lib/core/env.ts";
import { encrypt } from "@/lib/core/secret.ts";
import { forgetSite } from "@/lib/core/sites.ts";
import { limits } from "@/lib/ingest/ratelimit.ts";
import { connectStripe, disconnectStripe } from "@/lib/stripe/connect.ts";
import { readStripe, readStripeSoon } from "@/lib/stripe/run.ts";
import { run, word } from "./run.ts";

/** The Stripe account that belongs to a site: what its own customers pay. A service reads it in the background, and starts nothing here. */

export const linkStripe = async (siteId: string, form: FormData) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  // Every key is tried with a few requests to Stripe.
  if (hosted() && !limits.connect.allow(site.workspace_id)) throw new Error("Too many tries. Wait a minute and try again.");
  await connectStripe(site.id, word(form.get("key"), 300));
  // Years of payments can take minutes, so they are read after the answer. The page shows how far it got.
  if (!hosted()) after(() => readStripeSoon(site.id).catch(error => console.error("[frondsight] first read from Stripe failed:", error.message)));
  refresh();
});
/** `later` says that it is asked in the background. */
export const askStripe = async (siteId: string) => run(async () => {
  const { site } = await openSite(siteId, "admin");
  if (hosted()) { await sql("update frondsight.stripe_connections set asked_at = null where site_id = $1", [site.id]); refresh(); return { busy: false, later: true }; }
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
