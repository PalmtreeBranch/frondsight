import { an } from "./format.ts";
import { QUEUE, snippet } from "./snippet.ts";
import { unifiedNextProxy } from "./through/guides.ts";

/** What the script can count by itself. Each one is an attribute, so it can be switched on without touching other code. */
export interface Extras { leads?: boolean; outbound?: boolean; downloads?: boolean; forms?: boolean; payments?: boolean; hash?: boolean; local?: boolean }
export const EXTRAS: { key: keyof Extras; label: string; description: string }[] = [
  { key: "leads", label: "Leads", description: "Taps on phone numbers and email links, and what is booked or sent through Calendly, Cal.com, HubSpot, Typeform and Tally." },
  { key: "outbound", label: "Clicks to other sites", description: "Counted as outbound_link_clicked." },
  { key: "downloads", label: "Downloads", description: "Files such as PDF, ZIP and CSV, as file_downloaded." },
  { key: "forms", label: "Sent forms", description: "That a form was sent, never what was written in it." },
  { key: "payments", label: "Stripe payment links", description: "Ties a payment to the visit it came from." },
  { key: "hash", label: "Addresses with #/", description: "For apps that put the page after a # sign." },
  { key: "local", label: "Visits on localhost", description: "Only while you try it out." },
];

/** The attributes for the chosen extras, as pairs. */
export function attributes(extras: Extras): [string, string][] {
  const track = (["leads", "outbound", "downloads", "forms"] as const).filter(key => extras[key]).join(" ");
  return [...(track ? [["data-track", track]] : []), ...(["payments", "hash", "local"] as const).filter(key => extras[key]).map(key => [`data-${key}`, "true"])] as [string, string][];
}
const written = (pairs: [string, string][], gap = " ") => pairs.map(([name, value]) => `${gap}${name}="${value}"`).join("");

export interface Guide { key: string; label: string; file: string; language: string; where: string; note?: string; code: (origin: string, siteId: string, extras: Extras) => string }
const html = (origin: string, siteId: string, extras: Extras) => snippet(origin, siteId, written(attributes(extras)));
const indent = (text: string, by: string) => text.split("\n").map(line => by + line).join("\n");

