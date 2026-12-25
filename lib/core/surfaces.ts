import { domainToASCII } from "node:url";
import { HISTORY_MONTHS } from "../billing/plans.ts";
import { tx } from "./db.ts";
import { hosted } from "./env.ts";
import { randomId, randomToken } from "./secret.ts";
import { forgetSite, type RouteRules, type SiteSurface } from "./sites.ts";
import { readRouteRules } from "../ingest/left-out.ts";
import { roomFor } from "../workspace/caps.ts";

export const SURFACES = ["both", "marketing", "product"] as const;
export type SplitMode = "subdomain" | "path";

export function readSurface(value: unknown): SiteSurface {
  return value === "marketing" || value === "product" || value === "both" ? value : "both";
}

export function cleanWord(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

export function parseHostnames(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(item => String(item ?? "")).join(",") : String(value ?? "");
  const hosts = raw.split(/[\s,]+/).filter(Boolean).map(host => host.replace(/^https?:\/\//i, "").replace(/[/:].*$/, "").replace(/^www\./i, "").toLowerCase());
  const kept = hosts.map(host => { const plain = domainToASCII(host); if (!/^[a-z0-9.-]+$/.test(plain)) throw new Error(`"${host}" is not a domain.`); return plain; });
  return [...new Set(kept)].slice(0, 20);
}

export function parseTimezone(value: unknown): string {
  const zone = cleanWord(value, 60) || "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return zone; } catch { throw new Error(`"${zone}" is not a time zone. Write it like Europe/Stockholm.`); }
}

export function parseCurrency(value: unknown): string {
  const code = cleanWord(value, 3).toUpperCase();
  try { new Intl.NumberFormat("en", { style: "currency", currency: code }); return code; } catch { throw new Error("Write the currency as three letters, such as EUR."); }
}

export function makeSiteId(name: string): string {
  return hosted()
    ? randomId(12)
    : `${name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "site"}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
}

/** Normalizes portal path prefixes so `/portal` becomes `/portal/*` while keeping explicit globs intact. */
export function normalizeProductPaths(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(item => String(item ?? "")).join("\n") : String(value ?? "");
  const entries = raw.split(/[\n,;]/).map(item => item.trim()).filter(Boolean).map(item => {
    const cleaned = item.replace(/\/+$/, "") || "/";
    if (cleaned === "/" || cleaned.includes("*")) return cleaned;
    return `${cleaned}/*`;
  });
  return readRouteRules({ includePaths: entries }).includePaths ?? [];
}

/** Default overview aim for a surface when none is set explicitly. */
export const defaultAimForSurface = (surface: SiteSurface): string | null => (surface === "marketing" ? "signups" : surface === "product" ? "revenue" : null);

export interface CreateProductPairInput {
  workspaceId: string;
  productGroup: unknown;
  split?: unknown;
  marketingHostnames?: unknown;
  productHostnames?: unknown;
  productPaths?: unknown;
  timezone?: unknown;
  currency?: unknown;
  accountNoun?: unknown;
}

export interface CreatedProductPair {
  productGroup: string;
  split: SplitMode;
  marketingSiteId: string;
  productSiteId: string;
  marketingName: string;
  productName: string;
  marketingRouteRules: RouteRules;
  productRouteRules: RouteRules;
}

/**
 * Atomically creates a paired Marketing site + Product Portal site inside one transaction with `roomFor("sites", ..., 2)`.
 * Supports both subdomain splits (e.g. `site.com` + `app.site.com`) and same-domain path splits (e.g. `/` vs `/portal/*`).
 */
export async function createProductPair(input: CreateProductPairInput): Promise<CreatedProductPair> {
  const productGroup = cleanWord(input.productGroup, 60);
  if (!productGroup) throw new Error("Give the product a name.");
  const tz = parseTimezone(input.timezone);
  const curr = parseCurrency(input.currency || "EUR");
  const noun = cleanWord(input.accountNoun, 24).toLowerCase() || "account";
  const mktHosts = parseHostnames(input.marketingHostnames);
  const rawProdHosts = parseHostnames(input.productHostnames);
  const rawProdPaths = normalizeProductPaths(input.productPaths);

  const split: SplitMode = input.split === "path" || (input.split !== "subdomain" && rawProdPaths.length > 0 && rawProdHosts.length === 0) ? "path" : "subdomain";

  let marketingHostnames: string[];
  let productHostnames: string[];
  let marketingRouteRules: RouteRules;
  let productRouteRules: RouteRules;

  if (split === "subdomain") {
    if (!mktHosts.length) throw new Error("Enter at least one marketing domain, such as example.com.");
    if (!rawProdHosts.length) throw new Error("Enter at least one portal domain, such as app.example.com.");
    if (mktHosts.some(h => rawProdHosts.includes(h))) throw new Error("Marketing and portal domains must be different in subdomain mode. Use path split for a shared domain.");
    marketingHostnames = mktHosts;
    productHostnames = rawProdHosts;
    marketingRouteRules = readRouteRules({ includeHosts: mktHosts });
    productRouteRules = readRouteRules({ includeHosts: rawProdHosts });
  } else {
    if (!mktHosts.length) throw new Error("Enter the shared domain, such as example.com.");
    const paths = rawProdPaths.length ? rawProdPaths : ["/portal/*", "/app/*", "/dashboard/*"];
    marketingHostnames = mktHosts;
    productHostnames = mktHosts;
    marketingRouteRules = readRouteRules({ includeHosts: mktHosts, excludePaths: paths });
    productRouteRules = readRouteRules({ includeHosts: mktHosts, includePaths: paths });
  }

  const marketingName = `${productGroup.slice(0, 49)} Marketing`.trim();
  const productName = `${productGroup.slice(0, 52)} Portal`.trim();
  const marketingSiteId = makeSiteId(`${productGroup}-marketing`);
  const productSiteId = makeSiteId(`${productGroup}-portal`);
  const retention = hosted() ? HISTORY_MONTHS : null;

  await tx(async db => {
    await roomFor("sites", input.workspaceId, db, 2);
    await db.query(
      `insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_noun, retention_months, surface, product_group, route_rules, aim)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'marketing', $9, $10::jsonb, 'signups')`,
      [marketingSiteId, input.workspaceId, marketingName, marketingHostnames, tz, curr, noun, retention, productGroup, JSON.stringify(marketingRouteRules)],
    );
    await db.query(
      `insert into frondsight.sites (id, workspace_id, name, hostnames, timezone, currency, account_noun, retention_months, surface, product_group, route_rules, aim)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'product', $9, $10::jsonb, 'revenue')`,
      [productSiteId, input.workspaceId, productName, productHostnames, tz, curr, noun, retention, productGroup, JSON.stringify(productRouteRules)],
    );
  });

  forgetSite(marketingSiteId);
  forgetSite(productSiteId);

  return { productGroup, split, marketingSiteId, productSiteId, marketingName, productName, marketingRouteRules, productRouteRules };
}
