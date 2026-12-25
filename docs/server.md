# Send events from your server

Make a key with the set **Server** under **Settings → API and assistants**. It can send events and erase people, so keep it on the server. It does what [whoever made it](people.md#change-or-remove-somebody) may do at that moment, so make it with the account of somebody who stays.

To ask for reports and write notes by hand, there is [a program for the terminal](terminal.md). `scripts/frondsight.ts` is something else: the commands of the server that FrondSight runs on, such as [a new password](hosting.md#when-something-is-wrong).

## JavaScript

Copy [`sdk/frondsight.mjs`](../sdk/frondsight.mjs) into your project. It is one file without dependencies, for Node 18 or newer, Deno, Bun and edge runtimes, and the types are in [`sdk/frondsight.d.mts`](../sdk/frondsight.d.mts). Your FrondSight serves the same file at `/sdk/frondsight.mjs`.

```js
import { createFrondSight } from "./frondsight.mjs";

const analytics = createFrondSight({ url: "https://analytics.example.com", key: process.env.FRONDSIGHT_WRITE_KEY });

analytics.track("signup_completed", { accountId: org.id, userId: user.id, visit });
analytics.track("onboarding_completed", { accountId: org.id, userId: user.id, props: { template: "blank" } });
analytics.track("seat_added", { accountId: org.id, props: { seats: 5 }, id: `seat:${seat.id}` });

await analytics.identify({ accountId: org.id, accountProps: { plan: "pro" }, accountCreatedAt: org.createdAt });
await analytics.flush(); // before a serverless function returns
```

`url` is the address where you read the reports, and `visit` is `frondsight.visit` from the page where the person signed up. [How to send it along](tracking.md#tie-a-signup-or-a-payment-to-its-visit). Payments come from [Stripe](#stripe) or [another provider](payments.md), so leave them out here, or they count twice.

Leave the amount out when Stripe or another [payment provider](payments.md) is connected. The same payment from both [counts twice](attribution.md#counted-twice).

`track` returns at once and sends in the background, 20 events at a time or every two seconds. If FrondSight is down, your app carries on, up to 10,000 events wait, and `onError` is called. Without a key every call does nothing, which suits tests and local work.

## Any other language

Python, PHP, Ruby, Go and whatever else can send JSON over HTTP:

```bash
curl https://analytics.example.com/api/v1/events \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"events":[{"event":"signup_completed","accountId":"org_1","id":"signup:org_1"}]}'
```

| Field | |
| --- | --- |
| `event` | Required. Lowercase words with underscores work best. |
| `accountId`, `userId` | [Ids from your database](#accounts-and-users). One of accountId, userId and visit is required. |
| `props` | Text, numbers, true or false. |
| `revenue`, `currency` | Only for money that no provider tells about. An amount in whole units, so 49 and not 4900. Without a currency it is that of the site, and another one is [converted or listed apart](payments.md#several-currencies). A refund is an event of its own with a negative amount. The property `reason` says [what it was for](revenue.md#new-renewals-and-refunds), and `payment`, on both, which payment a refund gives back. `renewal: true` is short for the reason `renewal`, and `refunded: true` with an amount above zero is refused. [Payments](payments.md#from-your-own-server) have an address of their own, which needs no account. |
| `timestamp` | ISO 8601, or a Unix time. The time it arrives, if left out. |
| `id` | Your own id for the event. The same id is stored once, so a retry is safe. |
| `visit` | `frondsight.visit` from the page. The event then belongs to that visit, also in filters and funnels. The visit gets neither longer nor another source by it. |

Up to 100 events and 1 MB per call. The answer counts what was accepted and what was a duplicate, and says what was wrong with the rest. `unknownVisits` is how many named a visit that is not here, for example because an ad blocker stopped the script. Such an event is stored all the same when it has an accountId or a userId.

| Answer | What it means | What to do |
| --- | --- | --- |
| 200 | At least one event was stored, or was there already. `errors` lists the others by their `index`, each with what was wrong. | Correct those. The rest is stored. |
| 400, 413 | Nothing was stored. `error` or `errors` says why. | Correct it. The same once more gets the same answer. |
| 401 | The key is missing, it was revoked or it has ended. | Make a new one under **Settings → API and assistants**. |
| 403 | The key was not made for this, or whoever made it may no longer do it. | Tick the right that `error` names, or let somebody who may take the key over. |
| 402 | [On a service](#on-a-service), the workspace has no plan any more, or its month is full. `error` says which. | An admin of the workspace can choose a plan, or a larger one. Sending again changes nothing until then, or until a new month begins. |
| 429, 503 | Too much came at once. | Send the same again after the seconds in `retry-after`. With an `id`, nothing is stored twice. |

After 429, 503 or no answer at all, the JavaScript file tries twice more by itself. What still fails then goes to `onError`, like every other error.

The other calls on this page answer in the same way.

`POST /api/v1/identify` describes an account or a person without counting as activity. It takes `accountId`, `userId`, `accountProps`, `userProps`, `accountCreatedAt`, `visit`, and `attribution` for a source you recorded yourself:

```json
{
  "accountId": "org_1",
  "accountProps": { "plan": "pro" },
  "accountCreatedAt": "2026-03-01T09:00:00Z",
  "attribution": { "utm_source": "newsletter", "utm_medium": "email", "referrer": "https://example.org" }
}
```

The answer says what it was about:

| Field | |
| --- | --- |
| `account`, `user` | The ids it was stored under. `account` is null when only a user was named and nobody has said yet which account they are in. What you sent about the account is not kept then, so send it again with the `accountId`. |
| `visit` | `joined` when the visit is theirs now. `unknown` when it is not here. `taken` when it belongs to somebody else already, and stays theirs. Null when you named none. |
| `created` | Whether the account is new here. |
| `droppedProps` | Properties that were left out, because they can name a person or are too long. |

### Accounts and users

An account is whatever pays you, such as a company, and a user is one person in it. Where every person pays for themselves, a user id alone is enough: on the page, on your server and in the metadata of a payment. The user is the account then, under the same id.

When your server or your database names an account for a user, or one that is no user here, people do share accounts. What a user did and paid before moves into the account that is named for them, and from then on a user alone makes no account any more. So where every person pays for themselves, always say `userId`, and not `accountId` in one place and `userId` in another: somebody whose browser stopped the script would look like a company. A page cannot decide this, because anybody can write anything there. **Settings → Site** says which of the two holds, and an admin can settle it. When it changes to users, those who are here already become accounts within minutes, with what they did and the day of their signup.

The names `account_id` and `user_id` work as well, and a number is as good as a text. An email address, a phone number or an IP address is refused as an id. No id of your own to give? Make one on your server: `hmac_sha256(a secret of yours, the email address in small letters)`.

### On a service

Where somebody else runs FrondSight for you, three things are different from an install of your own:

- **A month can be full.** It has room for more events than your plan, and the page with the prices says for how many. On average an event can bring 2 kB, its properties included. When a month is full, nothing more is taken in until the next one begins, or until an admin chooses a larger plan. The reports say from which days something is missing.
- **Old events are refused.** A site keeps visits and events for a time that stands under **Settings → Site**. What is older is not taken in, apart from payments and leads.
- **Erasing always works**, also after a plan has ended.

## Leads

[The attribute on the page](tracking.md#leads) says that somebody asked. Your server knows who it was, so it can follow the lead until it pays, also weeks later and on another computer.

Put a hidden field in the form. The script fills it in when the form is sent:

```html
<form data-frondsight-lead="Demo request">
  <input type="hidden" name="frondsight_visit">
  ...
</form>
```

Then tell about the lead twice, with the id it has in your own database:

```js
// When the form has been saved
await analytics.lead({ id: request.id, kind: "Demo request", visit: form.frondsight_visit });

// When you know which account it became
await analytics.lead({ id: request.id, status: "won", accountId: org.id });
```

The page and your server are talking about the same lead here, and it counts once. For that, `visit` has to come along and the kind has to be the same on both sides. The same `id` always means the same lead: what you send changes, and what you leave out stays.

In any other language, send one lead, or up to 100 as `{"leads":[...]}`:

```bash
curl https://analytics.example.com/api/v1/leads \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"id":"call_81","kind":"Phone call","status":"new","props":{"minutes":4},"attribution":{"utm_source":"facebook","utm_medium":"paid_social","utm_campaign":"autumn-video"}}'
```

| Field | |
| --- | --- |
| `id` | Your own id for the request, the call or the booking. |
| `kind` | What it is, in your own words. One of `kind`, `id` and `visit` is required. |
| `visit` | What the hidden field held, or `frondsight.visit` from the page. |
| `accountId`, `userId` | Whom the lead became. |
| `status` | How far it got, in your own words, such as `called` or `won`. |
| `props` | Details to split the report by: text, numbers, true or false. |
| `timestamp`, `path` | When it happened, and on which page. |
| `attribution` | Where a lead without a visit came from, with the same fields as for an account. |

The last one is for a call to a number that stands only in one ad. When the caller becomes a customer, the ad gets the credit.

## Stripe

**Settings → Payments** asks for a key that can only read. The button there opens the page in Stripe where you make one, with its permissions ticked. Paste the key back. FrondSight reads every payment, refund and subscription since your first day, and then asks every 30 minutes what is new, and every minute while somebody looks at [Live](live.md). On an install of your own, `PAYMENTS_EVERY_MINUTES` in `.env` changes the 30 minutes.

A key that could change something in Stripe is refused, and the one you paste is stored encrypted. FrondSight asks Stripe and not the other way around, so this also works with an install on your own computer.

What is the same for every provider stands under [Payment providers](payments.md): how to read everything again, what the page after paying can do, and what counts.

If some of your customers pay by invoice instead, read their subscriptions [from your database](database.md#subscriptions) at the same time.

If nothing is ticked when the page opens, set nine permissions to Read by hand, and leave the rest at None.
These are the permissions: Charges and refunds, Checkout Sessions, Customers, Events, Invoices, Prices, Products, Subscriptions and Payment Disputes.

It also works without two of them. A key without Payment Disputes leaves lost disputes in the revenue, and one without Customers does not see what your system wrote on a customer. The settings say so, and once you tick them, what was missed is read by itself.

### How a payment finds its account

Payment links, Stripe's buy button and its pricing table need no code. With `data-payments` on the script tag they carry [the visit](tracking.md#tie-a-signup-or-a-payment-to-its-visit) by themselves. A checkout that your server makes can say two things about itself in its metadata, one of them or both:

- **`account_id`**, your own id of the account: whose it is. It counts on the checkout, the subscription, the payment and the customer. `org_id` and `organization_id` work as well, and `user_id` stands for the account that this user is in. With both, the user belongs to that account from then on, together with what they did and paid before, unless they are in another one already. If the customer already carries an id that FrondSight knows, under any name, that works too.
- **`frondsight_visit`**, the visit that led to it: where they came from. It stands in `frondsight.visit` in the browser, and counts on the checkout, the subscription and the payment.

```js
// On your server. `visit` is what your page sent along with the request. Without one, leave the line out.
await stripe.checkout.sessions.create({
  mode: "subscription", line_items, metadata: { account_id: org.id, frondsight_visit: visit },
  success_url: "https://example.com/welcome?session_id={CHECKOUT_SESSION_ID}",
});
```

Stripe writes the number of the checkout into that address, and the script on the page passes it on. So the payment finds its visit there too, also when nothing stands in the metadata. [More about it](payments.md#the-page-after-paying-says-it).

For a payment form of your own, the same two lines go into the metadata of the PaymentIntent:

```js
await stripe.paymentIntents.create({ amount: 4900, currency: "eur", customer, metadata: { account_id: org.id, frondsight_visit: visit } });
```

If you put an id of your own into the `client_reference_id` of a link instead, use letters, digits, `-` and `_`, and at most 200 of them. Stripe drops any other id without a word. Such an id has no name, so it counts as that of an account, or of the user who was signed in on the page. When you count both your accounts and your users 1, 2, 3, write the id into the metadata instead, under its name.

Whoever pays without any of this is a customer all the same, under the number they have at Stripe. Nobody counts that as a signup. Once their account is known, also much later, their earlier payments go over to it. When a user moves from one account to another, what they paid until then stays with the former one. The settings say how many payments have no known visit.

### What counts

- Paid invoices, checkouts, payments through a form of your own, and refunds. An invoice that you marked as paid outside Stripe counts as well.
- Payments are what came in, VAT included. What a subscription is worth a month, for [recurring revenue](attribution.md#recurring-revenue), is counted the way Stripe does it: without tax, trials and usage, and after discounts that never end.
- The first payment of a subscription counts as new, also after a trial or a free month. Every later one is a renewal, and what is paid for a larger plan in the middle of a month is a change.
- A dispute that you lost counts as a refund, on the day on which it was opened. One that is still open, or that you won, takes nothing off.
- Amounts, currencies, ids, plan names and dates are stored. Names, emails and card details are not.

A key from a sandbox works too, to try it out. Its payments leave again when you connect the real one.

### A webhook, to know at once

When half an hour is too long to wait for a payment, open **Set up a webhook** in the row of Stripe. It has the address to add in Stripe and the events to select. Take **Snapshot** as the payload format there. Stripe suggests Thin, which holds no amounts. Stripe has to be able to reach your FrondSight, so this does not work with an install on your own computer.

Next to the key, nothing counts twice. On its own, a webhook knows only payments from then on, and nothing about recurring revenue.

It counts payments from a form of your own too, as long as `payment_intent.succeeded` and `invoice_payment.paid` are ticked. Stripe tells of one payment in several messages, and a payment, its invoice and its checkout count once, whichever comes first. A webhook from before this goes on as it was, and the settings name the events that it misses.

## Ad spend

```bash
curl https://analytics.example.com/api/v1/spend \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"rows":[{"date":"2026-12-01","source":"google","campaign":"spring-launch","amount":250}]}'
```

A row takes `date`, or `from` and `to` for a longer period, plus `source`, `campaign`, `campaignId`, `channel` and `amount` in the site's currency. When the site [counts other currencies as well](payments.md#several-currencies), a row can say in `currency` what its amount is in. `campaignId` is the number the campaign has in the ad account, in quotes, because some are too long for a number in JSON. With it, the cost still finds its campaign after a rename, and visits that know only the number [get the name](attribution.md#which-campaign-an-ad-belongs-to). The same days and campaign sent again replace the amount, so you can send the last week every day. Up to 1,000 rows per call.

## Erase

```bash
curl https://analytics.example.com/api/v1/erase \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"accountId":"org_1"}'
```

Send `accountId` for an account and everybody in it, `userId` for one person, or `visitorId` for [a visitor who agreed to be recognised](privacy.md#a-visitor-who-agreed). One id at a time. [What happens then](privacy.md#delete-someone).

The answer is `{"ok":true,"found":true,"eventsDeleted":12}`, for a visitor with `visitsDeleted` too. `found` is false when nothing was stored under that id.

## Read the numbers

The reports can be read over HTTP too, with a key that may read. [How](claude.md#the-same-reports-over-http).
