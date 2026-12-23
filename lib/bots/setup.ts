/**
 * How a site tells us about its visits of bots, for the page that connects it. docs/bots.md says the same in the same words, and a
 * test holds the two together. The files that are named here stand in public/send. Nothing in here needs the server.
 *
 * In a text, `backticks` hold code and **stars** the words of a screen. `pieces` cuts it up for a page.
 */

/** Above the choice, because the network in front sees more than any server behind it. */
export const WHICH = "Does your domain go through Cloudflare? Then choose Cloudflare, whatever your site is built with. It sees every visit, also those that a cache answers, and it knows the real address. Use one way only, or a visit counts twice.";

/** What is filled in. `origin` is the address of this install and `site` that of the customer, both without a slash at the end. `key` has the right `bots` and no other. */
export interface Place { origin: string; key: string; site: string }
export interface BotStep {
  text: string; code?: (place: Place) => string; language?: "bash" | "text" | "ts" | "js" | "php" | "nginx" | "caddy";
  /** Where the code goes, for the line above it. */ file?: string; /** The file in public/send that it fetches, for a link to read it first. */ send?: string;
}
export interface BotGuide {
  key: string; label: string; /** Whom it is for. */ where: string;
  /** The first one is the usual one. Every other one has a title. */ ways: { title?: string; text?: string; steps: BotStep[] }[];
  notes: string[];
  /** Whether it also says how a page was answered. Without that no page shows as missing. */ status: boolean;
  /** The sender stands somewhere in the internet, so this install needs an address on https that can be reached from there. */ online?: true;
}

export const pieces = (text: string): { as: "text" | "code" | "strong"; text: string }[] => text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).filter(Boolean)
  .map(part => (part.startsWith("`") ? { as: "code", text: part.slice(1, -1) } : part.startsWith("**") ? { as: "strong", text: part.slice(2, -2) } : { as: "text", text: part }));

const settings = ({ origin, key }: Place) => `FRONDSIGHT_URL=${origin}\nFRONDSIGHT_BOTS_KEY=${key}`, php = ({ origin, key }: Place) => `define('FRONDSIGHT_URL', '${origin}');\ndefine('FRONDSIGHT_BOTS_KEY', '${key}');`;
const save = (text: string, send: string, to: string, before = ""): BotStep => ({ text, language: "bash", send, code: ({ origin }) => `${before}curl -fsSo ${to} ${origin}/send/${send}` });
/** Fetches a request that is written already, fills it in and sends it on. */
const request = (send: string, to: string, token: string, also = "") => ({ origin, key }: Place) => `curl -fsS ${origin}/send/${send} \\
  | sed 's|https://analytics.example.com|${origin}|; s|fs_\\.\\.\\.|${key}|${also}' \\
  | curl -X POST "${to}" \\
      -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" --data @-`;
const script: BotStep = { text: "Save the script on the server, and make it executable.", language: "bash", send: "send-log.sh", code: ({ origin }) => `sudo curl -fsSo /usr/local/bin/frondsight-send ${origin}/send/send-log.sh\nsudo chmod +x /usr/local/bin/frondsight-send` };
const cron = (text: string, log: string, named = false): BotStep => ({ text, language: "bash", code: place => `sudo install -m 600 /dev/stdin /etc/cron.d/frondsight << 'EOF'\n${settings(place)}\n* * * * * root /usr/local/bin/frondsight-send ${log}${named ? "" : ` ${place.site}`}\nEOF` });
const ONLY_ROOT = "Only root may read this file, because the key stands in it.", READS = "A script reads the log once a minute. Only lines of bots leave your server.";
const behind = (server: string, how: string) => `Behind Cloudflare or another proxy, tell ${server} how to find the address of the visitor, with ${how}. Without it no visit can be confirmed.`;
const EDGE = "With Cloudflare in front, choose Cloudflare and not this. What arrives here is Cloudflare's address then, so no visit could be confirmed.";

