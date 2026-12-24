# Visits of bots

Search engines, AI assistants and many other programs read your site. Most of them run no scripts, so the script on your pages never sees them. Your server does, and so does the network in front of it. Let one of the two tell FrondSight, and you see which bot fetched which page, how often, with what result, and whether it really was that bot.

## Connect your site

FrondSight shows these steps under Settings, Bots, with your address and a key filled in. That key can send visits of bots and do nothing else.

Does your domain go through Cloudflare? Then choose Cloudflare, whatever your site is built with. It sees every visit, also those that a cache answers, and it knows the real address. Use one way only, or a visit counts twice.

[Cloudflare](#cloudflare) · [Next.js](#nextjs) · [Node.js](#nodejs) · [Hono, SvelteKit, Astro, Bun, Deno](#hono-sveltekit-astro-bun-deno) · [WordPress](#wordpress) · [PHP](#php) · [Nginx](#nginx) · [Apache](#apache) · [Caddy](#caddy) · [Vercel, without a change to your code](#vercel-without-a-change-to-your-code) · [Netlify](#netlify) · [Cloudflare Worker](#cloudflare-worker) · [Something else](#something-else)

### Cloudflare

Your domain goes through Cloudflare, on any plan. There is nothing to install.

1. At Cloudflare, open your domain, go to **Observability**, **Export**, **Logpush**, and press **Create a Logpush job**.
2. Choose **HTTP destination**, paste this as the endpoint, and press **Continue**.

   ```text
   https://analytics.example.com/api/v1/crawls?header_Authorization=Bearer%20YOUR_KEY
   ```

3. Choose the dataset **HTTP requests**, and call the job FrondSight.
4. Under **If logs match**, let only bots through: **ClientRequestUserAgent** contains one of these seven words, with **Or** between them. Without that, Cloudflare sends us every request of your visitors, with their address.

   ```text
   http
   bot
   Bot
   pider
   -User
   -Agent
   meta-
   ```

5. Under **Send the following fields**, choose these nine.

   ```text
   ClientIP
   ClientRequestHost
   ClientRequestMethod
   ClientRequestPath
   ClientRequestSource
   ClientRequestUserAgent
   EdgeResponseStatus
   EdgeStartTimestamp
   RayID
   ```

6. Press **Submit**. The first visits follow within a quarter of an hour.

**With one request instead.** It has the filter and the fields in it.

1. At Cloudflare, make a token with the permission **Logs Write**, and copy the **Zone ID** from the overview of your domain.
2. Send this, with the two filled in.

   ```bash
   curl -fsS https://analytics.example.com/send/cloudflare-logpush.json \
     | sed 's|https://analytics.example.com|https://analytics.example.com|; s|fs_\.\.\.|YOUR_KEY|' \
     | curl -X POST "https://api.cloudflare.com/client/v4/zones/ZONE_ID/logpush/jobs" \
         -H "Authorization: Bearer CLOUDFLARE_TOKEN" -H "Content-Type: application/json" --data @-
   ```

- The first 25 GB of a month are free at Cloudflare. That is about 65 million visits of bots.
- The ChatGPT agent is not seen this way. It looks like a browser, and Cloudflare does not hand on the signature that shows it.
- If this server cannot be reached for a day, Cloudflare switches the job off. Switch it on again in the same place.

### Next.js

On Vercel and every other host, also on Vercel's free plan. The file runs for bots only.

1. Save this file as `proxy.ts` beside the folder `app`, so in `src` if `app` is in there. Before Next.js 16 it is called `middleware.ts`, and the function in it `middleware`.

   ```bash
   curl -fsSo proxy.ts https://analytics.example.com/send/nextjs-proxy.ts
   ```

2. Enter these two settings at your host, and deploy.

   ```text
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   ```

**There is a `proxy.ts` already.**

1. Save our file beside it under another name.

   ```bash
   curl -fsSo frondsight-bots.ts https://analytics.example.com/send/nextjs-proxy.ts
   ```

2. Call it first in your own function, and let your `matcher` take in pages, `robots.txt`, `llms.txt` and sitemaps.

   ```ts
   import type { NextFetchEvent, NextRequest } from "next/server";
   import { reportBot } from "./frondsight-bots";

   export function proxy(request: NextRequest, event: NextFetchEvent) {
     reportBot(request, event);
     // What yours did before.
   }
   ```

3. Enter the same two settings at your host, and deploy.

- The file runs before the page, so it does not know whether the page was there. On a server of your own, take the one for Node.js instead. It knows.
- Behind two proxies, such as Cloudflare in front of Nginx, add the setting `FRONDSIGHT_PROXIES=2`. With a wrong number no visit can be confirmed.
- With Cloudflare in front of Vercel, choose Cloudflare and not this. What arrives at Vercel is Cloudflare's address then, so no visit could be confirmed.
- Vercel counts it as a function. A million starts a month are free on Hobby, and cost 0.60 dollars on Pro, plus the computing time.

### Node.js

Express, Fastify, Koa, NestJS, Nuxt, Hono on Node, and every other server on Node 18 or newer.

1. Save this file beside your server.

   ```bash
   curl -fsSo frondsight-bots.mjs https://analytics.example.com/send/node-server.mjs
   ```

2. Import it in the first line of the server. Or leave your code alone and start it with `node --import ./frondsight-bots.mjs server.js`, which also suits a server that uses `require`.

   ```js
   import "./frondsight-bots.mjs";
   ```

3. Give the server these settings, and restart it. The last one says how many proxies stand in front of it, such as Nginx, Cloudflare or the load balancer of your host. Write 0 if there is none.

   ```text
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   FRONDSIGHT_PROXIES=1
   ```

**Next.js on a server of your own.** For `next start`. Do not use it together with `proxy.ts` from above, or a visit counts twice.

1. Save the same file beside `instrumentation.ts`.

   ```bash
   curl -fsSo frondsight-bots.mjs https://analytics.example.com/send/node-server.mjs
   ```

2. Load it there.

   ```ts
   export async function register() {
     if (process.env.NEXT_RUNTIME === "nodejs") await import("./frondsight-bots.mjs");
   }
   ```

3. Give the server the same settings, build it, and restart it.

- If FrondSight cannot be reached, up to 5,000 visits wait in memory. What waits is lost when the server restarts.

### Hono, SvelteKit, Astro, Bun, Deno

Every server that works with `Request` and `Response`, also at the edge.

1. Save this file in your project.

   ```bash
   curl -fsSo frondsight-bots.mjs https://analytics.example.com/send/request-response.mjs
   ```

2. Call `reportBot` when the answer is ready. This is how in Hono. The first lines of the file show it for SvelteKit, Astro, Bun and Deno.

   ```js
   import { reportBot } from "./frondsight-bots.mjs";
   import { getConnInfo } from "@hono/node-server/conninfo";

   app.use(async (c, next) => {
     await next();
     reportBot(c.req.raw, c.res, { ip: getConnInfo(c).remote.address });
   });
   ```

3. Give the server these two settings, and restart it.

   ```text
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   ```

- Behind a proxy, leave `ip` out and say how many proxies there are: `{ proxies: 1 }`. The address is then read from `X-Forwarded-For`.
- Where the program stops after the answer, hand over the `waitUntil` of the platform, or the report is cut off.

### WordPress

One file, and two lines in `wp-config.php`.

1. Save this file in `wp-content/mu-plugins`, and make that folder if it is missing. WordPress runs what is in there by itself.

   ```bash
   mkdir -p wp-content/mu-plugins
   curl -fsSo wp-content/mu-plugins/frondsight-bots.php https://analytics.example.com/send/wordpress.php
   ```

2. Put these two lines into `wp-config.php`, above the one that says to stop editing.

   ```php
   define('FRONDSIGHT_URL', 'https://analytics.example.com');
   define('FRONDSIGHT_BOTS_KEY', 'YOUR_KEY');
   ```

- WordPress does not run for pages that come from a page cache, so those visits are not counted. The log of the web server has them all, and so does Cloudflare.
- If the plugin of FrondSight sends the visits of bots already, leave this file out, or a visit counts twice.
- Behind a proxy, `REMOTE_ADDR` has to be the address of the visitor. The web server sets it right, as below for Nginx and Apache.

### PHP

Every site on PHP 7.2 or newer.

1. Save this file beside `index.php`.

   ```bash
   curl -fsSo frondsight-bots.php https://analytics.example.com/send/php.php
   ```

2. Put these lines at the beginning of `index.php`, below `<?php`.

   ```php
   define('FRONDSIGHT_URL', 'https://analytics.example.com');
   define('FRONDSIGHT_BOTS_KEY', 'YOUR_KEY');
   require __DIR__ . '/frondsight-bots.php';
   ```

- A site of many files names ours in `auto_prepend_file`, in `php.ini` or `.user.ini`, and gives PHP the two settings as variables of the environment.

### Nginx

A script reads the log once a minute. Only lines of bots leave your server.

1. Save the script on the server, and make it executable.

   ```bash
   sudo curl -fsSo /usr/local/bin/frondsight-send https://analytics.example.com/send/send-log.sh
   sudo chmod +x /usr/local/bin/frondsight-send
   ```

2. Let it run once a minute, with the log of your site and its address in the last line. Only root may read this file, because the key stands in it.

   ```bash
   sudo install -m 600 /dev/stdin /etc/cron.d/frondsight << 'EOF'
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   * * * * * root /usr/local/bin/frondsight-send /var/log/nginx/access.log https://example.com
   EOF
   ```

**Several sites in one log, or signed visits.** The ordinary log does not say which site a visit was for. It also leaves out the signatures that some bots send, and without them the ChatGPT agent is not seen. With our file, Nginx writes a second log that has both, for bots only.

1. Save our file for Nginx. Keep its name, because Nginx reads these files in the order of the alphabet.

   ```bash
   sudo curl -fsSo /etc/nginx/conf.d/00-frondsight.conf https://analytics.example.com/send/nginx.conf
   ```

2. Put this line into every `server` that is to report, beside the `access_log` that is there already.

   ```nginx
   access_log /var/log/nginx/frondsight.log frondsight if=$frondsight_log;
   ```

3. Test it and load it.

   ```bash
   sudo nginx -t && sudo nginx -s reload
   ```

4. Save the script on the server, and make it executable.

   ```bash
   sudo curl -fsSo /usr/local/bin/frondsight-send https://analytics.example.com/send/send-log.sh
   sudo chmod +x /usr/local/bin/frondsight-send
   ```

5. Let it read the new log once a minute. This time no address stands behind it.

   ```bash
   sudo install -m 600 /dev/stdin /etc/cron.d/frondsight << 'EOF'
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   * * * * * root /usr/local/bin/frondsight-send /var/log/nginx/frondsight.log
   EOF
   ```

- The log is rotated as before. At most the last minute before that is lost.
- Behind Cloudflare or another proxy, tell Nginx how to find the address of the visitor, with `set_real_ip_from` and `real_ip_header`. Without it no visit can be confirmed.

### Apache

A script reads the log once a minute. Only lines of bots leave your server.

1. Save the script on the server, and make it executable.

   ```bash
   sudo curl -fsSo /usr/local/bin/frondsight-send https://analytics.example.com/send/send-log.sh
   sudo chmod +x /usr/local/bin/frondsight-send
   ```

2. Let it run once a minute, with the log of your site and its address in the last line. Only root may read this file, because the key stands in it.

   ```bash
   sudo install -m 600 /dev/stdin /etc/cron.d/frondsight << 'EOF'
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   * * * * * root /usr/local/bin/frondsight-send /var/log/apache2/access.log https://example.com
   EOF
   ```

- On Red Hat, Fedora and their relatives the log is `/var/log/httpd/access_log`.
- Every site needs a log of its own, because the lines do not name the site.
- Behind Cloudflare or another proxy, tell Apache how to find the address of the visitor, with `mod_remoteip`. Without it no visit can be confirmed.

### Caddy

A script reads the log once a minute. Only lines of bots leave your server.

1. Add these lines to your site in the `Caddyfile`, and reload Caddy. They write a log of bots alone. If the site has a log already, leave it as it is and name that one below: the script picks out the bots by itself.

   ```caddy
   @people {
   	not header_regexp User-Agent `(?i)http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp/`
   	header !Signature-Agent
   }
   log_skip @people
   log {
   	output file /var/log/caddy/frondsight.log {
   		roll_size 20MiB
   		roll_keep 2
   	}
   }
   ```

2. Save the script on the server, and make it executable.

   ```bash
   sudo curl -fsSo /usr/local/bin/frondsight-send https://analytics.example.com/send/send-log.sh
   sudo chmod +x /usr/local/bin/frondsight-send
   ```

3. Let it run once a minute. Only root may read this file, because the key stands in it.

   ```bash
   sudo install -m 600 /dev/stdin /etc/cron.d/frondsight << 'EOF'
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   * * * * * root /usr/local/bin/frondsight-send /var/log/caddy/frondsight.log
   EOF
   ```

- Behind Cloudflare or another proxy, tell Caddy how to find the address of the visitor, with `trusted_proxies`. Without it no visit can be confirmed.

### Vercel, without a change to your code

For Vercel Pro and Enterprise. On Hobby, take the file for Next.js.

1. At Vercel, make a token in the settings of your account, and copy the **Team ID** and the **Project ID** from the settings of each.
2. Send this, with the three filled in. Our filter is in it, so only bots are sent to us.

   ```bash
   curl -fsS https://analytics.example.com/send/vercel-drain.json \
     | sed 's|https://analytics.example.com|https://analytics.example.com|; s|fs_\.\.\.|YOUR_KEY|; s|prj_\.\.\.|PROJECT_ID|' \
     | curl -X POST "https://api.vercel.com/v1/drains?teamId=TEAM_ID" \
         -H "Authorization: Bearer VERCEL_TOKEN" -H "Content-Type: application/json" --data @-
   ```

**With the form instead.** This way Vercel sends us every request of your visitors, with their address. We throw them away unread.

1. In the settings of the team, go to **Drains**, press **Add Drain**, choose **Logs**, and give it a name and your projects.
2. Choose every source but **Build**, the environment **Production**, and no sampling.
3. Under **Custom Endpoint** enter this address, choose the format NDJSON, and add the header.

   ```text
   https://analytics.example.com/api/v1/crawls
   Authorization: Bearer YOUR_KEY
   ```

4. Press **Create Drain**.

- Vercel takes 0.50 dollars for a GB, which is about 1.4 million visits. The credit that comes with Pro pays for it first.
- **IP Address Visibility** has to be on in the settings of the team. Without addresses no visit can be confirmed.
- With Cloudflare in front, choose Cloudflare and not this. What arrives here is Cloudflare's address then, so no visit could be confirmed.

### Netlify

One edge function, on every plan. Netlify starts it only for crawlers and AI agents.

1. Save this file in `netlify/edge-functions`.

   ```bash
   mkdir -p netlify/edge-functions
   curl -fsSo netlify/edge-functions/frondsight-bots.js https://analytics.example.com/send/netlify-edge-function.js
   ```

2. Enter these two under **Environment variables** in the configuration of the site, and deploy.

   ```text
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   ```

- Netlify counts each start as a web request. Edge functions do not run while Split Testing is on.
- With Cloudflare in front, choose Cloudflare and not this. What arrives here is Cloudflare's address then, so no visit could be confirmed.

### Cloudflare Worker

Only where a Logpush job is not wanted. A Worker runs for every request, those of people too.

1. Make a Worker at Cloudflare, and replace its code with this file.

   ```bash
   curl -fsSo worker.js https://analytics.example.com/send/cloudflare-worker.js
   ```

2. In its settings, add the first as a variable and the second as a secret.

   ```text
   FRONDSIGHT_URL=https://analytics.example.com
   FRONDSIGHT_BOTS_KEY=YOUR_KEY
   ```

3. Give it this route and choose **Fail open**, so that your site goes on if the Worker cannot.

   ```text
   example.com/*
   ```

- 100,000 requests a day are free at Cloudflare, those of people included.

### Something else

Any program can tell us, with one request.

1. Send this after the answer went out, for every request whose user agent names a bot.

   ```bash
   curl https://analytics.example.com/api/v1/crawls \
     -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" \
     -d '{"url":"https://example.com/pricing","method":"GET","status":200,"ua":"GPTBot/1.4","ip":"203.0.113.7"}'
   ```

- `ip` is the address that the request came from. We compare it with the addresses of the bot's maker, and forget it.
- Several visits go together, as a list or as one JSON object a line, plain or packed with gzip.

## Try it

```bash
curl -A "GPTBot/1.4 test" https://example.com/robots.txt
```

A few seconds later GPTBot shows up as not confirmed. That is right: the request has its name and comes from your computer. A log takes up to a minute, and Cloudflare a few minutes.

If nothing shows up, send the request with `-i` and look for a cache in front of your server that answers by itself, such as `cf-cache-status: HIT`. FrondSight only hears of what reaches the place that you connected.

## What is counted

Requests with `GET` and `HEAD` for pages, and for texts such as `robots.txt`, `llms.txt`, sitemaps, Markdown and PDF. Pictures, videos, scripts, styles, fonts and JSON are left out, and so are addresses that are no pages, such as `/_next/` and `/wp-login.php`.

The domain has to be on the list of the site under **Settings → Site**. Visits that are more than a week old are too late. For one bot, up to 200 different pages count in an hour. More than that stand together under "other pages".

On a hosted service a month holds as many visits of bots as your plan holds events, beside the events themselves. **Settings → Bots** says how many there were so far, and how many of them on this site. When that room is full, the admins get a mail, and visits of bots are counted again when the next month begins or a larger plan is chosen.

Under **Settings → Bots** you can leave out what you do not want to count: everything that comes for one purpose, a kind such as SEO tools, a company, or a single bot such as GPTBot while the others of OpenAI stay. It is not counted from then on, takes no room in the month, and cannot be brought back. **Hide** does less: the page Bots shows such a bot only when you ask for it, and it is counted all the same.

The visits stay by the hour for 90 days. After that what stays is one number a month for each bot and each result, and for the 100 pages that it fetched most. They are deleted with the visits of people, after the time under **Settings → Site → Keep visits and events**.

Bots are never counted as visitors, and the numbers of your visitors do not change with any of this.

## Compare bots and pages

The chart of the page Bots has a line for each purpose. Tick up to eight companies and bots below it, and it shows a line for each of those. Tick pages under "What they read", and a second chart shows how often each was fetched. The ticks are in the address, so a link to the page keeps them.

## Ask from a program

`get_bots` has the same numbers for a program or an assistant, with the fetches over time and by purpose, for one bot, one company, one purpose or one page. `get_bot_pages` lists up to 1,000 pages at a time and goes on with `after`. With `missing` it lists what bots asked for in vain, and with `unconfirmed` it adds visits that only claim to be a bot.

```bash
curl "https://analytics.example.com/api/v1/reports/get_bot_pages?missing=true&limit=1000" \
  -H "Authorization: Bearer fs_..."
```

`save_bots` changes what is counted. It needs a key with the right to change settings, and takes the whole list. Take the list that `get_bots` has under `settings`, and send it back with your change. With `dry` it only says what would be different.

```bash
curl https://analytics.example.com/api/v1/changes/save_bots \
  -H "Authorization: Bearer fs_..." \
  -H "Content-Type: application/json" \
  -d '{ "off": ["class:training", "ahrefsbot"], "dry": true }'
```

On a hosted service `get_plan` says how much of the month's room for bots is taken. It needs a key for all sites, because that room belongs to the whole workspace.

## What is confirmed

Anybody can send the name of a bot. So FrondSight looks for a proof, in this order:

1. **List.** The address is on the list that the maker of the bot publishes.
2. **Name.** The address has a name that belongs to the maker, such as `crawl-66-249-66-1.googlebot.com`, and that name leads back to the address.
3. **Signature.** The request carries a signature that fits the public keys of the maker.

**Not confirmed** means that there is such a proof and that this visit did not have it. It can be somebody else with that name. It can also be the real one, because lists have gaps and not every request is signed. Some makers offer no proof at all, and their bots say so.

If most visits are not confirmed, the address that arrives is probably that of a proxy in front of your server. The notes under each server above say how to put that right.

The page `/bots` lists every bot that FrondSight knows: who sends it, what it comes for, how to prove it and how to keep it out. On the page Bots, click on a bot, and a link leads there.

Some cannot be recognised by anybody. Grok, Brave Search, Tavily and Copilot fetch pages with the user agent of a browser or name no bot of their own. `Google-Extended`, `Googlebot-News`, `Applebot-Extended` and `YandexAdditional` exist only in `robots.txt`, and no visit ever carries these names.

## Lists that stay new

FrondSight comes with a copy of the lists that the makers publish. New addresses are added all the time, and signatures cannot be checked without the keys. So on a server of your own, let FrondSight fetch both, most once a day and one every hour:

```ini
BOT_LISTS=on
```

It asks the makers for files that are the same for everybody. Nothing about your site goes along.

Names are looked up in any case, also without this line. For a bot that is confirmed by name, your name server is asked about the address of the visit, and in the end so is the name server of whoever owns that address. Nobody is asked about the address of a visitor who does not call himself a bot.

## Send visits yourself

`POST /api/v1/crawls` takes one record, a list, or one record a line, plain or packed with gzip.

| Field | |
| --- | --- |
| `url` | Required. The full address of the page. What stands behind `?` is dropped. |
| `ua` | Required. The user agent as it came. |
| `ip` | The address that the request came from. Without it only a signature can confirm the visit. |
| `method` | `GET`, if left out. |
| `status` | How you answered, such as 200 or 404. |
| `time` | ISO 8601, or a Unix time. The time it arrives, if left out. |
| `id` | Your own id for the request. Within two days the same id counts once, so a retry is safe. |
| `signature`, `signatureInput`, `signatureAgent` | The three headers `Signature`, `Signature-Input` and `Signature-Agent`, if the request had them. |

It also reads what Cloudflare Logpush, Vercel's drains, Netlify's log drains and Caddy write, and the ordinary log of Nginx and Apache. That one does not name the site, so put its address behind ours: `/api/v1/crawls?site=https://example.com`.

A list may have 1 MB, and lines 10 MB, unpacked. A site can send 1,200 times a minute.

```json
{ "visits": 2, "left": { "not_a_bot": 118, "file": 3 } }
```

`visits` counts the visits of bots, and `left` says why the rest was left out: `not_a_bot`, `left_out` for a bot that you switched off, `method`, `other_host`, `file`, `time`, `twice`, `unproven` if you only count what is confirmed, and `unreadable`. The answer is 200 as long as the body could be read, also when no bot was in it.

## What is stored

The bot, the page, the hour, the result, and how the visit was confirmed. The address is compared and forgotten. The user agent is turned into the name of the bot and forgotten. If a server sends its whole log, the lines about people are dropped while they are read. See [Privacy](privacy.md).