export const GUIDES: Guide[] = [
  { key: "html", label: "HTML, or anything else", file: "index.html", language: "html", where: "In the head of every page.", code: html },
  {
    key: "next", label: "Next.js", file: "app/layout.tsx", language: "tsx", where: "In the root layout. Page changes inside the app are counted too.",
    note: "With the pages folder, put the same two scripts in the Head of pages/_document.tsx.",
    code: (origin, siteId, extras) => `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: ${JSON.stringify(QUEUE)} }} />
        <script defer src="${origin}/f.js" data-site="${siteId}"${written(attributes(extras))} />
      </head>
      <body>{children}</body>
    </html>
  );
}`,
  },
  { key: "vite", label: "React or Vue with Vite", file: "index.html", language: "html", where: "In the head of index.html, in the root of the project.", code: html },
  {
    key: "nuxt", label: "Nuxt", file: "nuxt.config.ts", language: "ts", where: "In the Nuxt configuration.",
    code: (origin, siteId, extras) => `export default defineNuxtConfig({
  app: {
    head: {
      script: [
        { innerHTML: ${JSON.stringify(QUEUE)} },
        { src: "${origin}/f.js", defer: true, "data-site": "${siteId}"${attributes(extras).map(([name, value]) => `, "${name}": "${value}"`).join("")} },
      ],
    },
  },
});`,
  },
  { key: "svelte", label: "SvelteKit", file: "src/app.html", language: "html", where: "In the head, above %sveltekit.head%.", code: html },
  { key: "astro", label: "Astro", file: "src/layouts/Layout.astro", language: "html", where: "In the head of your layout.", note: "is:inline keeps Astro from bundling the scripts.", code: (origin, siteId, extras) => html(origin, siteId, extras).replace("<script>", "<script is:inline>").replace("<script defer", "<script is:inline defer") },
  {
    key: "router", label: "React Router or Remix", file: "app/root.tsx", language: "tsx", where: "In the head of app/root.tsx, above <Meta />. Page changes inside the app are counted too.",
    code: (origin, siteId, extras) => `export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: ${JSON.stringify(QUEUE)} }} />
        <script defer src="${origin}/f.js" data-site="${siteId}"${written(attributes(extras))} />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}`,
  },
  { key: "angular", label: "Angular", file: "src/index.html", language: "html", where: "In the head of src/index.html. Page changes inside the app are counted too.", code: html },
  {
    key: "gatsby", label: "Gatsby", file: "gatsby-ssr.tsx", language: "tsx", where: "In gatsby-ssr.tsx, in the root of the project.",
    note: "If there is an onRenderBody already, add the two scripts to it. Gatsby leaves them out of gatsby develop, so try it with gatsby build and gatsby serve.",
    code: (origin, siteId, extras) => `import * as React from "react";
import type { GatsbySSR } from "gatsby";

export const onRenderBody: GatsbySSR["onRenderBody"] = ({ setHeadComponents }) => {
  setHeadComponents([
    <script key="frondsight-queue" dangerouslySetInnerHTML={{ __html: ${JSON.stringify(QUEUE)} }} />,
    <script key="frondsight" defer src="${origin}/f.js" data-site="${siteId}"${written(attributes(extras))} />,
  ]);
};`,
  },
  {
    key: "vitepress", label: "VitePress", file: ".vitepress/config.ts", language: "ts", where: "In the configuration, beside what stands there already.",
    code: (origin, siteId, extras) => `export default defineConfig({
  head: [
    ["script", {}, ${JSON.stringify(QUEUE)}],
    ["script", { defer: "", src: "${origin}/f.js", "data-site": "${siteId}"${attributes(extras).map(([name, value]) => `, "${name}": "${value}"`).join("")} }],
  ],
});`,
  },
  { key: "static", label: "Hugo, Jekyll or Eleventy", file: "The base layout", language: "html", where: "In the head of the layout that all pages share, such as baseof.html in Hugo or _layouts/default.html in Jekyll.", code: html },
  { key: "laravel", label: "Laravel", file: "resources/views/layouts/app.blade.php", language: "html", where: "In the head of the layout that all pages share.", code: html },
  { key: "rails", label: "Ruby on Rails", file: "app/views/layouts/application.html.erb", language: "html", where: "In the head of the layout. Page changes by Turbo are counted too.", note: "If config/initializers/content_security_policy.rb sets a policy, let this address in for scripts and connections, and give the first line its nonce.", code: html },
  { key: "django", label: "Django", file: "templates/base.html", language: "html", where: "In the head of the template that all pages extend.", code: html },
  {
    key: "wordpress", label: "WordPress", file: "functions.php", language: "php", where: "At the end of functions.php in your child theme. A plugin that adds code to the header works as well: paste only the two script lines there.",
    note: "If a caching plugin combines scripts, leave f.js out of it.",
    code: (origin, siteId, extras) => `add_action('wp_head', function () { ?>\n${indent(html(origin, siteId, extras), "  ")}\n<?php });`,
  },
  { key: "shopify", label: "Shopify", file: "layout/theme.liquid", language: "html", where: "In the admin under Online store, Themes, Edit code. Put it just above </head>.", note: "Shopify keeps theme code out of the checkout, so the visit ends at the cart. Send the order from your server, or connect Stripe.", code: html },
  { key: "webflow", label: "Webflow", file: "Head code", language: "html", where: "In the site settings under Custom code, Head code. Then publish the site.", code: html },
  { key: "framer", label: "Framer", file: "Start of head", language: "html", where: "In the project settings under Custom code, Add script. Put it at the start of the head, let it run once, and publish the site.", code: html },
  { key: "wix", label: "Wix", file: "Custom code", language: "html", where: "In the dashboard under Settings, Custom code. Choose all pages, load it once, and place it in the head.", note: "Wix lets sites with a plan and a domain of their own add code.", code: html },
  { key: "squarespace", label: "Squarespace", file: "Code injection", language: "html", where: "Search the settings for Code injection, and paste it into the field for the header.", note: "Not every plan of Squarespace has code injection.", code: html },
  { key: "ghost", label: "Ghost", file: "Site header", language: "html", where: "In the admin under Settings, Code injection, Site header.", code: html },
  { key: "bubble", label: "Bubble", file: "Script/meta tags in header", language: "html", where: "In the settings of the app under SEO / metatags. Then deploy to live.", note: "It needs a paid plan of Bubble.", code: html },
  { key: "carrd", label: "Carrd", file: "Embed", language: "html", where: "Add an element of the type Embed. Choose Code as its type and Hidden, Head as its style. Then publish the site.", note: "It needs a plan of Carrd with embeds.", code: html },
  { key: "hubspot", label: "HubSpot", file: "Site header HTML", language: "html", where: "In the settings under Content, Pages, Site header HTML.", code: html },
  { key: "bigcommerce", label: "BigCommerce", file: "Script Manager", language: "html", where: "In the admin under Storefront, Script Manager. Place it in the header of all pages, with the category Analytics.", code: html },
  { key: "builder", label: "Lovable, Bolt, v0 or Replit", file: "Paste this into the chat", language: "text", where: "Tell the assistant that builds your site. Afterwards publish the site again.", code: (origin, siteId, extras) => `Put these two lines in the head of every page, exactly as they are. Do not bundle, rename or shorten them.\n\n${html(origin, siteId, extras)}` },
  {
    key: "gtm", label: "Google Tag Manager", file: "Custom HTML tag", language: "html", where: "In a new Custom HTML tag that fires on Initialization, all pages.",
    note: "Tag Manager removes data attributes from script tags, so this version sets them with code. Ad blockers often stop Tag Manager itself, so the script in the page counts more.",
    code: (origin, siteId, extras) => `<script>
  ${QUEUE}
  var tag = document.createElement("script");
  tag.src = "${origin}/f.js";
  tag.setAttribute("data-site", "${siteId}");${attributes(extras).map(([name, value]) => `\n  tag.setAttribute("${name}", "${value}");`).join("")}
  document.head.appendChild(tag);
</script>`,
  },
];

