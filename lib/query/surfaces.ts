import type { Site } from "../core/sites.ts";
import { askOne } from "./ask.ts";
import { productTotals } from "./accounts.ts";
import { listRows, outcomes } from "./outcomes.ts";
import type { Range } from "./range.ts";
import { recurringTotals } from "./recurring.ts";
import { webOverview } from "./web.ts";

export interface SurfaceBridge {
  productGroup: string;
  range: { key: string; label: string; from: string; to: string };
  marketing: {
    siteId: string;
    name: string;
    visitors: number;
    visits: number;
    pageviews: number;
    leads: number;
    signups: number;
    topChannels: { label: string; visitors: number; leads: number; signups: number }[];
    topLandingPages: { label: string; visitors: number }[];
  };
  product: {
    siteId: string;
    name: string;
    currency: string;
    accountNoun: string;
    activeAccounts: number;
    newAccounts: number;
    payingAccounts: number;
    recurringRevenue: number;
    revenue: number;
    topEvents: { label: string; visitors: number; events: number }[];
  };
  bridge: {
    visitToActiveAccountRate: number | null;
    visitorToNewAccountRate: number | null;
    signupToPayingRate: number | null;
  };
}

const ratio = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 10_000) / 10_000 : null);

/**
 * Cross-surface summary combining Marketing acquisition metrics with paired Product Portal activation & revenue metrics
 * over the same date range.
 */
export async function surfaceBridge(marketingSite: Site, productSite: Site, range: Range): Promise<SurfaceBridge> {
  const [mktWeb, mktOutcomes, prodTotals, prodRecurring, prodOutcomes, newAccountsRow, mktLanding, prodEvents] = await Promise.all([
    webOverview(marketingSite, range),
    outcomes(marketingSite, range, { by: ["channel"] }),
    productTotals(productSite, range.from, range.to),
    recurringTotals(productSite, range),
    outcomes(productSite, range),
    askOne<{ n: number }>(
      productSite.id,
      "select count(*)::int as n from frondsight.accounts where site_id = $1 and not excluded and coalesce(created_at, first_seen_at) >= $2 and coalesce(created_at, first_seen_at) < $3",
      [productSite.id, range.from, range.to],
    ),
    listRows(marketingSite, range, "entry", { limit: 5 }),
    listRows(productSite, range, "event", { limit: 5 }),
  ]);

  const mktChannels = await listRows(marketingSite, range, "channel", { limit: 5, brought: mktOutcomes.by.get("channel") });
  const payingAccounts = prodRecurring.totals.payers || prodTotals.paying;
  const newAccounts = newAccountsRow?.n ?? prodOutcomes.totals.signups;
  const marketingSignups = mktOutcomes.totals.signups;
  const signupBase = marketingSignups > 0 ? marketingSignups : newAccounts;

  return {
    productGroup: marketingSite.product_group || productSite.product_group || marketingSite.name,
    range: { key: range.key, label: range.label, from: range.from.toISOString(), to: range.to.toISOString() },
    marketing: {
      siteId: marketingSite.id,
      name: marketingSite.name,
      visitors: mktWeb.totals.visitors,
      visits: mktWeb.totals.visits,
      pageviews: mktWeb.totals.pageviews,
      leads: mktOutcomes.totals.leads,
      signups: marketingSignups,
      topChannels: mktChannels.map(row => ({
        label: row.value,
        visitors: row.visitors,
        leads: row.brought?.leads ?? 0,
        signups: row.brought?.signups ?? 0,
      })),
      topLandingPages: mktLanding.map(row => ({
        label: row.value,
        visitors: row.visitors,
      })),
    },
    product: {
      siteId: productSite.id,
      name: productSite.name,
      currency: productSite.currency,
      accountNoun: productSite.account_noun,
      activeAccounts: prodTotals.active,
      newAccounts,
      payingAccounts,
      recurringRevenue: Math.round(prodRecurring.totals.closing * 100) / 100,
      revenue: Math.round(prodOutcomes.totals.revenue * 100) / 100,
      topEvents: prodEvents.map(row => ({
        label: row.value,
        visitors: row.visitors,
        events: row.extra ?? 0,
      })),
    },
    bridge: {
      visitToActiveAccountRate: ratio(prodTotals.active, mktWeb.totals.visits),
      visitorToNewAccountRate: ratio(newAccounts, mktWeb.totals.visitors),
      signupToPayingRate: ratio(payingAccounts, signupBase),
    },
  };
}