export const BOT_GUIDES: readonly BotGuide[] = [
  {
    key: "cloudflare", label: "Cloudflare", status: true, online: true, where: "Your domain goes through Cloudflare, on any plan. There is nothing to install.",
    ways: [{ steps: [
      { text: "At Cloudflare, open your domain, go to **Observability**, **Export**, **Logpush**, and press **Create a Logpush job**." },
      { text: "Choose **HTTP destination**, paste this as the endpoint, and press **Continue**.", language: "text", code: ({ origin, key }) => `${origin}/api/v1/crawls?header_Authorization=Bearer%20${key}` },
      { text: "Choose the dataset **HTTP requests**, and call the job FrondSight." },
      { text: "Under **If logs match**, let only bots through: **ClientRequestUserAgent** contains one of these seven words, with **Or** between them. Without that, Cloudflare sends us every request of your visitors, with their address.", language: "text", code: () => "http\nbot\nBot\npider\n-User\n-Agent\nmeta-" },
      { text: "Under **Send the following fields**, choose these nine.", language: "text", code: () => "ClientIP\nClientRequestHost\nClientRequestMethod\nClientRequestPath\nClientRequestSource\nClientRequestUserAgent\nEdgeResponseStatus\nEdgeStartTimestamp\nRayID" },
      { text: "Press **Submit**. The first visits follow within a quarter of an hour." },
    ] }, { title: "With one request instead", text: "It has the filter and the fields in it.", steps: [
      { text: "At Cloudflare, make a token with the permission **Logs Write**, and copy the **Zone ID** from the overview of your domain." },
      { text: "Send this, with the two filled in.", language: "bash", send: "cloudflare-logpush.json", code: request("cloudflare-logpush.json", "https://api.cloudflare.com/client/v4/zones/ZONE_ID/logpush/jobs", "CLOUDFLARE_TOKEN") },
    ] }],
    notes: [
      "The first 25 GB of a month are free at Cloudflare. That is about 65 million visits of bots.",
      "The ChatGPT agent is not seen this way. It looks like a browser, and Cloudflare does not hand on the signature that shows it.",
      "If this server cannot be reached for a day, Cloudflare switches the job off. Switch it on again in the same place.",
    ],
  },
  {
    key: "nextjs", label: "Next.js", status: false, where: "On Vercel and every other host, also on Vercel's free plan. The file runs for bots only.",
    ways: [{ steps: [
      save("Save this file as `proxy.ts` beside the folder `app`, so in `src` if `app` is in there. Before Next.js 16 it is called `middleware.ts`, and the function in it `middleware`.", "nextjs-proxy.ts", "proxy.ts"),
      { text: "Enter these two settings at your host, and deploy.", language: "text", code: settings },
    ] }, { title: "There is a `proxy.ts` already", steps: [
      save("Save our file beside it under another name.", "nextjs-proxy.ts", "frondsight-bots.ts"),
      { text: "Call it first in your own function, and let your `matcher` take in pages, `robots.txt`, `llms.txt` and sitemaps.", language: "ts", file: "proxy.ts", code: () => `import type { NextFetchEvent, NextRequest } from "next/server";\nimport { reportBot } from "./frondsight-bots";\n\nexport function proxy(request: NextRequest, event: NextFetchEvent) {\n  reportBot(request, event);\n  // What yours did before.\n}` },
      { text: "Enter the same two settings at your host, and deploy." },
    ] }],
    notes: [
      "The file runs before the page, so it does not know whether the page was there. On a server of your own, take the one for Node.js instead. It knows.",
      "Behind two proxies, such as Cloudflare in front of Nginx, add the setting `FRONDSIGHT_PROXIES=2`. With a wrong number no visit can be confirmed.",
      "With Cloudflare in front of Vercel, choose Cloudflare and not this. What arrives at Vercel is Cloudflare's address then, so no visit could be confirmed.",
      "Vercel counts it as a function. A million starts a month are free on Hobby, and cost 0.60 dollars on Pro, plus the computing time.",
    ],
  },
  {
    key: "node", label: "Node.js", status: true, where: "Express, Fastify, Koa, NestJS, Nuxt, Hono on Node, and every other server on Node 18 or newer.",
    ways: [{ steps: [
      save("Save this file beside your server.", "node-server.mjs", "frondsight-bots.mjs"),
      { text: "Import it in the first line of the server. Or leave your code alone and start it with `node --import ./frondsight-bots.mjs server.js`, which also suits a server that uses `require`.", language: "js", file: "server.js", code: () => `import "./frondsight-bots.mjs";` },
      { text: "Give the server these settings, and restart it. The last one says how many proxies stand in front of it, such as Nginx, Cloudflare or the load balancer of your host. Write 0 if there is none.", language: "text", code: place => `${settings(place)}\nFRONDSIGHT_PROXIES=1` },
    ] }, { title: "Next.js on a server of your own", text: "For `next start`. Do not use it together with `proxy.ts` from above, or a visit counts twice.", steps: [
      save("Save the same file beside `instrumentation.ts`.", "node-server.mjs", "frondsight-bots.mjs"),
      { text: "Load it there.", language: "ts", file: "instrumentation.ts", code: () => `export async function register() {\n  if (process.env.NEXT_RUNTIME === "nodejs") await import("./frondsight-bots.mjs");\n}` },
      { text: "Give the server the same settings, build it, and restart it." },
    ] }],
    notes: ["If FrondSight cannot be reached, up to 5,000 visits wait in memory. What waits is lost when the server restarts."],
  },
  {
    key: "fetch", label: "Hono, SvelteKit, Astro, Bun, Deno", status: true, where: "Every server that works with `Request` and `Response`, also at the edge.",
    ways: [{ steps: [
      save("Save this file in your project.", "request-response.mjs", "frondsight-bots.mjs"),
      { text: "Call `reportBot` when the answer is ready. This is how in Hono. The first lines of the file show it for SvelteKit, Astro, Bun and Deno.", language: "js", code: () => `import { reportBot } from "./frondsight-bots.mjs";\nimport { getConnInfo } from "@hono/node-server/conninfo";\n\napp.use(async (c, next) => {\n  await next();\n  reportBot(c.req.raw, c.res, { ip: getConnInfo(c).remote.address });\n});` },
      { text: "Give the server these two settings, and restart it.", language: "text", code: settings },
    ] }],
    notes: [
      "Behind a proxy, leave `ip` out and say how many proxies there are: `{ proxies: 1 }`. The address is then read from `X-Forwarded-For`.",
      "Where the program stops after the answer, hand over the `waitUntil` of the platform, or the report is cut off.",
    ],
  },
  {
    key: "wordpress", label: "WordPress", status: true, where: "One file, and two lines in `wp-config.php`.",
    ways: [{ steps: [
      save("Save this file in `wp-content/mu-plugins`, and make that folder if it is missing. WordPress runs what is in there by itself.", "wordpress.php", "wp-content/mu-plugins/frondsight-bots.php", "mkdir -p wp-content/mu-plugins\n"),
      { text: "Put these two lines into `wp-config.php`, above the one that says to stop editing.", language: "php", file: "wp-config.php", code: php },
    ] }],
    notes: [
      "WordPress does not run for pages that come from a page cache, so those visits are not counted. The log of the web server has them all, and so does Cloudflare.",
      "If the plugin of FrondSight sends the visits of bots already, leave this file out, or a visit counts twice.",
      "Behind a proxy, `REMOTE_ADDR` has to be the address of the visitor. The web server sets it right, as below for Nginx and Apache.",
    ],
  },
  {
    key: "php", label: "PHP", status: true, where: "Every site on PHP 7.2 or newer.",
    ways: [{ steps: [
      save("Save this file beside `index.php`.", "php.php", "frondsight-bots.php"),
      { text: "Put these lines at the beginning of `index.php`, below `<?php`.", language: "php", file: "index.php", code: place => `${php(place)}\nrequire __DIR__ . '/frondsight-bots.php';` },
    ] }],
    notes: ["A site of many files names ours in `auto_prepend_file`, in `php.ini` or `.user.ini`, and gives PHP the two settings as variables of the environment."],
  },
  {
    key: "nginx", label: "Nginx", status: true, where: READS,
    ways: [{ steps: [script, cron(`Let it run once a minute, with the log of your site and its address in the last line. ${ONLY_ROOT}`, "/var/log/nginx/access.log")] }, {
      title: "Several sites in one log, or signed visits", text: "The ordinary log does not say which site a visit was for. It also leaves out the signatures that some bots send, and without them the ChatGPT agent is not seen. With our file, Nginx writes a second log that has both, for bots only.",
      steps: [
        { text: "Save our file for Nginx. Keep its name, because Nginx reads these files in the order of the alphabet.", language: "bash", send: "nginx.conf", code: ({ origin }) => `sudo curl -fsSo /etc/nginx/conf.d/00-frondsight.conf ${origin}/send/nginx.conf` },
        { text: "Put this line into every `server` that is to report, beside the `access_log` that is there already.", language: "nginx", code: () => "access_log /var/log/nginx/frondsight.log frondsight if=$frondsight_log;" },
        { text: "Test it and load it.", language: "bash", code: () => "sudo nginx -t && sudo nginx -s reload" }, script,
        cron("Let it read the new log once a minute. This time no address stands behind it.", "/var/log/nginx/frondsight.log", true),
      ],
    }],
    notes: ["The log is rotated as before. At most the last minute before that is lost.", behind("Nginx", "`set_real_ip_from` and `real_ip_header`")],
  },
  {
    key: "apache", label: "Apache", status: true, where: READS,
    ways: [{ steps: [script, cron(`Let it run once a minute, with the log of your site and its address in the last line. ${ONLY_ROOT}`, "/var/log/apache2/access.log")] }],
    notes: ["On Red Hat, Fedora and their relatives the log is `/var/log/httpd/access_log`.", "Every site needs a log of its own, because the lines do not name the site.", behind("Apache", "`mod_remoteip`")],
  },
  {
    key: "caddy", label: "Caddy", status: true, where: READS,
    ways: [{ steps: [
      { text: "Add these lines to your site in the `Caddyfile`, and reload Caddy. They write a log of bots alone. If the site has a log already, leave it as it is and name that one below: the script picks out the bots by itself.", language: "caddy", file: "Caddyfile", send: "Caddyfile", code: () => `@people {
	not header_regexp User-Agent \`(?i)http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp/\`
	header !Signature-Agent
}
log_skip @people
log {
	output file /var/log/caddy/frondsight.log {
		roll_size 20MiB
		roll_keep 2
	}
}` },
      script, cron(`Let it run once a minute. ${ONLY_ROOT}`, "/var/log/caddy/frondsight.log", true),
    ] }],
    notes: [behind("Caddy", "`trusted_proxies`")],
  },
  {
    key: "vercel", label: "Vercel, without a change to your code", status: true, online: true, where: "For Vercel Pro and Enterprise. On Hobby, take the file for Next.js.",
    ways: [{ steps: [
      { text: "At Vercel, make a token in the settings of your account, and copy the **Team ID** and the **Project ID** from the settings of each." },
      { text: "Send this, with the three filled in. Our filter is in it, so only bots are sent to us.", language: "bash", send: "vercel-drain.json", code: request("vercel-drain.json", "https://api.vercel.com/v1/drains?teamId=TEAM_ID", "VERCEL_TOKEN", "; s|prj_\\.\\.\\.|PROJECT_ID|") },
    ] }, { title: "With the form instead", text: "This way Vercel sends us every request of your visitors, with their address. We throw them away unread.", steps: [
      { text: "In the settings of the team, go to **Drains**, press **Add Drain**, choose **Logs**, and give it a name and your projects." },
      { text: "Choose every source but **Build**, the environment **Production**, and no sampling." },
      { text: "Under **Custom Endpoint** enter this address, choose the format NDJSON, and add the header.", language: "text", code: ({ origin, key }) => `${origin}/api/v1/crawls\nAuthorization: Bearer ${key}` },
      { text: "Press **Create Drain**." },
    ] }],
    notes: [
      "Vercel takes 0.50 dollars for a GB, which is about 1.4 million visits. The credit that comes with Pro pays for it first.",
      "**IP Address Visibility** has to be on in the settings of the team. Without addresses no visit can be confirmed.", EDGE,
    ],
  },
  {
    key: "netlify", label: "Netlify", status: true, online: true, where: "One edge function, on every plan. Netlify starts it only for crawlers and AI agents.",
    ways: [{ steps: [
      save("Save this file in `netlify/edge-functions`.", "netlify-edge-function.js", "netlify/edge-functions/frondsight-bots.js", "mkdir -p netlify/edge-functions\n"),
      { text: "Enter these two under **Environment variables** in the configuration of the site, and deploy.", language: "text", code: settings },
    ] }],
    notes: ["Netlify counts each start as a web request. Edge functions do not run while Split Testing is on.", EDGE],
  },
  {
    key: "worker", label: "Cloudflare Worker", status: true, online: true, where: "Only where a Logpush job is not wanted. A Worker runs for every request, those of people too.",
    ways: [{ steps: [
      save("Make a Worker at Cloudflare, and replace its code with this file.", "cloudflare-worker.js", "worker.js"),
      { text: "In its settings, add the first as a variable and the second as a secret.", language: "text", code: settings },
      { text: "Give it this route and choose **Fail open**, so that your site goes on if the Worker cannot.", language: "text", code: ({ site }) => `${site.replace(/^https?:\/\//, "")}/*` },
    ] }],
    notes: ["100,000 requests a day are free at Cloudflare, those of people included."],
  },
  {
    key: "other", label: "Something else", status: true, where: "Any program can tell us, with one request.",
    ways: [{ steps: [
      { text: "Send this after the answer went out, for every request whose user agent names a bot.", language: "bash", code: ({ origin, key, site }) => `curl ${origin}/api/v1/crawls \\
  -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" \\
  -d '{"url":"${site}/pricing","method":"GET","status":200,"ua":"GPTBot/1.4","ip":"203.0.113.7"}'` },
    ] }],
    notes: ["`ip` is the address that the request came from. We compare it with the addresses of the bot's maker, and forget it.", "Several visits go together, as a list or as one JSON object a line, plain or packed with gzip."],
  },
];

