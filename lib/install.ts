import { an } from "./format.ts";
import { fetching, OWN_NAME, QUEUE, QUEUE_HASH, snippet } from "./snippet.ts";

/** What the script can count by itself. Each one is an attribute, so it can be switched on without touching other code. */
export interface Extras { leads?: boolean; outbound?: boolean; downloads?: boolean; forms?: boolean; payments?: boolean; hash?: boolean; local?: boolean; /** The domains between which the id of a visitor who agreed goes along. */ hosts?: string[]; /** The script comes from a name of the site's own. */ own?: boolean }
export const EXTRAS: { key: Exclude<keyof Extras, "hosts" | "own">; label: string; description: string }[] = [
  { key: "leads", label: "Leads", description: "Taps on phone numbers and email links, and what is booked or sent through Calendly, Cal.com, HubSpot, Typeform and Tally." },
  { key: "outbound", label: "Clicks to other sites", description: "Counted as outbound_link_clicked." },
  { key: "downloads", label: "Downloads", description: "Files such as PDF, ZIP and CSV, as file_downloaded." },
  { key: "forms", label: "Sent forms", description: "That a form was sent, never what was written in it." },
  { key: "payments", label: "Checkouts of Stripe, Polar and Paddle", description: "Links, buttons and forms that open one take the visit along, so a payment is tied to what led to it." },
  { key: "hash", label: "Addresses with #/", description: "For apps that put the page after a # sign." },
  { key: "local", label: "Visits on localhost", description: "Only while you try it out." },
];

/** The attributes for the chosen extras, as pairs. */
export function attributes(extras: Extras): [string, string][] {
  const track = (["leads", "outbound", "downloads", "forms"] as const).filter(key => extras[key]).join(" ");
  return [...(track ? [["data-track", track]] : []), ...(["payments", "hash", "local"] as const).filter(key => extras[key]).map(key => [`data-${key}`, "true"]), ...(extras.hosts?.length ? [["data-hosts", extras.hosts.join(" ")]] : []), ...(extras.own ? [OWN_NAME] : [])] as [string, string][];
}
const written = (pairs: [string, string][], gap = " ") => pairs.map(([name, value]) => `${gap}${name}="${value}"`).join("");
/** React writes this one differently. */
const inJsx = (extras: Extras) => written(attributes(extras)).replace(OWN_NAME[0], "crossOrigin");

export interface Guide { key: string; label: string; file: string; language: string; where: string; note?: string; code: (origin: string, siteId: string, extras: Extras) => string }
const how = (extras: Extras) => fetching(extras.hosts?.length);
const html = (origin: string, siteId: string, extras: Extras) => snippet(origin, siteId, written(attributes(extras)));
const indent = (text: string, by: string) => text.split("\n").map(line => by + line).join("\n");

/**
 * What ties a payment to the visit behind it, for whoever writes the code: the assistant of a developer, or the one that builds
 * the site. Each way to sell needs something else, and only the code says which one it is. `docs/selling.md` has the same text.
 */
