import type { Reader } from "../auth/oauth.ts";
import type { Site } from "../core/sites.ts";
import { createProductPair } from "../core/surfaces.ts";
import { GUIDES, unifiedProductInstall } from "../install.ts";
import { resolveRange } from "../query/range.ts";
import { surfaceBridge } from "../query/surfaces.ts";
import { object } from "./args.ts";
import type { Schema } from "./types.ts";

export interface EnrichedSite {
  id: string;
  name: string;
  surface: Site["surface"];
  product_group: string | null;
  route_rules: Site["route_rules"];
  paired_site_id: string | null;
  hostnames: string[];
  timezone: string;
  currency: string;
}

/** Enriches a site row with surface metadata and paired_site_id strictly within the caller's authorized sites in the same workspace. */
export function enrichSite(site: Site, authorizedSites: Site[]): EnrichedSite {
  const sibling = site.product_group
    ? authorizedSites.find(item => item.id !== site.id && item.workspace_id === site.workspace_id && item.product_group === site.product_group && item.surface !== site.surface)
    : undefined;
  return {
    id: site.id,
    name: site.name,
    surface: site.surface,
    product_group: site.product_group,
    route_rules: site.route_rules ?? {},
    paired_site_id: sibling?.id ?? null,
    hostnames: site.hostnames,
    timezone: site.timezone,
    currency: site.currency,
  };
}

/** Resolves a paired Marketing + Product Portal pair strictly within the caller's authorized sites in the same workspace. */
export function resolveSurfacePair(sites: Site[], args: { product_group?: unknown; site?: unknown }): { marketing: Site; product: Site } | null {
  if (typeof args.site === "string" && args.site) {
    const chosen = sites.find(item => item.id === args.site);
    if (!chosen) throw new Error(`That site cannot be read here.`);
    if (!chosen.product_group) return null;
    const group = sites.filter(item => item.workspace_id === chosen.workspace_id && item.product_group === chosen.product_group);
    const marketing = group.find(item => item.surface === "marketing");
    const product = group.find(item => item.surface === "product");
    return marketing && product ? { marketing, product } : null;
  }

  if (typeof args.product_group === "string" && args.product_group.trim()) {
    const wanted = args.product_group.trim().toLowerCase();
    const byWs = new Map<string, { marketing?: Site; product?: Site }>();
    for (const item of sites) {
      if (item.product_group?.trim().toLowerCase() !== wanted) continue;
      const entry = byWs.get(item.workspace_id) ?? {};
      if (item.surface === "marketing" && !entry.marketing) entry.marketing = item;
      if (item.surface === "product" && !entry.product) entry.product = item;
      byWs.set(item.workspace_id, entry);
    }
    const complete = [...byWs.values()].filter((pair): pair is { marketing: Site; product: Site } => Boolean(pair.marketing && pair.product));
    if (complete.length === 1) return complete[0];
    if (complete.length > 1) throw new Error(`Multiple workspaces have product_group "${args.product_group}". Pass a site id instead.`);
    throw new Error(`No paired marketing + product sites found for product_group "${args.product_group}".`);
  }

  const groups = new Map<string, { name: string; marketing?: Site; product?: Site }>();
  for (const item of sites) {
    if (!item.product_group) continue;
    const key = `${item.workspace_id}\n${item.product_group}`;
    const entry = groups.get(key) ?? { name: item.product_group };
    if (item.surface === "marketing" && !entry.marketing) entry.marketing = item;
    if (item.surface === "product" && !entry.product) entry.product = item;
    groups.set(key, entry);
  }
  const complete = [...groups.values()].filter((pair): pair is { name: string; marketing: Site; product: Site } => Boolean(pair.marketing && pair.product));
  if (complete.length === 1) return { marketing: complete[0].marketing, product: complete[0].product };
  if (complete.length > 1) throw new Error(`Multiple product groups exist (${complete.map(pair => pair.name).join(", ")}). Pass product_group or site.`);
  return null;
}