/** Asks for a file that every site can have, under the name of a bot. It arrives as a visit that is not confirmed, because it comes from the wrong address. */
export const testCommand = (site: string) => `curl -A "GPTBot/1.4 test" ${site}/robots.txt`;

/** For a site where most visits of bots cannot be confirmed: `proxy` of `botState`. */
export const PROXY_HELP = {
  text: "Most visits that carry the name of a bot could not be confirmed. The address that arrives here is probably that of a proxy in front of your server, and not that of the bot.",
  fixes: [
    { label: "Node.js and Next.js", text: "Set `FRONDSIGHT_PROXIES` to the number of proxies in front of the server." },
    { label: "Nginx", text: "Set `set_real_ip_from` to the addresses of the proxy, and `real_ip_header` to the header that it writes." },
    { label: "Apache", text: "Load `mod_remoteip`, and set `RemoteIPHeader` and `RemoteIPTrustedProxy`." },
    { label: "Caddy", text: "Set `trusted_proxies` in the global options." },
    { label: "PHP and WordPress", text: "`REMOTE_ADDR` has to be the address of the visitor. The web server sets it right, as above." },
    { label: "Vercel and Netlify behind Cloudflare", text: "Connect Cloudflare instead. What arrives at the other two is Cloudflare's address." },
    { label: "Vercel, without a change to your code", text: "Switch on **IP Address Visibility** in the settings of the team." },
  ],
} as const;

