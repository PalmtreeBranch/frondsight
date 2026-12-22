# Track a website

Put the script in the head of every page. **Settings → Tracking** has it with your address and site id filled in.

```html
<script defer src="https://analytics.example.com/f.js" data-site="your-site-id"></script>
```

It counts page views, also in single page apps, along with the source of each visit. It sets no cookies and stores nothing on the device.

## Say who the account is

Do this after sign-in. Use ids from your own database, never names, emails or phone numbers.

```js
frondsight("identify", { accountId: org.id, userId: user.id });
frondsight("reset"); // on sign-out
```

That one call is what connects an account to the ad, search or link that brought it.

## Events

```js
frondsight("track", "report_exported", { format: "pdf" });
```

Or without code:

```html
<button data-frondsight-event="demo_requested" data-frondsight-prop-place="footer">Book a demo</button>
```

Calls made before the script has loaded are kept if you add this line above it:

```html
<script>window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }</script>
```

The browser can be blocked or closed, and anyone can send made-up data to a public address. Record what matters, such as signups and payments, [from your server](server.md) or [your database](database.md).

## Returning visitors

Without cookies, a visitor is recognised for one day. A person who comes back tomorrow counts as a new visitor until they sign in. If you ask for consent and get it, call `frondsight("consent", true)` to keep a random id in `localStorage`. `frondsight("consent", false)` removes it. Browsers that send Global Privacy Control are never given one.

## Script settings

| Attribute | Does |
| --- | --- |
| `data-site` | The site id. Required. |
| `data-auto="false"` | Turns automatic page views off. Send them with `frondsight("page")`. |
| `data-local="true"` | Counts visits on localhost too, for testing. |
| `data-api` | Sends to another address, for a proxy on your own domain. |

To leave your own visits out, run `localStorage.setItem("frondsight_ignore", "1")` in the browser console on your site.

If your site has a content security policy, allow your FrondSight address in `script-src` and `connect-src`.