/** Everything a coding assistant needs to know to put FrondSight into a project, with the rules about personal data. */
export function assistantPrompt({ origin, siteId, noun, signup, extras, hosted }: { origin: string; siteId: string; noun: string; signup: string; extras: Extras; /** Somebody else runs it, so it is not a server of theirs. */ hosted?: boolean }): string {
  return `Add FrondSight, our ${hosted ? "" : "self-hosted "}analytics, to this project.

1. Put these two tags in the head of every page, in the place this framework uses for that:

${snippet(origin, siteId, written(attributes(extras)))}

   If there is a content security policy, allow ${origin} in script-src and connect-src, and allow the inline line with a nonce or a hash.

2. After sign-in, and on every page load while someone is signed in, call this in the browser. An "account" is what we call ${an(noun)}:

frondsight("identify", { accountId: "<the ${noun} id from our database>", userId: "<the user id>" });

   On sign-out call frondsight("reset").

3. On the server, copy ${origin}/sdk/frondsight.mjs into the project and make one client. The key comes from the environment, never from code:

import { createFrondSight } from "./frondsight.mjs";
export const analytics = createFrondSight({ url: process.env.FRONDSIGHT_URL, key: process.env.FRONDSIGHT_WRITE_KEY });

   FRONDSIGHT_URL is ${origin}. I create the write key in FrondSight under Settings, Tracking. Without a key the calls must do nothing.

4. Where a new ${noun} is created on the server, send analytics.track("${signup}", { accountId, userId }).

5. Find the five to ten moments in this product that show that ${an(noun)} gets value from it, such as finishing setup, the first real use, inviting someone or paying. Send one event for each from the server, after the work has been saved. Use names in snake_case and in the past tense, such as report_exported. Before a serverless function returns, call await analytics.flush().

6. Find where people can ask for something, such as a contact form, a demo request, a booking calendar or a phone number. Put data-frondsight-lead="Demo request" on each form, link or button, or around an embedded calendar, with a name that says what was asked for. If the form checks its answers in code, call frondsight("lead", "Demo request") in the browser once they are saved, instead of the attribute.
   Put <input type="hidden" name="frondsight_visit"> in each form. On the server, once the request has been saved, call analytics.lead({ id: request.id, kind: "Demo request", visit: body.frondsight_visit }), with the same name as on the page. When it becomes ${an(noun)}, send the same id again with accountId and a status such as "won".

Rules: never send names, email addresses, phone numbers or anything a person has written, not in event names, properties or ids. A failed call must never break the product. Do not add other tracking.

When you are done, list each event with where it is sent from, and tell me in which order a new ${noun} normally reaches them, so I can build a funnel from it.`;
}

export interface UnifiedSurfaceInput {
  origin: string;
  marketingSiteId: string;
  productSiteId: string;
  marketingHostnames: string[];
  productHostnames: string[];
  productPaths?: string[];
  signupEvent?: string;
  split?: "subdomain" | "path";
  marketingPathKey?: string;
  productPathKey?: string;
  extras?: Extras;
}

export interface UnifiedProductInstall {
  split: "subdomain" | "path";
  attributes: [string, string][];
  scriptTag: string;
  nextLayout: string;
  proxyScriptTag: string;
  proxyRoute: string;
  serverSdk: string;
  csp: string;
  byFramework: (framework: "next" | "html" | "vite" | "nuxt" | "svelte" | "astro") => { file: string; language: string; code: string };
}

