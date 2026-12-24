# Payments from other providers

[Stripe](server.md#stripe) has a page of its own. Polar, Paddle, Dodo Payments, Creem, WooCommerce and Shopify are connected in the same place: **Settings → Payments**, under *Other payment providers*. Several can be connected at the same time, and next to Stripe.

These six are new. They were tried against made-up servers, and not yet against real accounts. Compare the totals with your provider after the first read, and tell us when they differ.

## Connect one

Choose the provider. The steps to make a key stand there, with a button to the right page where there is one.

| Provider | What you paste | What the key may do |
| --- | --- | --- |
| Polar | Access token | Read orders, subscriptions, refunds and disputes |
| Paddle | API key | Read transactions, subscriptions and adjustments |
| Dodo Payments | API key | Read-only reporting |
| Creem | API key | Read subscriptions and transactions, and set up webhooks |
| WooCommerce | Address of the shop, consumer key and consumer secret | Read |
| Shopify | Address of the shop, client ID and client secret | Read orders and customers |

Everything since your first day is read in the background. After that, each provider is asked every 30 minutes what is new. On an install of your own, `STRIPE_EVERY_MINUTES` in `.env` changes that for all of them.

A key can end by itself. The settings say so two weeks ahead, and the site's alerts go out once when a key ends soon or no longer works.

A key for a sandbox works too, on a site that has no real payments from that provider yet. Its payments leave again when you disconnect it or paste a real key.

## Know at once when somebody pays

Creem and Shopify are asked for this by themselves when your FrondSight can be reached from the internet. For the others, open *To know at once when somebody pays* below the provider. It shows the address, the events to tick and where the secret goes. WooCommerce is the other way round: the secret stands in FrondSight, and you paste it into the shop.

Messages without the right signature are turned away. A message that comes twice counts once, and what was missed comes with the next read.

## How a payment finds its visit

A payment counts as revenue in any case. To know which visit led to it, the checkout has to carry one of these:

- Your own id of the customer, as `account_id`. When that account signed up on your site, its visits are known already.
- The visit, as `frondsight_visit`. It stands in `frondsight.visit` in the browser.

| Provider | Where they go |
| --- | --- |
| Polar | `metadata` of the checkout. With `data-payments` on the script tag, links to `buy.polar.sh` carry the visit by themselves. |
| Paddle | `customData` of the checkout |
| Dodo Payments | `metadata` of the payment, the subscription or the checkout |
| Creem | `metadata` of the checkout |
| WooCommerce | Only the visit, in a field of the order called `_frondsight_visit` |
| Shopify | Only the visit, in an attribute of the cart called `frondsight_visit` |

```js
// In the browser: send the visit along when a checkout starts.
await fetch("/api/checkout", { method: "POST", body: JSON.stringify({ plan, visit: frondsight.visit }) });
```

```js
// On your server, for example with Polar.
await polar.checkouts.create({ products: [plan], metadata: { account_id: org.id, frondsight_visit: visit } });
```

The settings say how many payments have not found their customer.

## What counts

- Payments are what came in, tax included. Refunds are taken off on the day they were made. A payment that a bank took back counts as a refund.
- What a subscription is worth a month, for [recurring revenue](attribution.md#recurring-revenue), is counted without tax, and after discounts that never end.
- Dodo Payments can pass a payment on to your own Stripe account. It counts once, also when Stripe is connected as well.
- Amounts, currencies, ids, the names of plans and products, and dates are stored. Names, emails, addresses and card details are not.

## Disconnect

Payments and refunds that were read stay. Subscriptions leave, because nobody would say any more when one ends. Connecting the same account again brings them back, and nothing counts twice.

## Several currencies

Reports count in one currency, that of the site, and amounts in another one are converted into it. **Count other currencies as well** under **Settings → Site** says whether they are. It is on for a new site. A site from before that was so keeps what it had, and where money is missing from a sum, the page says how much and has the button to convert it.

- Each payment counts by the last rate that the European Central Bank had published before its day. The one of the day itself comes in the afternoon, and sums would change after that.
- A refund takes the rate of the payment that it gives back, so both together are nothing.
- A subscription keeps the rate of the day on which it began. With a new rate for each change, an old customer would look like an upgrade.
- What each amount was stays beside it. So you can switch it off again, or change the currency of the site, and everything is worked out anew from there.
- The bank has rates for about thirty currencies, from 1999 on. Amounts in any other one stay apart.

With the switch off, amounts in another currency stand apart and are in no sum, because adding dollars to euros gives a number that means nothing.

You can change the currency of a site whenever you like. A question before it says how much is counted anew. A large site takes a few minutes, and until then its pages say how far it is. When nearly all of your payments are in another currency than that of the site, **Revenue** asks whether you want to see the site in that one.

The rates are fetched once a day for the whole install. On your own install that begins with the first amount in another currency than that of its site, so an install that sells in one never asks the bank.