/** For a coding agent that has the project open. The key is not in it: whatever stands in a prompt can end up in the code. */
export function botPrompt({ origin, site }: Omit<Place, "key">): string {
  const file = (send: string, what: string) => `- ${what}: ${origin}/send/${send}`;
  return `Report the visits of bots on this site to FrondSight, our analytics. The server has to do it, because most bots run no scripts.

1. Find out what answers the requests to this site, and take the one file that fits. Download it, read it, and follow the comment at its top.
${[
    file("nextjs-proxy.ts", "Next.js on Vercel or a similar host. Save it as proxy.ts beside the folder app (before Next.js 16: middleware.ts, with a function named middleware)"),
    file("node-server.mjs", "Express, Fastify, Koa, NestJS, Nuxt, next start, or another server on Node.js"), file("request-response.mjs", "Hono, SvelteKit, Astro, Bun, Deno, or another server that works with Request and Response"),
    file("wordpress.php", "WordPress"), file("php.php", "Other PHP"), file("netlify-edge-function.js", "Netlify"),
    `- Cloudflare in front of the site, Nginx, Apache, Caddy or anything else: change no code, and tell me to follow the steps in FrondSight under Settings, Bots`,
  ].join("\n")}
2. Use only one of them, or a visit counts twice.
3. If there is a proxy.ts or middleware.ts already, keep all that it does. Save our file as frondsight-bots.ts, call reportBot(request, event) first in the existing function, and widen its matcher so that pages, robots.txt, llms.txt and sitemaps pass through it.
4. The file reads two settings on the server: FRONDSIGHT_URL, which is ${origin}, and FRONDSIGHT_BOTS_KEY, which is a secret. Never write the key into the code, into a file that is committed, or into anything a browser gets. If the project has an example file for settings, add both names to it without the key. Then tell me where to enter them at our host.
5. Count the proxies in front of the server, such as Cloudflare, Nginx or a load balancer. If it is not one, set FRONDSIGHT_PROXIES as the file says. With a wrong number no visit can be confirmed.
6. Change nothing else. When it is deployed, let me run this. The visit then shows up in FrondSight as not confirmed, which is right:
   ${testCommand(site)}`;
}
