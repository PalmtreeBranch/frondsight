# Track a website

Put the script in the head of every page. **Settings → Tracking** has it with your address and site id filled in, and says where it goes in Next.js, Vite, Nuxt, SvelteKit, Astro, React Router, Angular, Gatsby, VitePress, Hugo, Laravel, Rails, Django, WordPress, Shopify, Webflow, Framer, Wix, Squarespace, Ghost, Bubble, Carrd, Notion, HubSpot, BigCommerce, Lovable and Google Tag Manager. It also has a prompt that lets a coding assistant do the whole setup, and one that lets it find out why nothing arrives.

```html
<script>window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }</script>
<script async src="https://analytics.example.com/f.js" data-site="your-site-id"></script>
```

The first line keeps calls that your own code makes before the script has loaded. The second counts page views, also in apps that change pages without a reload, and notes where each visit came from. It is about 3 kB, sets no cookies and stores nothing on the device. Your page opens and works without it, also when FrondSight does not answer. Only code that waits for the window's `load` event waits for every script on the page, so for this one too.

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

Links and buttons that open a checkout of Stripe, Polar or Paddle need no code. With `data-payments="true"` on the script tag they take the visit along by themselves, or the account when somebody is signed in:

- links to `buy.stripe.com` and `buy.polar.sh`, and forms that lead there,
- Stripe's buy button and pricing table,
- the buttons of Polar and Paddle that open a window over your page.

An id of your own that already stands there stays. So does everything else on a page: nobody waits for the script, and who has a blocker buys as before.

A Stripe payment link on a domain of your own takes the attribute `data-frondsight-pay`. On a checkout of your own domain at Polar, say whose it is: `data-frondsight-pay="polar"`. A button that opens the payment page by script asks for the address first:

```js
const link = "https://buy.stripe.com/your-link";
location.href = window.frondsight?.("pay", link) ?? link;
```

