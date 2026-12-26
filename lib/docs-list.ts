/**
 * Pure metadata catalog for hosted documentation built from `docs/*.md`.
 * Kept free of Node built-ins so middleware (`proxy.ts`) and public page lists can import it safely.
 */

export interface DocMeta {
  slug: string;
  title: string;
  summary: string;
  section: "Getting started" | "Reports & product" | "Integrations" | "Privacy & operations";
  beta?: boolean;
}

export const DOCS: readonly DocMeta[] = [
  // Getting started
  { slug: "tracking", title: "Track a website", summary: "Add the 4 kB script, identify signed-in accounts, track leads and events, or proxy through your own domain.", section: "Getting started" },
  { slug: "server", title: "Send events from your server", summary: "Use the MIT server SDK or plain HTTP for signups, payments, and events browsers cannot block.", section: "Getting started" },
  { slug: "database", title: "Read from your own Postgres", summary: "Connect a read-only Postgres user to sync accounts, subscriptions, leads, and product history.", section: "Getting started" },
  { slug: "nextjs-and-frondback", title: "Next.js App Router & Frondback", summary: "Install FrondSight and Frondback together in Next.js App Router with a shared strict CSP.", section: "Getting started" },

  // Reports & product
  { slug: "attribution", title: "Where customers come from", summary: "Six attribution models side by side, leads, and recurring revenue changes by channel and campaign.", section: "Reports & product" },
  { slug: "funnels", title: "Funnels and alerts", summary: "Build funnels from existing events, see who stopped and what they did instead, and trigger alerts.", section: "Reports & product" },
  { slug: "visits", title: "Single visits", summary: "Inspect individual visits from landing page to outcome without storing personal identifiers.", section: "Reports & product" },
  { slug: "live", title: "Live view", summary: "Watch visitors on a map or globe in real time, including a full-screen wall display mode.", section: "Reports & product" },
  { slug: "score", title: "Who is likely to pay", summary: "Account conversion scoring learned from what paying customers did before their first payment.", section: "Reports & product" },
  { slug: "bots", title: "Visits of bots", summary: "Track AI assistants, crawlers, and search engines reading your pages and where they hit errors.", section: "Reports & product" },
  { slug: "notes", title: "Notes on the charts", summary: "Annotate charts manually or automatically from RSS feeds, releases, and mentions.", section: "Reports & product" },
  { slug: "sharing", title: "Share numbers and widgets", summary: "Create read-only public links with optional passwords and embed live visitor badges.", section: "Reports & product" },

  // Integrations
  { slug: "mcp", title: "AI & MCP", summary: "Connect Claude, ChatGPT, Cursor, or other MCP clients with OAuth 2.1 or read keys.", section: "Integrations" },
  { slug: "claude", title: "Ask from Claude", summary: "Query reports, funnels, attribution, and accounts in plain language from Claude.", section: "Integrations" },
  { slug: "messages", title: "Messages and alerts", summary: "Deliver alerts and Monday summaries to email, Slack, Discord, Teams, webhooks, and push.", section: "Integrations" },
  { slug: "payments", title: "Other payment providers", summary: "Sync payments and subscriptions from Polar, Paddle, Dodo Payments, Creem, WooCommerce, and Shopify.", section: "Integrations", beta: true },
  { slug: "ads", title: "What ads cost", summary: "Import ad spend from CSV, HTTP API, or automated scripts for Google Ads, Microsoft Ads, and Meta.", section: "Integrations", beta: true },
  { slug: "search-console", title: "Google Search Console", summary: "See search queries, impressions, clicks, position, and estimated revenue per term.", section: "Integrations", beta: true },
  { slug: "history", title: "Bringing your history", summary: "Import daily historical totals from Plausible, Umami, CSV, DataFast, or Google Analytics.", section: "Integrations" },

  // Privacy & operations
  { slug: "privacy", title: "Privacy", summary: "How FrondSight works without cookies, strips PII, rotates daily visitor salts, and handles erasure.", section: "Privacy & operations" },
  { slug: "hosting", title: "Self-hosting", summary: "Run FrondSight on your own server with Docker Compose, a custom Postgres, or a container host.", section: "Privacy & operations" },
  { slug: "service", title: "Running it as a service", summary: "Runbook for operating multi-tenant FrondSight with backups, zero-downtime updates, and Stripe.", section: "Privacy & operations" },
];

export const DOC_SECTIONS = ["Getting started", "Reports & product", "Integrations", "Privacy & operations"] as const;
export const DOC_SLUGS = new Set(DOCS.map(doc => doc.slug));
export const DOC_PATHS: readonly string[] = DOCS.map(doc => `/docs/${doc.slug}`);
export const docMetaBySlug = (slug: string): DocMeta | undefined => DOCS.find(doc => doc.slug === slug);