export const COMPARE_SURFACES_DEF = {
  name: "compare_surfaces",
  title: "Compare marketing and product portal surfaces",
  description: "Compares paired Marketing acquisition metrics (visitors, visits, leads, signups, top channels, landing pages) with Product Portal activation & revenue metrics (active accounts, new accounts, paying accounts, recurring revenue, top events) and handoff conversion rates.",
  input: object({
    product_group: { type: "string", description: "Product group name pairing the Marketing and Portal sites." },
    site: { type: "string", description: "Either site id in a paired product group." },
    range: { type: "string", description: "Preset period such as 7d, 30d, 90d, 12m, month, year, or all. Defaults to 30d." },
    from: { type: "string", description: "Start date YYYY-MM-DD (used with to)." },
    to: { type: "string", description: "End date YYYY-MM-DD (used with from)." },
    versus: { type: "string", enum: ["before", "year", "none"], description: "Comparison period." },
  }) as Schema,
} as const;

export const SURFACE_INSTALL_GUIDE_DEF = {
  name: "surface_install_guide",
  title: "Get surface tracking & proxy install guide",
  description: "Returns drop-in tracker script, framework layout snippet, first-party proxy route, server SDK snippet, and strict CSP directives. Automatically generates a unified Marketing + Portal install when the site has a paired sibling.",
  input: object({
    product_group: { type: "string", description: "Product group name (for paired Marketing + Portal installs)." },
    framework: { type: "string", enum: ["next", "html", "vite", "nuxt", "svelte", "astro"], description: "Target web framework. Defaults to next." },
    split: { type: "string", enum: ["subdomain", "path"], description: "Override split mode between subdomain and path." },
  }) as Schema,
} as const;

export const CREATE_PRODUCT_SITES_DEF = {
  name: "create_product_sites",
  title: "Create paired Marketing + Portal sites",
  description: "Atomically creates two separate sites (Marketing + Product Portal) paired by product_group with server-side route guardrails and returns the unified install snippet. Requires sites:write scope.",
  input: object(
    {
      product_group: { type: "string", description: "Product name shared by both sites, e.g. Voca Solutions." },
      marketing_hostnames: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "Marketing website hostname(s), e.g. vocasolutions.com." },
      product_hostnames: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "Portal hostname(s) for subdomain split, e.g. app.vocasolutions.com." },
      product_paths: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "Portal path prefixes for same-domain split, e.g. ['/portal/*', '/app/*']." },
      timezone: { type: "string", description: "IANA time zone, e.g. Europe/Stockholm. Defaults to UTC." },
      currency: { type: "string", description: "Three-letter ISO currency code, e.g. EUR or USD. Defaults to EUR." },
      account_noun: { type: "string", description: "Customer entity noun, e.g. account, organization, workspace." },
    },
    ["product_group", "marketing_hostnames"],
  ) as Schema,
} as const;

const FRAMEWORKS = ["next", "html", "vite", "nuxt", "svelte", "astro"] as const;
type Framework = (typeof FRAMEWORKS)[number];

export async function runCompareSurfaces(reader: Reader, args: Record<string, any>) {
  const pair = resolveSurfacePair(reader.sites, { product_group: args.product_group, site: args.site });
  if (!pair) throw new Error("No paired marketing + product sites are available for this connection. Pair sites by setting the same product_group and distinct surfaces.");
  const range = resolveRange(
    {
      range: typeof args.range === "string" ? args.range : "30d",
      from: typeof args.from === "string" ? args.from : undefined,
      to: typeof args.to === "string" ? args.to : undefined,
      versus: typeof args.versus === "string" ? args.versus : undefined,
    },
    pair.marketing.timezone,
  );
  return surfaceBridge(pair.marketing, pair.product, range);
}

