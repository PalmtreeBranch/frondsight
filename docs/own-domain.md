# Visits through your own domain

Some browsers and ad blockers stop whatever comes from another domain. Let the script come from yours, and more visits are counted. The sources of your sales come with them. There are two ways, and both begin under **Settings → Custom domain**.

| What you have | The way for it |
| --- | --- |
| Any website, and a domain whose DNS records you can change | [One DNS record](#with-one-dns-record). It works with every site builder: Webflow, Framer, Wix, Squarespace and Shopify too. |
| A server or an app of your own, and no way to change the DNS records | [Your own server](#through-your-own-site) passes the script and the visits on. |

A site at the address of a platform, such as `acme.webflow.io`, needs a domain of its own first.

## With one DNS record

A name below your domain, such as `stats.example.com`, leads to FrondSight, and your pages load the script from there. Nothing has to run on your side.

1. Enter the name under **Settings → Custom domain**. Take one that nothing of yours uses yet.
2. Create the record that the page shows, where your domain is managed. That is not always the company you bought it from. The page names the right one when it can tell.
3. Wait until the page says that the name is ready. It looks every ten seconds while it is open, and goes on for a week when it is closed. The certificate for the name comes by itself, within a minute.
4. Put the new tag on your site in place of the old one. The page says when the first visit has come through it.

The record is a `CNAME`. Take the target from the page, because this one is made up:

| Type | Name | Target |
| --- | --- | --- |
| `CNAME` | `stats` | `names.example.net` |

Most forms add your domain to the name by themselves, so write `stats` and not `stats.example.com`. At Cloudflare, set the proxy status to "DNS only".

The new tag differs from the old one in two places:

```html
<script defer src="https://stats.example.com/f.js" data-site="your-site-id" crossorigin="anonymous"></script>
```

With `crossorigin="anonymous"` the browser keeps the cookies of your site at home.

- The old tag goes on counting until you replace it, and nobody is counted twice by the change.
- What you had added to the old tag, such as `data-track` or `data-payments`, goes along.
- With a [content security policy](policy.md), allow `https://stats.example.com` in `script-src` and `connect-src`.
- What your server and your payment provider send still goes to `https://analytics.example.com`. A name answers for the script and for visits, and for nothing else.
- Keep the record for as long as the tag is on your site. FrondSight looks at it once a day, and renews the certificate in time.

A name belongs to one site, and helps on the domain that it is part of. When your site runs on several domains, each can have a name with a tag of its own. On a service, a site has room for three.

### What the page can say

| It says | What to do |
| --- | --- |
| There is no record yet | A new record can take a few minutes until everybody sees it. |
| The name leads to another address | If something of yours runs there, take another name. If not, change the record. |
| The name leads elsewhere, like every name without a record of its own | Your domain has a record for all names, `*`, which many hosts make by themselves. It can stay. Create the one for your name, because a record of its own comes first. |
| There is no domain of that name | Look for a typing mistake, and remove the name. A domain that was registered just now takes a few hours. |
| Your provider adds your own domain to the end of the target | Put a full stop behind the target, as in `names.example.net.` |
| The record is there for `stats.example.com.example.com` | Write only `stats` into the field for the name. |
| The name goes through Cloudflare's proxy | Set the proxy status of the record to "DNS only". |
| There is an AAAA record as well | Delete it. Browsers go there first. |
| Your CAA records allow no certificate from Let's Encrypt | These records say which companies may make certificates for your domain. Add one more beside them: `0 issue "letsencrypt.org"`. |
| One more record is needed | Create the `TXT` record too. It shows that the name is yours. The page asks for it when the record was there before you entered the name, or when somebody else has entered it as well. |
| The certificate waits for its turn, or did not come | Nothing. It is asked for again by itself, and the page says when. On an install of your own, [look at its Caddy](#with-the-caddy-that-comes-with-frondsight). |

### When it stops working

Somebody deletes the record, or changes it. FrondSight notices within a day, looks a second time ten minutes later, and then tells whoever gets [the messages of the site](messages.md). The page says what is wrong. Until it is repaired, put the tag on your site that **Settings → Tracking** shows, because the old name counts nothing.

### When you do not want it any more

Do it in this order, or visits are missing in between:

1. Put the tag from before back on your site, with the address of FrondSight.
2. Press **Remove** beside the name.
3. Delete the DNS record.

If you removed the name by mistake, you can put it back for a week, and nothing else changes. Nobody else gets it by entering it: they would have to show with a record in your domain that it is theirs.

## Through your own site

Your own server can pass the script and the visits on. Then they come from the address of your site itself, and no DNS record is needed. **Settings → Custom domain → Through your own site** has the text to copy, with your address and key filled in, for these:

- Servers: Nginx, Apache and Caddy.
- Languages and frameworks: PHP and WordPress, Laravel, Django, Flask, FastAPI, Ruby on Rails, Express, Next.js, Nuxt, SvelteKit, Astro and React Router.
- Hosts: Cloudflare Workers, Cloudflare Pages, Netlify, Vercel and Firebase Hosting.

It also has the tag that goes with it:

```html
<script>window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }</script>
<script defer src="/stats/f.js" data-site="your-site-id" data-api="/stats/e"></script>
```

Then press **Test**. FrondSight loads the script from your site and sends a visit there that is not counted. The answer says whether it arrived, and if not, what is missing.

- The address in the text holds a key for this one site. Whoever has the key can make up visits there and can read nothing, so it stays on your server.
- With a content security policy, allow `'self'` in `script-src` and `connect-src`, and the first line of the tag with a nonce or a hash.
- When your site uses `/stats` already, take another word, in the text for the server and in the tag.
- Nginx and Apache look up the address of FrondSight when they start. If visits stop all at once, reload them.
- When FrondSight does not answer, your site goes on as always. The server gives up after five seconds, and nobody waits for it, because the script loads beside the page.
- At Netlify, Vercel, Cloudflare and Firebase, each visit is also a request that they count, and that can cost something there. A name with a DNS record costs nothing.

### Any other server

Pass two addresses on:

| On your site | Goes to |
| --- | --- |
| `GET /stats/f.js` | `https://analytics.example.com/p/<key>/f.js` |
| `POST /stats/e` | `https://analytics.example.com/p/<key>/e`, with the same body |

Send these headers along, and no others:

| Header | Holds |
| --- | --- |
| `User-Agent` | What the browser of the visitor sent. |
| `X-Frondsight-Address` | The IP address of the visitor. FrondSight sees only your server, so without it there is no region, and people with the same browser count as one. |
| `Content-Type` | `text/plain`, with a visit. |

Leave out `Cookie` and `Authorization`. They are nobody else's business.

Give back the status, and for the script its text too, as `text/javascript`. Let browsers keep the script for an hour (`Cache-Control: public, max-age=3600`), and nothing else (`no-store`). Give up after five seconds and answer `502`.

Pages on another address, such as `app.example.com` that sends to `https://www.example.com/stats/e`, need `Access-Control-Allow-Origin: *` on the answer. A server that passes our headers on has it. Without it the visits still count, but the browser writes an error to its console for each one. Our headers also hold what became of a visit, and with them [`data-debug`](tracking.md#try-it-out) can say it.

When there is a proxy in front of your server, such as Cloudflare or a load balancer, make sure that your server sees the address of the visitor and not that of the proxy. The test says so when it does not.

An answer of `404` with the header `x-frondsight: wrong-key` means that the key was cut off, or belongs to another site than the one in `data-site`.

## What it does not do

- It is no way around a no. Whoever left a browser out with `?frondsight=ignore` stays out, and a browser with Global Privacy Control still gets no id that stays.
- It does not find everybody. Some lists look behind a name, and some people switch off every script. Payments, signups and leads that [your server](server.md) tells arrive in any case.
- It is not a secret. Every certificate on the internet stands in public lists with its name, so do not take a name that gives something away.

## On an install of your own

First look whether you need it. When FrondSight itself answers below the domain of your site, such as `analytics.example.com` for `www.example.com`, the script comes from your own domain already, and the page says so. The rest is for sites on other domains.

### With the Caddy that comes with FrondSight

Write into `.env` where the records lead. The name in `DOMAIN` is the right one:

```ini
OWN_DOMAIN_TARGET=analytics.example.com
```

Run `docker compose up -d`. From then on names work [as described above](#with-one-dns-record), with certificates from Let's Encrypt and without a limit of three. Caddy asks FrondSight before it gets a certificate, so nobody can have some made by letting other names lead to your server.

When a name has no certificate after a few minutes, `docker compose ps` says whether Caddy runs, and `docker compose logs caddy` says what stands in its way. Most often it is a firewall: ports 80 and 443 have to be open to everybody, because Let's Encrypt looks at your server through them.

### With a proxy of your own

Make a `CNAME` record for `stats.example.com` that leads to your server, and let the proxy answer to that name. The script and the way in for visits are enough, and then nobody finds your page for signing in there. The script loads a second file when a page needs it, so the lines let `/f-*.js` through too.

Caddy gets the certificate by itself:

```
stats.example.com {
	@ours path /f.js /f-*.js /api/e
	handle @ours {
		request_header -Cookie
		reverse_proxy 127.0.0.1:3000
	}
	respond 404
}
```

For Nginx, get one first, for example with `certbot certonly --nginx -d stats.example.com`:

```nginx
server {
  listen 443 ssl;
  server_name stats.example.com;
  ssl_certificate /etc/letsencrypt/live/stats.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/stats.example.com/privkey.pem;

  location ~ ^/f(-[a-z]+)?\.js$ { proxy_pass http://127.0.0.1:3000; proxy_set_header Cookie ""; }
  location = /api/e {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Cookie "";
  }
  location / { return 404; }
}
```

Then change the address in the tag to `https://stats.example.com/f.js` and add `crossorigin="anonymous"`. FrondSight does not know of this name, so **Settings → Tracking** goes on showing its own address.

### On a platform such as Vercel, Railway or Render

These take several names for one app, and get a certificate for each. Add `stats.example.com` to the domains of the app there, and create the record that the platform shows. When it says that the name works, change the tag [as with a proxy](#with-a-proxy-of-your-own). All of FrondSight answers at that name, also its page for signing in.

### On the server of the site itself

When your site and FrondSight run on the same server, the proxy in front of the site can pass the script and the visits on without a key. The script loads `f-more.js` by itself when a page needs it. For Nginx, in the `server` block of the site:

```nginx
location = /stats/f.js { proxy_pass http://127.0.0.1:3000/f.js; proxy_set_header Cookie ""; }
location = /stats/f-more.js { proxy_pass http://127.0.0.1:3000/f-more.js; proxy_set_header Cookie ""; }
location = /stats/e {
  proxy_pass http://127.0.0.1:3000/api/e;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header Cookie "";
}
```

For Caddy, in the block of the site:

```
handle /stats/f*.js {
	uri strip_prefix /stats
	request_header -Cookie
	reverse_proxy 127.0.0.1:3000
}
handle /stats/e {
	rewrite * /api/e
	request_header -Cookie
	reverse_proxy 127.0.0.1:3000
}
```

The tag is the one with `data-api="/stats/e"` from [above](#through-your-own-site). From any other server take the text with the key, because FrondSight believes what a proxy says about a visitor only when it is on the same machine or network.

The key comes from `APP_SECRET`. When that changes, copy the texts for your servers again.
