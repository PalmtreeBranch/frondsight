# Track a website

Put the script in the head of every page. **Settings → Tracking** has it with your address and site id filled in, and says where it goes in Next.js, Vite, Nuxt, SvelteKit, Astro, React Router, Angular, Gatsby, VitePress, Hugo, Laravel, Rails, Django, WordPress, Shopify, Webflow, Framer, Wix, Squarespace, Ghost, Bubble, Carrd, HubSpot, BigCommerce, Lovable and Google Tag Manager. It also has a prompt that lets a coding assistant do the whole setup.

```html
<script>window.frondsight=window.frondsight||function(){(frondsight.q=frondsight.q||[]).push(arguments)};</script>
<script defer src="https://analytics.example.com/f.js" data-site="your-site-id"></script>
```

The first line keeps calls that your own code makes before the script has loaded. The second counts page views, also in apps that change pages without a reload, and notes where each visit came from. It is under 4 KB, sets no cookies and stores nothing on the device.

## Say who is signed in

Call this after sign-in and on every page load while somebody is signed in. Use ids from your own database, never names, emails or phone numbers.

```js
frondsight("identify", { accountId: org.id, userId: user.id });
frondsight("reset"); // on sign-out
```

This one call ties an account to the ad, search or link that brought it. An account is whatever pays you: a company, a team, a shop. If each person pays for themselves, `userId` alone is enough. [How the two belong together](server.md#accounts-and-users).

`reset` ends the visit, so whoever uses the browser next begins one of their own. It does nothing for people who are not signed in, and when the same person signs in again right away, their visit goes on. So your code can say `reset` at every page load until it knows who is there.

## Tie a signup or a payment to its visit

If accounts are made on your server, or people pay before they sign in, send the visit along. The script keeps its name in `frondsight.visit`:

```js
await fetch("/api/signup", { method: "POST", body: JSON.stringify({ ...form, visit: frondsight.visit }) });
```

Your server passes it on:

```js
analytics.track("signup_completed", { accountId: org.id, userId: user.id, visit });
```

For Stripe and Polar there is no code to write. With `data-payments` on the script tag, links to `buy.stripe.com` and `buy.polar.sh` carry the visit by themselves. [Other providers](payments.md#how-a-payment-finds-its-visit) take it along in the checkout. Give any other link to a payment page the attribute `data-frondsight-pay`. For a pricing table, set its `client-reference-id` to `frondsight.visit`.

## Leads

A lead is somebody who raised a hand: they sent a form, booked a demo or tapped your phone number. Put one attribute where that happens, with the name you want to read in the reports.

```html
<form data-frondsight-lead="Demo request">...</form>

<a href="tel:+4681234567" data-frondsight-lead="Call">Call us</a>

<div data-frondsight-lead="Demo booked">
  <!-- the code from Calendly, Cal.com, HubSpot, Typeform or Tally -->
</div>
```

A form counts when it is sent, a link or button when it is clicked, and a calendar when a time is booked. What somebody writes in a form never leaves your page. The same kind counts once in a visit, so a second click changes nothing. **Leads → Set up** writes the code for you and shows the first lead as soon as it arrives.

Add details to tell leads apart, such as `data-frondsight-prop-size="2 to 5 places"`. The reports can be split by them.

The script can also look for leads by itself. With `data-track="leads"` on the script tag, phone numbers count as Phone and email links as Email. The services below count as Booking or Form. Forms of your own still need their attribute, because a search box is a form too.

| Shown on your page | Counts when |
| --- | --- |
| Calendly, as its widget and not as a plain frame | A time is booked. |
| Cal.com, HubSpot meetings | A time is booked. |
| HubSpot forms, Typeform, Tally | The form is sent. |

Does a button open the calendar in a window on top of your page? Leave the attribute off that button, because it would count everybody who only looks, and use `data-track="leads"`.

From your own code it is one line:

```js
frondsight("lead", "Demo request", { size: "2 to 5 places" });
```

Use it instead of the attribute when your code checks the answers itself, right after they are saved. Otherwise a form with a mistake in it counts too. It also works on a thank-you page, for any form or calendar that is not in the table.

This says where leads come from. To see [which of them become customers](attribution.md#leads), also [tell about them from your server](server.md#leads).

## Events

```js
frondsight("track", "report_exported", { format: "pdf" });
```

Or without code:

```html
<button data-frondsight-event="demo_requested" data-frondsight-prop-place="footer">Book a demo</button>
<section data-frondsight-seen="pricing_seen">…</section>
```

`data-frondsight-event` counts a click. `data-frondsight-seen` counts when somebody scrolls to that part of the page, or has it in sight from the start: half of it, or enough of a long part to fill much of the window, for a second. Each part counts once in a page view. On the last paragraph of an article it tells you who read to the end. Both take properties with `data-frondsight-prop-…`, and both can be the step of a funnel or the event your site is about.

A property is a text of up to 255 characters, a number, or true or false, and an event has room for 30. What can name a person is left out, such as `email`, `name`, `phone` and `message`, or a text with an address in it. **Settings → Tracking** says which ones were left out and how often.

Anyone can block a browser script, close the tab too early, or send made-up data to a public address. Record signups, payments and whatever else matters [from your server](server.md) or [your database](database.md).

## Script settings

| Attribute | Does |
| --- | --- |
| `data-site` | The site id. Required. |
| `data-track="leads outbound downloads forms"` | Counts [leads](#leads), clicks to other sites (`outbound_link_clicked`), downloads (`file_downloaded`) and sent forms (`form_submitted`). Name the ones you want. A link to another host of your own, one on the list under **Settings → Tracking**, does not lead away. What was written in a form is never read. |
| `data-payments="true"` | Ties payment links of Stripe and Polar to the visit. |
| `data-hash="true"` | For apps with addresses such as `/#/orders`. |
| `data-auto="false"` | Counts no page views by itself. Send them with `frondsight("page")`, or say [which address to count](#addresses-that-hold-a-secret). |
| `data-local="true"` | Counts visits on localhost too, while you try it out. |
| `data-api` | Sends the visits to another address, such as one [on your own site](#through-your-own-site) that passes them on. |

## Addresses that hold a secret

Some addresses are a key: whoever has the link can open the booking, the invitation or the document. The script takes out whatever looks like an id or a token before it sends anything, but it cannot tell a short code such as `/t/oakwood7` from the name of a page. If your site has such addresses, put `data-auto="false"` on the script tag and say what to count on every page, before anything else:

```js
frondsight("page", "/t?utm_source=newsletter");
```

The page and its campaign tags are taken from what you give. Leads and events that follow carry the same address, and of the one in the address bar only the domain is sent. `frondsight("page", null)` sends nothing from that page, not even a lead, so code that cleans addresses can answer `null` when it is not sure.

## Campaign tags

FrondSight reads `utm_source` (or `ref` or `via`), `utm_medium`, `utm_campaign`, `utm_content` and `utm_term` from the address a visitor arrives on, and the campaign's number from `utm_id` or Google's `gad_campaignid`. **Sources → Campaign links** builds links with the right tags.

Ad platforms add a mark to the address: `gclid`, `gbraid`, `wbraid` or `gad_source` from Google, `msclkid` from Microsoft, `ttclid` from TikTok, `li_fat_id` from LinkedIn, `twclid` from X, `rdt_cid` from Reddit, `ScCid` from Snapchat, `yclid` from Yandex, `fbclid` from Facebook and Instagram, and `epik` from Pinterest. The script sends which mark it was. What stands after it is the id of one single click, and that never leaves the browser. [How visits are sorted](attribution.md#channels).

## Returning visitors

Without cookies, a visitor is recognised for one day. Somebody who comes back tomorrow counts as a new visitor until they sign in. If you ask for consent and get it, call `frondsight("consent", true)`. That keeps a random id in the browser's `localStorage`, and visits weeks apart belong together. `frondsight("consent", false)` removes it. Browsers that send Global Privacy Control are never given one.

Where a no means that the script is not loaded at all, remove the id yourself: `localStorage.removeItem("frondsight_id")`. That ends the recognising, and what was counted before stays. To have that deleted too, [erase the visitor](privacy.md#a-visitor-who-agreed) first.

## Leave your own visits out

Open your site once with `?frondsight=ignore` after the address, in every browser you use. `?frondsight=count` brings them back.

**Settings → Exclusions** leaves visits out by a list, also for people who cannot change the code of a page: single pages (`/pricing`), everything below one (`/admin/*`), hosts (`staging.example.com`, `*.example.com`), IP addresses and ranges (`203.0.113.0/24`), and countries. It holds from the moment you save it. What was counted before stays, and what comes from your server with a key is never left out. FrondSight keeps how many were left out on a day and why, and nothing else about them.

## Through your own site

Many ad blockers stop a script that comes from another domain. When your own site passes the script and the visits on, they come from your domain, and the visits that are missing today are counted. **Settings → Tracking → Through your own site** has the text to copy, with your address and key filled in, for Next.js, Express, Nginx, Caddy, Apache, PHP and WordPress, Cloudflare Workers, Netlify, Vercel, Nuxt, SvelteKit, Astro and React Router. It also has the tag that goes with it:

```html
<script>window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }</script>
<script defer src="/stats/f.js" data-site="your-site-id" data-api="/stats/e"></script>
```

For any other server, pass two addresses on:

| On your site | Goes to |
| --- | --- |
| `GET /stats/f.js` | `https://analytics.example.com/p/<key>/f.js` |
| `POST /stats/e` | `https://analytics.example.com/p/<key>/e`, with the same body |

Send two headers along: `User-Agent` as the browser sent it, and `X-Frondsight-Address` with the IP address of the visitor. FrondSight sees only your server, so without that header there is no region, and people with the same browser count as one. Leave out `Cookie` and `Authorization`: they are nobody else's business.

- The key belongs to one site. Whoever has it can make up visits there and can read nothing, so it stays on your server. When the `APP_SECRET` of an install changes, copy the text again.
- To try it, open `https://www.example.com/stats/f.js`. Some code shows up. Then open your site: Settings says when a visit came this way.
- An answer of `404` with the header `x-frondsight: wrong-key` means that the key was cut off, or belongs to another site than the one in `data-site`.
- With a content security policy, `'self'` in `script-src` and `connect-src` is enough.

## In an app on a phone

An app has no page for a script, so it sends the messages itself, to the same address and without a key. A screen counts like a page, and the app like a domain. When your site has a list of domains, put the name of the app on it.

```http
POST https://analytics.example.com/api/e
Content-Type: application/json
User-Agent: FrondSight-App/1.0 (iPhone; iOS 27.2)

[
  { "s": "your-site-id", "n": "$pageview", "u": "app://com.example.shop/basket", "vid": "3975a8b5-e4f9-4581-83e5-8af5e452194c",
    "k": "5406574f-d485-496f-9f33-81a52c31e1d9", "tz": "Europe/Stockholm", "ago": 90000 },
  { "s": "your-site-id", "n": "order_started", "u": "app://com.example.shop/basket", "vid": "3975a8b5-e4f9-4581-83e5-8af5e452194c",
    "k": "1f0eab52-7a43-4c0f-9d0e-2c1f7a5b6d90", "tz": "Europe/Stockholm", "ago": 12000, "p": { "size": "L" } }
]
```

| Name | Holds |
| --- | --- |
| `s` | The site id. |
| `n` | `$pageview` for a screen, `$identify` when somebody signs in, `$reset` when they sign out, `lead`, or the name of an event of yours. |
| `u` | The name of the app and that of the screen, without an id in it. One name for iPhone and Android makes them one app. |
| `vid` | A random id for the visitor. Make it anew at every start of the app and keep it in memory only. |
| `yes` | `1` once the visitor agreed to be recognised. From then on the app may keep the id, and visits weeks apart belong together. |
| `k` | A random key for this message, so that it counts once when it is sent again. |
| `ago` | How many milliseconds ago it happened, up to 48 hours. |
| `tz` | The time zone, for the country. |
| `p` | The properties of the event, and with `$identify` those of the account. |
| `uid`, `aid` | The user and the account, in every message while somebody is signed in. |

The user agent says the device and the system: `(iPhone; iOS 27.2)`, `(iPad; iOS 27.2)`, `(Android 16; Mobile)` or `(Android 16; Tablet)`. What a phone sends without a network waits in the app. A list has up to 100 messages and 64 kB, and the oldest comes first. One message can also go without the brackets.

A list that arrives is answered with `202` and one answer for each message, in the words of the table [below](#when-nothing-arrives): `{ "answers": [{ "answer": "ok" }, { "answer": "ok", "why": "…" }] }`. Send all of it again later when the answer is `429`, `500` or more, when there is none, or when it lacks the header `x-frondsight`, as that of a hotel that wants you to sign in first. Nothing counts twice. Drop it after any other answer. Amounts of money are only taken [from your server](server.md), because anybody can look into an app.

## When nothing arrives

- When domains are listed under **Settings → Site**, visits count only on those and their subdomains. A visit from anywhere else is turned away, and the Tracking page shows the domain with a button to let it in.
- A content security policy has to allow your FrondSight address in `script-src` and `connect-src`, and the first line with a nonce or a hash.
- An ad blocker can stop the script. EasyPrivacy, EasyList and uBlock's own list let it through, but some browsers block whatever comes from another domain. An install of your own on a subdomain of your site, such as `stats.example.com` for `www.example.com`, counts as part of the site. Try a private window without a blocker to see whether that is it. Everywhere else, let the visits go [through your own site](#through-your-own-site).
- The browser console on your site says why a visit was left out, for example on localhost.
- The network tab of the browser shows what the server answered to each message, in the header `x-frondsight`:

| Answer | `x-frondsight` | Means |
| --- | --- | --- |
| `202` | `ok` | It arrived. Your exclusions answer the same, so nobody can find them out from the page. |
| `202` | `bot` | A bot sent it, so it does not count. |
| `202` | `host` | It comes from a domain that is not on the list. `x-frondsight-why` names it. |
| `400` | `invalid` | The message is not right, and `x-frondsight-why` says what is wrong with it. |
| `404` | `unknown-site` | There is no site with the id in `data-site`. |
| `413` | `too-large` | It has more than 16 kB, or a list of an app more than 64 kB. |
| `429` | `rate-limited`, `site-full` | One address, or the whole site, sent too much in a short time. |
| `503` | `busy` | There was no room for it just now. |

`x-frondsight-why` also comes with `ok` when a part of the message was left out, such as `The property email is left out: it can name a person.`

- [On a service](server.md#on-a-service), nothing is taken in when the workspace has no plan any more, or its month is full. The Tracking page says so, and above the reports stand the days from which something is missing. The console on your site does not, because everybody can read it.