Without the script it gets the address back as it was. For a page of Polar on your own domain it is `frondsight("pay", link, "polar")`. [Other providers](payments.md#how-a-payment-finds-its-visit), and checkouts that your server makes, need the visit in the checkout.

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
<form data-frondsight-event="newsletter_joined">…</form>
<section data-frondsight-seen="pricing_seen">…</section>
```

`data-frondsight-event` counts a click, and on a form that it was sent.

`data-frondsight-seen` counts when somebody scrolls to that part of the page, or has it in sight from the start. Half of it has to be in the window for one second, and of a part that is larger than the window, enough to fill half of the window. `data-frondsight-seen-share="0.8"` asks for more of it, and `data-frondsight-seen-after="3"` for more seconds. Each part counts once in a page view, and 50 of them at most. On the last paragraph of an article it tells you who read to the end.

Both take properties with `data-frondsight-prop-…`, and both can be the step of a funnel or the event your site is about.

A property is a text of up to 255 characters, a number, or true or false, and an event has room for 30. What can name a person is left out, such as `email`, `name`, `phone` and `message`, or a text with an email address in it. **Settings → Tracking** says which ones were left out and how often.

[Events](events.md) says how to give them names of your own, and what the pages about them show.

Anyone can block a browser script, close the tab too early, or send made-up data to a public address. Record signups, payments and whatever else matters [from your server](server.md) or [your database](database.md).

## Script settings

| Attribute | Does |
| --- | --- |
| `data-site` | The site id. Required. |
| `data-track="leads outbound downloads forms"` | Counts [leads](#leads), clicks to other sites (`outbound_link_clicked`), downloads (`file_downloaded`) and sent forms (`form_submitted`). Name the ones you want. A link to another host of your own, one on the list under **Settings → Site**, does not lead away. What was written in a form is never read. |
| `data-payments="true"` | Ties what opens a checkout of Stripe, Polar or Paddle to the visit: links, buttons, pricing tables and forms. |
| `data-consent="given"` | For a banner that loads the script only after a yes. It says that the visitor [agreed to be recognised](#returning-visitors). |
| `data-hosts="example.com example.org"` | Knows a visitor who agreed on [several of your domains](#one-visitor-on-several-domains). |
| `data-hash="true"` | For apps with addresses such as `/#/orders`. With `data-hash="all"`, an address such as `/#pricing` counts as a page of its own too. Only a name of letters, digits, dashes, dots and slashes does. Anything else behind the `#` can hold a secret and is never sent. |
| `data-auto="false"` | Counts no page views by itself. Send them with `frondsight("page")`, or say [which address to count](#addresses-that-hold-a-secret). |
| `data-frames="true"` | Counts the page also in a frame on another host, for example where a partner shows it, or where `www` shows a page of `booking`. Without it, only pages in the window itself and in frames on the same host count. |
| `data-click-ids="true"` | Sends the ids that Google and Microsoft put on a click on an ad (`gclid`, `gbraid`, `wbraid`, `msclkid`), from visitors who agreed and from nobody else. They are for [the file that tells an ad account which clicks became customers](ads.md#which-clicks-became-customers). The server keeps them only while that is switched on there. |
| `data-local="true"` | Counts visits on localhost too, while you try it out. |
| `data-debug="true"` | Says in the browser console [what became of each message](#try-it-out). |
| `data-api` | Sends the visits to another address, such as one [on your own site](own-domain.md#through-your-own-site) that passes them on. A plain proxy to `/api/e` makes all visitors with the same browser one, because FrondSight then sees only your server. |

Some of them fetch a second small file from the same place, `/f-more.js`. Nothing has to be done for it, unless your own server hands out a copy of `/f.js`. Then put that file next to it.

## Addresses that hold a secret

Some addresses are a key: whoever has the link can open the booking, the invitation or the document. The script takes out whatever looks like an id or a token before it sends anything, but it cannot tell a short code such as `/t/oakwood7` from the name of a page. If your site has such addresses, put `data-auto="false"` on the script tag and say what to count on every page, before anything else:

```js
frondsight("page", "/t?utm_source=newsletter");
```

The page and its campaign tags are taken from what you give. Leads and events that follow carry the same address, and of the one in the address bar only the domain is sent. `frondsight("page", null)` sends nothing from that page, not even a lead, so code that cleans addresses can answer `null` when it is not sure.

## Campaign tags

FrondSight reads `utm_source`, `utm_medium`, `utm_campaign`, `utm_content` and `utm_term` from the address a visitor arrives on, and the campaign's number from `utm_id` or Google's `gad_campaignid`. Without a `utm_source`, the first of `ref`, `via` and `source` that is there takes its place. `?via=anna` is how partner programs mark their links. Without a medium it gets the medium `partner`, and the visit stands in the channel Partner. **Sources → Campaign links** builds links with the right tags.

Do not tag links inside your own site. A tag says where somebody came from, and these people were with you already. FrondSight leaves such tags aside, so the visit goes on with the source it has. Where your site also keeps its referrer to itself, that cannot always be told: a link that opens in a new tab, or an older browser, then begins a new visit. To count clicks on a banner of your own, give it `data-frondsight-event`.

Ad platforms add a mark to the address: `gclid`, `gbraid`, `wbraid` or `gad_source` from Google, `msclkid` from Microsoft, `ttclid` from TikTok, `li_fat_id` from LinkedIn, `twclid` from X, `rdt_cid` from Reddit, `ScCid` from Snapchat, `yclid` from Yandex, `fbclid` from Facebook and Instagram, and `epik` from Pinterest. The script sends which mark it was. What stands after it is the id of one single click, and that stays in the browser, unless you ask for it with `data-click-ids` and the visitor agreed. [How visits are sorted](attribution.md#channels).

## Returning visitors

Without cookies, a visitor is recognised for one day. Somebody who comes back tomorrow counts as a new visitor, unless they are signed in or agreed. Whoever signed in counts once in a period, however many days they came. If you ask for consent and get it, call `frondsight("consent", true)`. That keeps a random id in the browser's `localStorage`, and visits weeks apart belong together. `frondsight("consent", false)` removes it. If your site has more than one host, such as `www` and `app`, [name them](#one-visitor-on-several-domains) as well.

Safari, on a Mac as on an iPhone, deletes the id when somebody has not clicked or typed anything on your site for seven days. Whoever comes back later than that counts as new there, until they sign in or agree again.

Some banners load the script only after a yes. Put `data-consent="given"` on the script tag then, which says the same. When such a visitor takes the yes back, the script is not loaded any more, so remove the id yourself: `localStorage.removeItem("frondsight_id")`. That ends the recognising, and what was counted before stays. To have that deleted too, [erase the visitor](privacy.md#a-visitor-who-agreed) first.

A browser that sends Global Privacy Control never gets an id, whatever the page says. One from before is removed when the next page loads.

## One visitor on several domains

For the day, somebody who goes from `www.example.com` to `app.example.com` is one visitor on both, without a setting. After a yes it is different, because browsers keep the id for each host by itself. Somebody who agreed on `www` is new on `app`, and the ad that brought them gets no credit for a signup there.

To make them one, name the domains on the script tag, and use the same tag on all of them. Each name stands for the domain and everything below it. Name only those that have the script, because the script is what takes the id out of the address again. Where a host below a domain has none, name the others one by one, such as `www.example.com app.example.com`:

```html
<script defer src="https://analytics.example.com/f.js" data-site="your-site-id" data-hosts="example.com example.org"></script>
```

List them under **Settings → Tracking → One visitor across these domains**. The code on that page then has them, and visits on all of them are let in. A link from one to another counts as one inside your own site. The page also says when visitors agreed and your site has hosts that are not named. Your banner has to name all of these domains, because a yes on one of them holds on the others.

When somebody who agreed clicks a link to another of these domains, or sends a form there, the script adds their id to the address, behind a `#`. On the next page it is taken out again before anything is counted. It holds for two minutes, and only for somebody who comes from one of these domains. A link that is copied and sent on joins nobody.

- This tag says `defer` where the others say `async`, because the id has to be gone before an app reads its address. So put it in the head, above the scripts of your app. They wait for it then, also when FrondSight takes long to answer. A tag manager brings the script later. For that, an app with addresses such as `/#/orders` needs `data-hash="true"` on its tag, and looks at its address once more.
- A site that sends no referrer cannot join them. The same goes for a link with `rel="noreferrer"`.
- Link to the other domain itself. Where a link leads to a page of `www` that your server sends on to `app`, the script sees only the first address, and nothing goes along.
- Where your own code opens the other domain, ask for the address: `location.href = frondsight("link", url) || url`. Without a yes, or for any other address, it gives back the same one.
- Somebody who said no on the other domain, or whose browser sends Global Privacy Control, stays a stranger there. For that, call `frondsight("consent", false)` on every page while your banner says no.
- Taking a yes back works on one host only, the one where it is done. So let your banner pass the answer on to all of these domains. While one of them still has the id, a link from there brings it back.
- A visitor who has an id on both domains already keeps both.

## Leave your own visits out

Open your site once with `?frondsight=ignore` after the address, in every browser you use. `?frondsight=count` brings them back.

You can offer the same to your visitors, for example on your page about privacy. It holds for this browser, on this host:

```js
frondsight("ignore");  // nothing is counted any more
frondsight("count");   // counted again from the next page on
frondsight("ignored"); // true or false, once the script is there
```

**Settings → Exclusions** leaves visits out by a list, also for people who cannot change the code of a page: single pages (`/pricing`), everything below one (`/admin/*`), hosts (`staging.example.com`, `*.example.com`), IP addresses and ranges (`203.0.113.0/24`), and countries. It holds from the moment you save it. What was counted before stays, and what comes from your server with a key is never left out. FrondSight keeps how many were left out on a day and why, and nothing else about them.

Pages count as the reports show them. `/orders/:id` is every page of an order, and one with a number in it, such as `/orders/1234`, is not taken, because the reports do not keep the number.

A program changes the lists with `/api/v1/changes/leave_out`, and the report `list_exclusions` says what is on them. [The API](api.md#reports-and-addresses) has both.

## Fake visits in a rush

Sometimes a program opens a site thousands of times in an hour, to get its own address into the list of sources or only to do harm. **Settings → Exclusions → Spam protection** leaves such visits out:

- **Automatic** is how every site begins. The protection goes on by itself when many more visits begin than usual at this hour of the week, nearly all of them from one place, and nobody stays. After six hours it goes off again, or later if the rush goes on. A good day, on which people read, does not set it off.
- **On** keeps it on until somebody switches it off.
- **Off** counts everything.

While it is on, a visit counts as soon as somebody really looks at the page: once it was in view for a second, or somebody touched it, clicked or pressed a key. So your visitors notice nothing, and only somebody who leaves within a second is missing. A program that opens your pages in a real browser still gets through. On a service, what was held back does not count towards the plan.

The overview says when the protection is on and how much it held back, and an [alert](alerts.md) can tell you. What was counted before it went on can be [removed](#remove-visits-that-were-counted).

## Remove visits that were counted

**Settings → Exclusions → Remove visits** takes out visits that should never have been counted, such as fake ones or your own tests. Say from when until when, and if you like from which source or country, on which page or host, or only those of one page that lasted less than a second. FrondSight counts them first. An admin then writes the name of the site, and they go, a few thousand at a time. You can stop it halfway. What is gone stays gone.

Page views and events of the page go with a visit. Payments, leads and whatever your server sent stay, without the visit, and accounts keep where they came from. On a service, the month does not get the events back.

For one event alone, such as a test, see [Delete one](events.md#delete-one). A program does the same with `/api/v1/changes/remove_visits` and a key that may delete, see [the API](api.md#reports-and-addresses).

## Through your own site

Some browsers and ad blockers stop whatever comes from another domain. Let the script come from your own, and more visits are counted. **Settings → Custom domain** leads through both ways:

- [One DNS record](own-domain.md#with-one-dns-record) makes a name such as `stats.example.com` lead to FrondSight. It works with every kind of site and takes two minutes.
- [Your own server](own-domain.md#through-your-own-site) passes the script and the visits on, when you cannot make a DNS record. There is a text to copy for each common kind of server, and a button that tests it.

## In an app on a phone

An app has no page for a script, so it sends the messages itself, to the same address and without a key. There is no kit to install: Swift, Kotlin, React Native and Flutter can all send JSON over HTTP. A screen counts like a page, and the app like a domain. When your site has a list of domains, put the name of the app on it.

```http
POST https://analytics.example.com/api/e
Content-Type: application/json
User-Agent: FrondSight-App/1.0 (iPhone; iOS 27.2)

[
  { "s": "your-site-id", "n": "$pageview",
    "u": "app://com.example.shop/basket", "tz": "Europe/Stockholm",
    "vid": "3975a8b5-e4f9-4581-83e5-8af5e452194c",
    "k": "5406574f-d485-496f-9f33-81a52c31e1d9", "ago": 90000 },
  { "s": "your-site-id", "n": "order_started", "p": { "size": "L" },
    "u": "app://com.example.shop/basket", "tz": "Europe/Stockholm",
    "vid": "3975a8b5-e4f9-4581-83e5-8af5e452194c",
    "k": "1f0eab52-7a43-4c0f-9d0e-2c1f7a5b6d90", "ago": 12000 }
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

## Pages that were written for DataFast

A site that comes from DataFast can keep its code and its marks. Put one more line under the two of FrondSight, and above DataFast's own script if that is still there:

```html
<script defer src="https://analytics.example.com/f-moved.js"></script>
```

It says `defer`, because it has to be there before their script. If the script comes from [a name of your own](own-domain.md#with-one-dns-record), take this file from there too, and give the line `crossorigin="anonymous"` as well.

| What stands in your pages | What counts here |
| --- | --- |
| `datafast("signup", { plan: "pro" })` | The event `signup`, with its details. |
| `datafast("identify", { user_id: user.id, plan: "pro" })` | The user who is signed in, with their details. A name, a picture and an email address stay in the browser. |
| `data-fast-goal="signup"` | A click, with the details in `data-fast-goal-…`. |
| `data-fast-scroll="viewed_pricing"` | A part of the page that somebody had in sight, with `data-fast-scroll-threshold` and `data-fast-scroll-delay`. It counts once in a page view, so the number can be lower than theirs. |

Both scripts can stay for as long as you like. Each hears every call, and you can hold the numbers against each other before one goes. Then choose the event that a signup has there, such as `signup`, under **Settings → Site → Signup event**.

- Where `user_id` is an email address, as their guide shows it, nobody is signed in here. FrondSight keeps no such ids, and the Tracking page says that some were left out. Send the id from your database.
- Payments come from [your payment provider](payments.md), so `datafast("payment", …)` counts nothing.
- An element that has `data-frondsight-event` or `data-frondsight-seen` as well counts under that name only.

## Try it out

Put `data-debug="true"` on the script tag and open the console of your browser. It names each message, says what the server answered, and which part was left out and why. When a visitor comes from [another of your domains](#one-visitor-on-several-domains), it says whether they are the same person there, or why not. On localhost add `data-local="true"`. Take both off again before you publish.

## When nothing arrives

Look at these in this order. **Settings → Tracking** has the same list below the line that waits for the first visit, with your own domains and addresses in it.

1. **Your browser is left out.** If you once opened your site with `?frondsight=ignore`, open it with `?frondsight=count`. What stands under **Settings → Exclusions** is left out too, and the list says how often that has happened. While the [spam protection](#fake-visits-in-a-rush) is on, your visit counts once the page was in view for a second.
2. **A blocker stops the script.** EasyPrivacy, EasyList and uBlock's own list let it through, but some browsers block whatever comes from another domain. An install of your own on a subdomain of your site, such as `stats.example.com` for `www.example.com`, counts as part of the site. Try a private window without a blocker to see whether that is it. Everywhere else, let the script come [from your own domain](own-domain.md).
3. **Your banner waits for a yes.** If it loads scripts only after somebody has agreed, agree on your own site first.
4. **A content security policy forbids it.** The console of the browser names it then. [What to add to it](policy.md), for Next.js, Vercel, Netlify, Nginx, Apache, WordPress and a tag in the page.
5. **The domain is not on the list.** When domains are listed under **Settings → Site**, visits count only on those and their subdomains. A visit from anywhere else is turned away, and the Tracking page shows the domain with a button to let it in. On localhost visits count only with `data-local="true"`, and in a frame on another host only with `data-frames="true"`. The preview in a website builder is often such a frame.
6. **Your site still shows an old page.** Publish it again, and empty its cache. A caching plugin such as WP Rocket or LiteSpeed Cache can also delay scripts until somebody moves the mouse, or put them all into one file. Leave `f.js` out of both.
7. **The device cannot reach the script.** Open `/f.js` at the address of your FrondSight on the same device. If no code shows up, something on the way blocks it, such as the network of a company.

With [`data-debug`](#try-it-out) the console says what became of each message. The network tab shows the same in the header `x-frondsight` of each answer:

| Answer | `x-frondsight` | Means |
| --- | --- | --- |
| `202` | `ok` | It arrived. Your exclusions answer the same, so nobody can find them out from the page. |
| `205` | `again` | The [spam protection](#fake-visits-in-a-rush) is on. The script sends the page again when somebody looks at it. |
| `202` | `bot` | A bot sent it, so it does not count. |
| `202` | `host` | It comes from a domain that is not on the list. `x-frondsight-why` names it. |
| `400` | `invalid` | The message is not right, and `x-frondsight-why` says what is wrong with it. |
| `404` | `unknown-site` | There is no site with the id in `data-site`. |
| `413` | `too-large` | It has more than 16 kB, or a list of an app more than 64 kB. |
| `429` | `rate-limited`, `site-full` | One address, or the whole site, sent too much in a short time. |
| `503` | `busy` | There was no room for it just now. |

`x-frondsight-why` also comes with `ok` when a part of the message was left out, such as `The property email is left out: it can name a person.`

[On a service](server.md#on-a-service), nothing is taken in when the workspace has no plan any more, or its month is full. The Tracking page says so, and above the reports stand the days from which something is missing. The console on your site does not, because everybody can read it.

### Let an assistant look for it

An assistant that knows your code, or the one that builds your site, can go through all of this. **Settings → Tracking** has the text with your address, your site and your domains in it.

```text
FrondSight, our analytics, is in this project, but no visit arrives. Find out why, repair what is in this project, and tell me in plain words what it was.

These two lines have to be in the head of every page, once each and word for word. If the second has more attributes that begin with data-, they stay.

<script>window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }</script>
<script async src="https://analytics.example.com/f.js" data-site="your-site-id"></script>

Look at the pages as the published site sends them, not only at the code. Check in this order:

1. Are both lines on every page? Look for pages that use another layout, for a part of the code that adds them only later or only sometimes, and for a site that has not been published since they were added.
2. Is data-site exactly "your-site-id", and is src exactly "https://analytics.example.com/f.js"? A framework or a plugin can rename the attributes, bundle the script, or hold it back until somebody moves the mouse. Leave f.js out of all of that.
3. Does a consent banner or a tag manager hold the script back until a visitor agrees? Then it does what it should. Do not change that, but tell me, and say yes in the banner when you try it.
4. Is there a content security policy, in a header, in a meta tag, in the configuration of the host or in a plugin? script-src and connect-src have to allow https://analytics.example.com. The first line needs the nonce that the policy uses, or 'sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=' in script-src. Leave the hash out when 'unsafe-inline' is there, because browsers ignore that beside a hash.
5. Which domain is the site on? Visits count only on example.com and below. If it is another one, tell me, and I add it in FrondSight under Settings, Site.
6. Does a cache, a service worker or a proxy of ours still hand out the page as it was before, or answer in place of https://analytics.example.com?

To see it for yourself, add data-debug="true" to the second line and open the site in a browser. The script then says in the console what it sent, what was answered, and what was left out and why. On localhost it needs data-local="true" as well. Take both off again when you are done.

Do not add other tracking, and never send names, email addresses, phone numbers or anything a person has written.
```