export function buildInstallGuide(reader: Reader, args: Record<string, any>, origin: string, explicitSite?: Site) {
  const framework: Framework = FRAMEWORKS.includes(args.framework) ? args.framework : "next";
  const splitOverride = args.split === "subdomain" || args.split === "path" ? args.split : undefined;
  const pair = reader.every ? resolveSurfacePair(reader.sites, { product_group: args.product_group, site: explicitSite?.id ?? args.site }) : null;

  if (pair) {
    const unified = unifiedProductInstall({
      origin,
      marketingSiteId: pair.marketing.id,
      productSiteId: pair.product.id,
      marketingHostnames: pair.marketing.hostnames,
      productHostnames: pair.product.hostnames,
      productPaths: pair.product.route_rules?.includePaths,
      signupEvent: pair.product.signup_event,
      split: splitOverride,
    });
    const fw = unified.byFramework(framework);
    return {
      mode: "unified" as const,
      productGroup: pair.marketing.product_group || pair.marketing.name,
      split: unified.split,
      framework,
      marketingSiteId: pair.marketing.id,
      productSiteId: pair.product.id,
      scriptTag: unified.scriptTag,
      frameworkSnippet: fw,
      proxyScriptTag: unified.proxyScriptTag,
      proxyRoute: unified.proxyRoute,
      serverSdk: unified.serverSdk,
      csp: unified.csp,
    };
  }

  const target = explicitSite ?? (typeof args.site === "string" ? reader.sites.find(s => s.id === args.site) : reader.sites[0]);
  if (!target) throw new Error("No accessible site found.");
  const guide = GUIDES.find(item => item.key === framework) ?? GUIDES[0];
  const htmlGuide = GUIDES[0];
  return {
    mode: "single" as const,
    siteId: target.id,
    siteName: target.name,
    surface: target.surface,
    framework,
    scriptTag: htmlGuide.code(origin, target.id, {}),
    frameworkSnippet: { file: guide.file, language: guide.language, code: guide.code(origin, target.id, {}) },
    serverSdk: `import { createFrondSight } from "./frondsight.mjs";\nexport const analytics = createFrondSight({ url: process.env.FRONDSIGHT_URL, key: process.env.FRONDSIGHT_WRITE_KEY });\nanalytics.track(${JSON.stringify(target.signup_event)}, { accountId: org.id, userId: user.id });\nawait analytics.flush();`,
    csp: `script-src 'self' ${origin}; connect-src 'self' ${origin};`,
  };
}

export function formatInstallMarkdown(guide: ReturnType<typeof buildInstallGuide>): string {
  const lines = [
    guide.mode === "unified"
      ? `# Unified FrondSight Install (${guide.productGroup} — Marketing + Portal)`
      : `# FrondSight Install (${guide.siteName})`,
    "",
    "## Script tag",
    "```html",
    guide.scriptTag,
    "```",
    "",
    `## Framework (${guide.frameworkSnippet.file})`,
    `\`\`\`${guide.frameworkSnippet.language}`,
    guide.frameworkSnippet.code,
    "```",
  ];
  if (guide.mode === "unified") {
    lines.push(
      "",
      "## First-party proxy (Next.js App Router: `app/stats/[file]/route.ts`)",
      "```ts",
      guide.proxyRoute,
      "```",
    );
  }
  lines.push(
    "",
    "## Server SDK",
    "```ts",
    guide.serverSdk,
    "```",
    "",
    "## Strict CSP",
    "```text",
    guide.csp,
    "```",
  );
  return lines.join("\n");
}

export async function runCreateProductSites(reader: Reader, args: Record<string, any>, origin: string) {
  if (!reader.scopes?.includes("sites:write") || !reader.workspaceId) {
    throw new Error('This token does not have the "sites:write" scope.');
  }
  const pair = await createProductPair({
    workspaceId: reader.workspaceId,
    productGroup: args.product_group,
    marketingHostnames: args.marketing_hostnames,
    productHostnames: args.product_hostnames,
    productPaths: args.product_paths,
    timezone: args.timezone,
    currency: args.currency,
    accountNoun: args.account_noun,
  });
  const unified = unifiedProductInstall({
    origin,
    marketingSiteId: pair.marketingSiteId,
    productSiteId: pair.productSiteId,
    marketingHostnames: pair.marketingRouteRules.includeHosts ?? [],
    productHostnames: pair.productRouteRules.includeHosts ?? [],
    productPaths: pair.productRouteRules.includePaths,
    split: pair.split,
  });
  return {
    productGroup: pair.productGroup,
    split: pair.split,
    marketingSiteId: pair.marketingSiteId,
    productSiteId: pair.productSiteId,
    marketingName: pair.marketingName,
    productName: pair.productName,
    marketingRouteRules: pair.marketingRouteRules,
    productRouteRules: pair.productRouteRules,
    installSnippet: unified.scriptTag,
  };
}
