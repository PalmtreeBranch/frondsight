# Send events from your server

Create a write key under **Settings → Tracking**. It can send events and erase accounts, so keep it on the server.

## JavaScript

Copy [`sdk/frondsight.mjs`](../sdk/frondsight.mjs) into your project. It is one file without dependencies, for Node 18 or newer, Deno, Bun and edge runtimes, and the types are in [`sdk/frondsight.d.mts`](../sdk/frondsight.d.mts). Your FrondSight serves the same file at `/sdk/frondsight.mjs`.

```js
import { createFrondSight } from "./frondsight.mjs";

const analytics = createFrondSight({ url: "https://analytics.example.com", key: process.env.FRONDSIGHT_WRITE_KEY });

analytics.track("signup_completed", { accountId: org.id, userId: user.id, visit });
analytics.track("onboarding_completed", { accountId: org.id, userId: user.id, props: { template: "blank" } });
analytics.track("invoice_paid", { accountId: org.id, revenue: 49, currency: "EUR", id: `invoice:${invoice.id}` });

await analytics.identify({ accountId: org.id, accountProps: { plan: "pro" }, accountCreatedAt: org.createdAt });
await analytics.flush(); // before a serverless function returns
```

`visit` is `frondsight.visit` from the page where the person signed up. [How to send it along](tracking.md#tie-a-signup-or-a-payment-to-its-visit).

`track` returns at once and sends in the background, 20 events at a time or every two seconds. If FrondSight is down, your app carries on, up to 10,000 events wait, and `onError` is called. Without a key every call does nothing, which suits tests and local work.

## Any other language

```bash
curl https://analytics.example.com/api/v1/events \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"events":[{"event":"signup_completed","accountId":"org_1","id":"signup:org_1"}]}'
```

| Field | |
| --- | --- |
| `event` | Required. Lowercase words with underscores work best. |
| `accountId`, `userId` | Ids from your database. One of them is required. |
| `props` | Text, numbers, true or false. |
| `revenue`, `currency` | An amount in whole units, so 49 and not 4900. Refunds are negative. |
| `timestamp` | ISO 8601, or a Unix time. The time it arrives, if left out. |
| `id` | Your own id for the event. The same id is stored once, so a retry is safe. |
| `visit` | `frondsight.visit` from the page. |

Up to 100 events and 1 MB per call. The answer counts what was accepted and what was a duplicate, and says what was wrong with the rest.

`POST /api/v1/identify` describes an account or a person without counting as activity. It takes `accountId`, `userId`, `accountProps`, `userProps`, `accountCreatedAt`, `visit`, and `attribution` for a source you recorded yourself:

```json
{
  "accountId": "org_1",
  "accountProps": { "plan": "pro" },
  "accountCreatedAt": "2026-03-01T09:00:00Z",
  "attribution": { "utm_source": "newsletter", "utm_medium": "email", "referrer": "https://example.org" }
}
```

## Stripe

**Settings → Stripe** asks for a key that can only read. The button there opens the page in Stripe where you make one, with its permissions ticked. Paste the key back. FrondSight reads every payment, refund and subscription since your first day, and then asks every 30 minutes what is new. `STRIPE_EVERY_MINUTES` in `.env` changes that.

A key that could change something in Stripe is refused, and the one you paste is stored encrypted. FrondSight asks Stripe and not the other way around, so this also works on your own computer.

If nothing is ticked when the page opens, set eight permissions to Read by hand, and leave the rest at None.
These are the permissions: Charges and refunds, Checkout Sessions, Customers, Events, Invoices, Prices, Products and Subscriptions.

### How a payment finds its account

- **Your own id.** Put it in the metadata of the customer, the subscription or the checkout, as `account_id`. If the customer already carries an id that FrondSight knows, under any name, that works too. An id you add later also counts for the payments before it.
- **The visit.** With `data-payments` on the script tag, Stripe payment links carry [the visit](tracking.md#tie-a-signup-or-a-payment-to-its-visit). Somebody who buys without an account in your product then becomes one, under their Stripe customer id.

Payments of which nobody knows whose they are still count as revenue. The settings page says how many there are.

### What counts

- Paid invoices, checkouts, payments through a form of your own, and refunds. An invoice that you marked as paid outside Stripe counts as well.
- Payments are what came in, VAT included. What a subscription is worth a month, for [recurring revenue](attribution.md#recurring-revenue), is counted the way Stripe does it: without tax, trials and usage, and after discounts that never end.
- A dispute is not subtracted, not even a lost one.
- Amounts, currencies, ids, plan names and dates are stored. Names, emails and card details are not.

A key from a sandbox works too, to try it out. Its payments leave again when you connect the real one.

### A webhook, to know at once

When half an hour is too long to wait for a payment, open **Set up a webhook** on the same page. It has the address to add in Stripe and the events to select. Take **Snapshot** as the payload format there. Stripe suggests Thin, which holds no amounts. Stripe has to be able to reach your FrondSight, so this does not work on your own computer.

Next to the key, nothing counts twice. On its own, a webhook knows only payments from then on, and nothing about recurring revenue. It also leaves out payments from a form of your own, with a PaymentIntent and no invoice: what Stripe sends about them does not say whether they belong to an invoice.

## Ad spend

```bash
curl https://analytics.example.com/api/v1/spend \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"rows":[{"date":"2026-12-01","source":"google","campaign":"spring-launch","amount":250}]}'
```

A row takes `date`, or `from` and `to` for a longer period, plus `source`, `campaign`, `campaignId`, `channel` and `amount` in the site's currency. `campaignId` is the number the campaign has in the ad account, in quotes, because some are too long for a number in JSON. With it, the cost still finds its campaign after a rename, and visits that know only the number [get the name](attribution.md#which-campaign-an-ad-belongs-to). The same days and campaign sent again replace the amount, so you can send the last week every day. Up to 1,000 rows per call.

## Erase

```bash
curl https://analytics.example.com/api/v1/erase \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"accountId":"org_1"}'
```

Send `accountId` for an account and everybody in it, or `userId` for one person. [What happens then](privacy.md#delete-someone).

## Read the numbers

The reports can be read over HTTP too, with a read key. [How](claude.md#the-same-reports-over-http).
