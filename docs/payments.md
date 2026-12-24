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

Everything since your first day is read in the background. After that, each provider is asked every 30 minutes what is new, every five minutes while an [alert](alerts.md) waits for payments, and every minute while somebody looks at [Live](live.md). On an install of your own, `PAYMENTS_EVERY_MINUTES` in `.env` changes the 30 minutes for all of them, Stripe too. On a hosted service Paddle stays at 30 minutes, because it counts the questions of all customers together. With its webhook a payment is there at once.

A key can end by itself. The settings say so two weeks ahead, and the site's alerts go out once when a key ends soon or no longer works. An [assistant](claude.md) can ask how each provider is doing with `get_payment_connections`, and never sees a key.

A key for a sandbox works too, on a site that has no real payments from that provider yet. Its payments leave again when you disconnect it or paste a real key.

When you paste a key of another account, nothing changes before you have answered one question: do the payments that are here stay, because you moved, or do they go? Subscriptions of the former account leave either way. A shop of WooCommerce counts its orders from one, so there the old ones have to go.

## Know at once when somebody pays

Creem and Shopify are asked for this by themselves when your FrondSight can be reached from the internet. For the others, open *To know at once when somebody pays* below the provider. It shows the address, the events to tick and where the secret goes. WooCommerce is the other way round: the secret stands in FrondSight, and you paste it into the shop.

Messages without the right signature are turned away. A message that comes twice counts once, and what was missed comes with the next read.

## How a payment finds its visit

A payment counts as revenue in any case. To know which visit led to it, the checkout has to carry one of these:

- Your own id of the customer, as `account_id`, or as `user_id` where every person pays for themselves. Where people share an account, send both, and the person belongs to that account from then on. When they signed up on your site, their visits are known already.
- The visit, as `frondsight_visit`. It stands in `frondsight.visit` in the browser.

If your own database keeps the id that a customer has at the provider, that does it as well. [Connect it](database.md#subscriptions) and choose that column. All earlier payments then find their customer too.

| Provider | Where they go |
| --- | --- |
| Polar | `metadata` of the checkout. With `data-payments` on the script tag, links to `buy.polar.sh` carry the visit by themselves. |
| Paddle | `customData` of the checkout, or `custom_data` when your server makes it |
| Dodo Payments | `metadata` of the payment, the subscription or the checkout |
| Creem | `metadata` of the checkout |
| WooCommerce | Only the visit, in a field of the order called `_frondsight_visit` |
| Shopify | Only the visit, in an attribute of the cart called `frondsight_visit` |

```js
// In the browser: send the visit along when a checkout starts.
await fetch("/api/checkout", { method: "POST", body: JSON.stringify({ plan, visit: frondsight.visit }) });
```

A form that your server takes in needs no code. Give it `<input type="hidden" name="frondsight_visit">`, and the script fills in the visit when the form is sent.

```js
// On your server, for example with Polar.
await polar.checkouts.create({ products: [plan], metadata: { account_id: org.id, frondsight_visit: visit } });
```

Without a visit, leave its line out.

Whoever buys twice without an account is one customer when both payments name the same visit, or two visits of somebody who [agreed to be recognised](tracking.md#returning-visitors). Once one of the payments or your database names the account, all of it goes over to that.

The settings say how many payments have no known visit.

## What counts

- Payments are what came in, tax included. Refunds are taken off on the day they were made. A payment that a bank took back counts as a refund.
- What a subscription is worth a month, for [recurring revenue](attribution.md#recurring-revenue), is counted without tax, and after discounts that never end.
- The first payment of a subscription counts as new, also after a trial. Every later one is a renewal, and what is paid for a larger plan in the middle of a period is a change.
- Dodo Payments can pass a payment on to your own Stripe account. It counts once, also when Stripe is connected as well.
- A shop on WooCommerce or Shopify can take cards through your own Stripe account. With both connected, an order counts once, as an order of the shop, and the settings say how many those are. Give money back in the shop, because its refunds are the ones that count.
- WooCommerce knows the number of the payment at Stripe. Shopify does not, so there the same amount within two minutes is taken for the same payment.
- What your own server or database tells about the same payments would count twice. FrondSight [looks for that](attribution.md#counted-twice) once a day.
- Amounts, currencies, ids, the names of plans and products, and dates are stored. Names, emails, addresses and card details are not.

## Disconnect

Payments and refunds that were read stay. Subscriptions leave, because nobody would say any more when one ends. Connecting the same account again brings them back, and nothing counts twice.

## Several currencies

Reports count in one currency, that of the site. Amounts in another one are left out of the sums and listed apart, because adding dollars to euros gives a number that means nothing.

Under **Settings → Site**, switch on **Count other currencies as well** to have them converted:

- Each payment counts by the last rate that the European Central Bank had published before its day. The one of the day itself comes in the afternoon, and sums would change after that.
- A refund takes the rate of the payment that it gives back, so both together are nothing.
- A subscription keeps the rate of the day on which it began. With a new rate for each change, an old customer would look like an upgrade.
- What each amount was stays beside it. So you can switch it off again, or change the currency of the site, and everything is worked out anew from there.
- The bank has rates for about thirty currencies, from 1999 on. Amounts in any other one stay apart.

The rates are fetched once a day for the whole install. On your own install that begins when the first site switches it on.