export const selling = (indent = "") => `find out how, tell me what you found, and tie each payment to the visit that led to it. The script keeps the name of the visit in window.frondsight?.visit. Do only what fits:
- Links to buy.stripe.com or buy.polar.sh and forms that lead there, Stripe's pricing table and buy button, and the buttons of Paddle and Polar that open a window over the page: add data-payments="true" to the script tag of FrondSight, and nothing else. A payment link on an address of our own also needs the attribute data-frondsight-pay, which is data-frondsight-pay="polar" at Polar.
- Code that opens a payment link: ask for the address first, with window.frondsight?.("pay", link) ?? link.
- Code that opens a window of Paddle: customData: { frondsight_visit: window.frondsight?.visit ?? null }.
- A checkout that the server makes: send the visit along when the checkout starts. A plain form takes it in <input type="hidden" name="frondsight_visit">, which the script fills. Put it into the metadata of the checkout as frondsight_visit. At Paddle that is custom_data. With Stripe Elements it goes into the metadata of the PaymentIntent or of the subscription.
- The page after paying: let its address end in ?session_id={CHECKOUT_SESSION_ID} at Stripe, or in ?checkout_id={CHECKOUT_ID} at Polar. The script on that page passes the number on.
- Whoever is signed in when they pay: put the id of their account into the same metadata as account_id.
Leave the field out when there is no visit, and pass on only what matches /^fs_visit_[\\w-]{8,40}$/. A purchase must never fail or wait because of FrondSight. Never write over what a checkout carries already, such as an id of ours in client_reference_id, or datafast_visitor_id from another tool. Never print a key, and never put a name or an email address into the metadata. At the end make a purchase in the sandbox of the payment provider, and show me that the checkout carries the visit.`.replaceAll("\n", `\n${indent}`);
/** The same for a project where the script is already. */
export const sellingPrompt = () => `FrondSight, our analytics, counts the visits of this project already. If this project sells something, ${selling()}`;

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
        <script ${how(extras)} src="${origin}/f.js" data-site="${siteId}"${inJsx(extras)} />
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
        { src: "${origin}/f.js", ${how(extras)}: true, "data-site": "${siteId}"${attributes(extras).map(([name, value]) => `, "${name}": "${value}"`).join("")} },
      ],
    },
  },
});`,
  },
  { key: "svelte", label: "SvelteKit", file: "src/app.html", language: "html", where: "In the head, above %sveltekit.head%.", code: html },
  { key: "astro", label: "Astro", file: "src/layouts/Layout.astro", language: "html", where: "In the head of your layout.", note: "is:inline keeps Astro from bundling the scripts.", code: (origin, siteId, extras) => html(origin, siteId, extras).replace("<script>", "<script is:inline>").replace(/<script (?=async|defer)/, "<script is:inline ") },
  {
    key: "router", label: "React Router or Remix", file: "app/root.tsx", language: "tsx", where: "In the head of app/root.tsx, above <Meta />. Page changes inside the app are counted too.",
    code: (origin, siteId, extras) => `export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: ${JSON.stringify(QUEUE)} }} />
        <script ${how(extras)} src="${origin}/f.js" data-site="${siteId}"${inJsx(extras)} />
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
    <script key="frondsight" ${how(extras)} src="${origin}/f.js" data-site="${siteId}"${inJsx(extras)} />,
  ]);
};`,
  },
  {
    key: "vitepress", label: "VitePress", file: ".vitepress/config.ts", language: "ts", where: "In the configuration, beside what stands there already.",
    code: (origin, siteId, extras) => `export default defineConfig({
  head: [
    ["script", {}, ${JSON.stringify(QUEUE)}],
    ["script", { ${how(extras)}: "", src: "${origin}/f.js", "data-site": "${siteId}"${attributes(extras).map(([name, value]) => `, "${name}": "${value}"`).join("")} }],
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
  { key: "shopify", label: "Shopify", file: "layout/theme.liquid", language: "html", where: "In the admin under Online store, Themes, Edit code. Put it just above </head>.", note: "Shopify keeps theme code out of the checkout, so the visit ends at the cart. Connect Shopify under Settings, Payments, and the orders come in by themselves.", code: html },
  { key: "webflow", label: "Webflow", file: "Head code", language: "html", where: "In the site settings under Custom code, Head code. Then publish the site.", code: html },
  { key: "framer", label: "Framer", file: "Start of head", language: "html", where: "In the project settings under Custom code, Add script. Put it at the start of the head, let it run once, and publish the site.", code: html },
  { key: "wix", label: "Wix", file: "Custom code", language: "html", where: "In the dashboard under Settings, Custom code. Choose all pages, load it once, and place it in the head.", note: "Wix lets sites with a plan and a domain of their own add code.", code: html },
  { key: "squarespace", label: "Squarespace", file: "Code injection", language: "html", where: "Search the settings for Code injection, and paste it into the field for the header.", note: "Not every plan of Squarespace has code injection.", code: html },
  { key: "ghost", label: "Ghost", file: "Site header", language: "html", where: "In the admin under Settings, Code injection, Site header.", code: html },
  { key: "bubble", label: "Bubble", file: "Script/meta tags in header", language: "html", where: "In the settings of the app under SEO / metatags. Then deploy to live.", note: "It needs a paid plan of Bubble.", code: html },
  { key: "carrd", label: "Carrd", file: "Embed", language: "html", where: "Add an element of the type Embed. Choose Code as its type and Hidden, Head as its style. Then publish the site.", note: "It needs a plan of Carrd with embeds.", code: html },
  { key: "notion", label: "Notion (Super or Bullet)", file: "Head", language: "html", where: "In Super, open the editor of the site, then Code, Head. In Bullet, open the dashboard of the site, then Code Editor, Head.", note: "Notion's own sites take no code, only the number of a Google Analytics account. A service that puts your Notion pages on your own domain has a field for it.", code: html },
  { key: "hubspot", label: "HubSpot", file: "Site header HTML", language: "html", where: "In the settings under Content, Pages, Site header HTML.", code: html },
  { key: "bigcommerce", label: "BigCommerce", file: "Script Manager", language: "html", where: "In the admin under Storefront, Script Manager. Place it in the header of all pages, with the category Analytics.", code: html },
  { key: "builder", label: "Lovable, Bolt, v0 or Replit", file: "Paste this into the chat", language: "text", where: "Tell the assistant that builds your site. Afterwards publish the site again.", code: (origin, siteId, extras) => `Put these two lines in the head of every page, exactly as they are. Do not bundle, rename or shorten them.

${html(origin, siteId, extras)}

If people can sign in, call frondsight("identify", { accountId: "<id of the account>", userId: "<id of the user>" }) in the browser after sign-in and on every page load while somebody is signed in, and frondsight("reset") on sign-out. Use the ids from the database, never names or email addresses.

If this site sells something, ${selling()}` },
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

/**
 * What an assistant looks at when nothing arrives, for one that works on the code and for one that builds the site by itself. The
 * causes stand in the order of docs/tracking.md, "When nothing arrives".
 */
export function troublePrompt({ tag, siteId, own, domains }: { /** Where the script comes from. */ tag: string; siteId: string; /** That is a name of the site's own. */ own?: boolean; /** The domains that count. None means that every domain does. */ domains?: string[] }): string {
  return `FrondSight, our analytics, is in this project, but no visit arrives. Find out why, repair what is in this project, and tell me in plain words what it was.

These two lines have to be in the head of every page, once each and word for word. If the second has more attributes that begin with data-, they stay.

${snippet(tag, siteId, written(attributes({ own })))}

Look at the pages as the published site sends them, not only at the code. Check in this order:

1. Are both lines on every page? Look for pages that use another layout, for a part of the code that adds them only later or only sometimes, and for a site that has not been published since they were added.
2. Is data-site exactly "${siteId}", and is src exactly "${tag}/f.js"? A framework or a plugin can rename the attributes, bundle the script, or hold it back until somebody moves the mouse. Leave f.js out of all of that.
3. Does a consent banner or a tag manager hold the script back until a visitor agrees? Then it does what it should. Do not change that, but tell me, and say yes in the banner when you try it.
4. Is there a content security policy, in a header, in a meta tag, in the configuration of the host or in a plugin? script-src and connect-src have to allow ${tag}. The first line needs the nonce that the policy uses, or '${QUEUE_HASH}' in script-src. Leave the hash out when 'unsafe-inline' is there, because browsers ignore that beside a hash.
5. ${domains?.length ? `Which domain is the site on? Visits count only on ${domains.join(", ")} and below. If it is another one, tell me, and I add it in FrondSight under Settings, Site.` : "Is the site on localhost? Visits there count only with data-local=\"true\" on the second line."}
6. Does a cache, a service worker or a proxy of ours still hand out the page as it was before, or answer in place of ${tag}?

To see it for yourself, add data-debug="true" to the second line and open the site in a browser. The script then says in the console what it sent, what was answered, and what was left out and why. On localhost it needs data-local="true" as well. Take both off again when you are done.

Do not add other tracking, and never send names, email addresses, phone numbers or anything a person has written.`;
}

/** Everything a coding assistant needs to know to put FrondSight into a project, with the rules about personal data. */
export function assistantPrompt({ origin, tag = origin, siteId, noun, signup, extras, hosted }: { origin: string; /** Where the script comes from, when that is a name of the site's own. */ tag?: string; siteId: string; noun: string; signup: string; extras: Extras; /** Somebody else runs it, so it is not a server of theirs. */ hosted?: boolean }): string {
  return `Add FrondSight, our ${hosted ? "" : "self-hosted "}analytics, to this project.

1. Put these two tags in the head of every page, in the place this framework uses for that:

${snippet(tag, siteId, written(attributes(extras)))}

   If there is a content security policy, allow ${tag} in script-src and connect-src. Allow the inline line with the nonce that the policy uses, or with '${QUEUE_HASH}'. Leave the hash out when script-src has 'unsafe-inline', because browsers ignore that beside a hash.

2. After sign-in, and on every page load while someone is signed in, call this in the browser. An "account" is what we call ${an(noun)}:

frondsight("identify", { accountId: "<the ${noun} id from our database>", userId: "<the user id>" });

   If every user pays for themselves, send the userId alone, here and on the server. On sign-out call frondsight("reset").${extras.hosts?.length ? `

   We ask visitors whether we may recognise them on later days. Where our consent banner has a yes, call frondsight("consent", true), and while it has a no, frondsight("consent", false), on every page. The two tags go on each of these domains: ${extras.hosts.join(", ")}.` : ""}

3. On the server, copy ${origin}/sdk/frondsight.mjs into the project, in TypeScript with ${origin}/sdk/frondsight.d.mts beside it, and make one client. The key comes from the environment, never from code:

import { createFrondSight } from "./frondsight.mjs";
export const analytics = createFrondSight({ url: process.env.FRONDSIGHT_URL, key: process.env.FRONDSIGHT_WRITE_KEY });

   FRONDSIGHT_URL is ${origin}. I make the key in FrondSight under Settings, API and assistants, with the set Server. Without a key the calls must do nothing.

4. Where a new ${noun} is created on the server, send analytics.track("${signup}", { accountId, userId }).

5. Find the five to ten moments in this product that show that ${an(noun)} gets value from it, such as finishing setup, the first real use, inviting someone or paying. Send one event for each from the server, after the work has been saved. Use names in snake_case and in the past tense, such as report_exported. Before a serverless function returns, call await analytics.flush().
   For a payment, add revenue and currency only if no payment provider such as Stripe is connected under Settings, Payments in FrondSight. The same payment from both would count twice. Ask me if you do not know.

6. Find where people can ask for something, such as a contact form, a demo request, a booking calendar or a phone number. Put data-frondsight-lead="Demo request" on each form, link or button, or around an embedded calendar, with a name that says what was asked for. If the form checks its answers in code, call frondsight("lead", "Demo request") in the browser once they are saved, instead of the attribute.
   Put <input type="hidden" name="frondsight_visit"> in each form. On the server, once the request has been saved, call analytics.lead({ id: request.id, kind: "Demo request", visit: body.frondsight_visit }), with the same name as on the page. When it becomes ${an(noun)}, send the same id again with accountId and a status such as "won".

7. If this project sells something, ${selling("   ")}
   I connect the payment provider in FrondSight under Settings, Payments, so send no event for a payment that it reports. A payment that no connected provider knows is an event from the server: analytics.track("invoice_paid", { accountId, revenue: 49, currency: "EUR", id: "invoice:" + invoice.id }).

Rules: never send names, email addresses, phone numbers or anything a person has written, not in event names, properties or ids. A failed call must never break the product. Do not add other tracking.

When you are done, list each event with where it is sent from, and tell me in which order a new ${noun} normally reaches them, so I can build a funnel from it.`;
}