/** Builds unified single-script, framework layout, first-party proxy, and server SDK snippets for paired Marketing + Portal sites. */
export function unifiedProductInstall(input: UnifiedSurfaceInput): UnifiedProductInstall {
  const cleanPaths = (input.productPaths ?? []).map(p => p.replace(/\/\*$/, "").replace(/\/+$/, "") || "/").filter(Boolean);
  const sharedDomain = input.marketingHostnames.some(h => input.productHostnames.includes(h));
  const split: "subdomain" | "path" = input.split ?? (cleanPaths.length > 0 || sharedDomain ? "path" : "subdomain");
  const productHosts = input.productHostnames.filter(Boolean);
  const paths = cleanPaths.length ? cleanPaths : ["/portal", "/app", "/dashboard"];

  const surfaceAttrs: [string, string][] = [
    ["data-product-site", input.productSiteId],
    ...(split === "path"
      ? ([["data-product-paths", paths.join(",")]] as [string, string][])
      : ([
          ...(productHosts.length ? [["data-product-hosts", productHosts.join(",")]] : []),
          ...(productHosts.length ? [["data-bridge-hosts", productHosts.join(",")]] : []),
        ] as [string, string][])),
    ...attributes(input.extras ?? {}),
  ];
  const attrStr = written(surfaceAttrs);
  const scriptTag = snippet(input.origin, input.marketingSiteId, attrStr);
  const proxyScriptTag = `<script>${QUEUE}</script>\n<script defer src="/stats/f.js" data-site="${input.marketingSiteId}" data-api="/stats/e"${attrStr}></script>`;

  const nextLayout = `export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: ${JSON.stringify(QUEUE)} }} />
        <script defer src="${input.origin}/f.js" data-site="${input.marketingSiteId}"${attrStr} />
      </head>
      <body>{children}</body>
    </html>
  );
}`;

  const mktTarget = `${input.origin}/p/${input.marketingPathKey ?? "<marketing-path-key>"}`;
  const prodTarget = `${input.origin}/p/${input.productPathKey ?? "<portal-path-key>"}`;
  const proxyRoute = unifiedNextProxy({
    marketingSiteId: input.marketingSiteId,
    productSiteId: input.productSiteId,
    marketingTarget: mktTarget,
    productTarget: prodTarget,
  });

  const signup = input.signupEvent || "signup_completed";
  const serverSdk = `// Copy ${input.origin}/sdk/frondsight.mjs into your project
import { createFrondSight } from "./frondsight.mjs";

export const marketingAnalytics = createFrondSight({
  url: process.env.FRONDSIGHT_URL,
  key: process.env.FRONDSIGHT_MARKETING_WRITE_KEY,
});

export const productAnalytics = createFrondSight({
  url: process.env.FRONDSIGHT_URL,
  key: process.env.FRONDSIGHT_PRODUCT_WRITE_KEY,
});

// On signup, pass window.frondsight?.marketingVisit from the browser to credit the originating marketing visit:
// productAnalytics.track(${JSON.stringify(signup)}, { accountId: org.id, userId: user.id, visit: body.marketingVisit });
// await productAnalytics.flush();`;

  const csp = `script-src 'self' ${input.origin}; connect-src 'self' ${input.origin};`;

  const byFramework: UnifiedProductInstall["byFramework"] = framework => {
    if (framework === "next") return { file: "app/layout.tsx", language: "tsx", code: nextLayout };
    if (framework === "nuxt") {
      const attrsObj = surfaceAttrs.map(([k, v]) => `, ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join("");
      return {
        file: "nuxt.config.ts",
        language: "ts",
        code: `export default defineNuxtConfig({
  app: {
    head: {
      script: [
        { innerHTML: ${JSON.stringify(QUEUE)} },
        { src: "${input.origin}/f.js", defer: true, "data-site": "${input.marketingSiteId}"${attrsObj} },
      ],
    },
  },
});`,
      };
    }
    if (framework === "astro") {
      return {
        file: "src/layouts/Layout.astro",
        language: "html",
        code: scriptTag.replace("<script>", "<script is:inline>").replace("<script defer", "<script is:inline defer"),
      };
    }
    if (framework === "svelte") return { file: "src/app.html", language: "html", code: scriptTag };
    if (framework === "vite") return { file: "index.html", language: "html", code: scriptTag };
    return { file: "index.html", language: "html", code: scriptTag };
  };

  return { split, attributes: surfaceAttrs, scriptTag, nextLayout, proxyScriptTag, proxyRoute, serverSdk, csp, byFramework };
}
