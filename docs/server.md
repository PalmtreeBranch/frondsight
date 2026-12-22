# Send events from your server

Create a write key under **Settings → Tracking**. Keep it on the server.

## JavaScript

Copy [`sdk/frondsight.mjs`](../sdk/frondsight.mjs) into your project. It is one file without dependencies, and there are types in [`sdk/frondsight.d.mts`](../sdk/frondsight.d.mts).

```js
import { createFrondSight } from "./frondsight.mjs";

const analytics = createFrondSight({ url: "https://analytics.example.com", key: process.env.FRONDSIGHT_WRITE_KEY });

analytics.track("onboarding_completed", { accountId: org.id, userId: user.id, props: { plan: "pro" } });
analytics.track("invoice_paid", { accountId: org.id, revenue: 49, currency: "EUR", id: `invoice:${invoice.id}` });
await analytics.identify({ accountId: org.id, accountProps: { plan: "pro" }, accountCreatedAt: org.createdAt });
await analytics.flush(); // before a serverless function returns
```

Events are sent in batches in the background. If FrondSight is down, your app carries on and `onError` is called. Without a key, every call does nothing, which suits tests and local work.

## Any other language

```bash
curl https://analytics.example.com/api/v1/events \
  -H "authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "content-type: application/json" \
  -d '{"events":[{"event":"signup_completed","accountId":"org_1","id":"signup:org_1"}]}'
```

| Field | |
| --- | --- |
| `event` | Required. Lowercase words with underscores work best. |
| `accountId`, `userId` | Ids from your database. |
| `props` | Text, numbers, true or false. |
| `revenue`, `currency` | An amount in whole units, not cents. Refunds are negative. |
| `timestamp` | ISO 8601. The time it arrives, if left out. |
| `id` | Your own id for the event. The same id is only stored once, so a retry is safe. |

Up to 100 events and 1 MB per call. The answer says how many were accepted, how many were duplicates, and what was wrong with the rest.

`POST /api/v1/identify` takes `accountId`, `userId`, `accountProps`, `userProps`, `accountCreatedAt` and `attribution`.

## Stripe

Under **Settings → Stripe** there is an address to add as a webhook in Stripe, with the list of events to select. Paste the signing secret back. Put your account id in the customer's or subscription's metadata as `account_id`, so a payment can be tied to an account. Amounts, currencies and ids are kept. Names, emails and card details are not.
