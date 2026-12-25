# Payment providers

Stripe, Polar, Paddle, Dodo Payments, Creem, WooCommerce and Shopify are connected in one place: **Settings → Payments**. Each has a row there that says how it is doing, and several can be connected at the same time. What only Stripe has, such as the permissions of its key, stands [in the guide for your server](server.md#stripe). Whatever anybody else takes, such as an app store or a bank, can come [from your server](server.md) or [from your database](database.md).

All but Stripe are marked as a test version. They were tried against made-up servers, and not yet with a real account. Compare the totals with your provider after the first read, and tell us when they differ.

## Connect one

Press **Connect** beside your provider. The steps to make a key stand there, with a button to the right page where there is one.

| Provider | What you paste | What the key may do |
| --- | --- | --- |
| Stripe | Restricted key | Read, and nothing else |
| Polar | Access token | Read orders, subscriptions, refunds and disputes |
| Paddle | API key | Read transactions, subscriptions and adjustments |
| Dodo Payments | API key | Read-only reporting |
| Creem | API key | Read subscriptions and transactions, and set up webhooks |
| WooCommerce | Address of the shop, consumer key and consumer secret | Read |
| Shopify | Address of the shop, client ID and client secret | Read orders and customers |

Everything since your first day is read in the background, and the row says how far it has come. After that, each provider is asked every 30 minutes what is new, every five minutes while an [alert](alerts.md) waits for payments, and every minute while somebody looks at [Live](live.md). On an install of your own, `PAYMENTS_EVERY_MINUTES` in `.env` changes the 30 minutes for all of them. On a hosted service Paddle stays at 30 minutes, because it counts the questions of all customers together. With a [webhook](#know-at-once-when-somebody-pays) a payment is there at once.

A key for a sandbox works too, on a site that has no real payments from that provider yet. Its payments leave again when you disconnect it or paste a real key.

## Look after a connection

**Manage** opens what can be done with a provider that is connected:

- **Ask now** looks for what is new.
- **Read everything again** goes through all of it since your first day, for when a total does not look right. Nothing counts twice, and payments that you chose to ignore stay out. It works once an hour.
- **Use another key** is for a key that ends or that was replaced.
- **Only some products** is for an account that takes the money of [several sites](#one-account-for-several-sites).
- **What it read** lists how many payments, refunds and subscriptions are here.

A key can end by itself. The row says so two weeks ahead, and the site's alerts go out once when a key ends soon or no longer works. An [assistant](claude.md) can ask how each provider is doing with `get_payment_connections`, and never sees a key.

When you paste a key of another account, nothing changes before you have answered one question: do the payments that are here stay, because you moved, or do they go? Subscriptions of the former account leave either way. A shop of WooCommerce counts its orders from one, so there the old ones have to go.

### One account for several sites

One account can be connected to several of your sites. Then each of them counts all of its payments, and the row says so. That is right for two views of one shop.

Where each site sells products of its own, open **Manage** and then **Only some products**. It lists what the account sells at Stripe, Polar or Paddle, with everything ticked at first:

- What you untick does not count on this site. Its payments, refunds and subscriptions leave, and they come back from the provider when you tick it again. For that everything is read again, once an hour at most.
- A payment or a subscription with several products counts as a whole when one of them is ticked.
- What you sell later does not count until you tick it, and the row asks you about it. As long as everything is ticked, new products count by themselves.
- **Payments that name no product** are, at Stripe, those that a form of your own takes without an invoice and without Stripe's checkout page, and what was made up for a single sale.
- The list names everything the account sells, also for sites that not everybody here may open. So it is for whoever gave the key, and for editors and admins who are [in for all sites](people.md#all-sites-or-some-of-them).

At the other providers all payments of the account count.

## Know at once when somebody pays

Creem and Shopify are asked for this by themselves when your FrondSight can be reached from the internet. For the others, open **Set up a webhook** in the row of the provider. It shows the address, the events to tick and where the secret goes. WooCommerce is the other way round: the secret stands in FrondSight, and you paste it into the shop.

Messages without the right signature are turned away. A message that comes twice counts once, and what was missed comes with the next read.

## How a payment finds its visit

A payment counts as revenue in any case. To say which ad, search or link led to it, FrondSight has to know the visit behind it. There are four ways, and one of them is enough.

### The script takes it along

Add `data-payments="true"` to the [script tag](tracking.md#tie-a-signup-or-a-payment-to-its-visit). From then on these carry the visit by themselves: payment links of Stripe and Polar, forms that lead to one, Stripe's buy button and pricing table, and the buttons of Polar and Paddle that open a window over your page. A payment page on a domain of your own needs one attribute, and a button that opens it by script one line. [Both stand here](tracking.md#tie-a-signup-or-a-payment-to-its-visit).

### The page after paying says it

Buyers come back to a page of yours after they have paid, and its address can hold the number of their checkout. The script passes the number on, and the payment with this number belongs to that visit. It needs nothing in the checkout itself.

| Provider | Where to send buyers |
| --- | --- |
| Stripe | `https://example.com/thanks?session_id={CHECKOUT_SESSION_ID}`, for a payment link under *After the payment*, and as `success_url` when your server makes the checkout |
| Polar | `https://example.com/thanks?checkout_id={CHECKOUT_ID}`, as the success URL |
| Paddle | Nothing to do. Where Paddle leads to a page of yours to pay on, the number is in its address already, as `_ptxn`. |

Write the last part as it stands here. The provider puts the number in its place. Any other number in an address stays on your page.

This also helps with a payment link in a mail, which leads past your website. Put [campaign tags](attribution.md#channels) on the link, such as `?utm_source=newsletter&utm_medium=email`. Stripe adds them to the page after paying, so the payment stands under Email. The visit begins a moment after the payment then. Funnels, **Buyers** and the page of the account still say that they paid in it.

### The checkout carries it

A checkout that your server makes, or that you open by code, takes the visit under the name `frondsight_visit`. In the browser it stands in `frondsight.visit`.

| Provider | Where it goes |
| --- | --- |
| Stripe | `metadata` of the checkout, the subscription or the payment, or `client_reference_id` |
| Polar | `metadata` of the checkout |
| Paddle | `customData` of the checkout, or `custom_data` when your server makes it |
| Dodo Payments | `metadata` of the payment, the subscription or the checkout |
| Creem | `metadata` of the checkout |
| WooCommerce | A field of the order called `_frondsight_visit` |
| Shopify | An attribute of the cart called `frondsight_visit` |

```js
// In the browser: send the visit along when a checkout starts.
await fetch("/api/checkout", { method: "POST", body: JSON.stringify({ plan, visit: window.frondsight?.visit }) });
```

A form that your server takes in needs no code. Give it `<input type="hidden" name="frondsight_visit">`, and the script fills in the visit when the form is sent.

```js
// On your server, for example with Polar.
await polar.checkouts.create({ products: [plan], metadata: { account_id: org.id, frondsight_visit: visit } });
```

Without a visit, leave its line out. A purchase never has to wait for it.

### The checkout says whose it is

When people have an account in your product, put your own id of it into the same place as `account_id`, or as `user_id` where every person pays for themselves. Where people share an account, send both, and the person belongs to that account from then on. When they signed up on your site, their visits are known already. WooCommerce and Shopify have no place for it.

If your own database keeps the id that a customer has at the provider, that does it as well. [Connect it](database.md#subscriptions) and choose that column. All earlier payments then find their customer too.

Whoever buys twice without an account is one customer when both payments name the same visit, or two visits of somebody who [agreed to be recognised](tracking.md#returning-visitors). Once one of the payments or your database names the account, all of it goes over to that.

## Purchases without a visit

The row of a provider says how many purchases nobody knows the visit of, and what to do about it. It looks at the last 30 days, and at nothing from before your first visit. Renewals are left out, because nobody comes by for one.

- **They came through a payment link.** Add `data-payments` to the script tag. If it stands there already, the link was opened somewhere else, such as in a mail, or in a browser that blocks the script. For the first of these, [the page after paying](#the-page-after-paying-says-it) helps.
- **They carry DataFast's mark and not ours.** The row has the line to add beside it.
- **They carry nothing.** The checkout is made by your server or by code, so [it has to take the visit in](#the-checkout-carries-it).
- **They name a visit that is not here.** It belongs to another of your sites, you [leave it out](tracking.md#leave-your-own-visits-out), or a blocker stopped it.

Once a purchase carries a visit, the ones from before it stand apart. So the row says what is left to do, and not what you have put right already.

## See who paid

FrondSight knows ids and no names. So the page of an account, a single visit, Live and Revenue lead to the customer at your provider with one click, and so does a message about a payment. Dodo Payments, Creem and guests of a shop have no page that can be linked to. There the number stands instead, to look for it over there.

## What counts

- Payments are what came in, tax included. Refunds are taken off on the day they were made. A payment that a bank took back counts as a refund.
- What a subscription is worth a month, for [recurring revenue](attribution.md#recurring-revenue), is counted without tax, and after discounts that never end.
- The first payment of a subscription counts as new, also after a trial. Every later one is a renewal, and what is paid for a larger plan in the middle of a period is a change.
- Dodo Payments can pass a payment on to your own Stripe account. It counts once, also when Stripe is connected as well.
- A shop on WooCommerce or Shopify can take cards through your own Stripe account. With both connected, an order counts once, as an order of the shop, and the settings say how many those are. Give money back in the shop, because its refunds are the ones that count.
- WooCommerce knows the number of the payment at Stripe. Shopify does not, so there the same amount within two minutes is taken for the same payment.
- What your own server or database tells about the same payments would count twice. FrondSight [looks for that](attribution.md#counted-twice) once a day.
- Amounts, currencies, ids, the names of plans and products, and dates are stored. Names, emails, addresses and card details are not.

## From your own server

PayPal, an app store, a bank, Lemon Squeezy or an invoice of your own: whatever takes the money, your server can tell of it. Send a payment when it has come in, mostly from the webhook of whoever took it:

```bash
curl https://analytics.example.com/api/v1/payments \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"id":"PAY-4711","amount":29.99,"currency":"EUR","visit":"fs_visit_0a1b2c3d-0000-4000-8000-00000000000a"}'
```

- `id` is the number of the payment where it was taken. It counts once, however often you send it.
- `amount` is in whole units, tax included, and `currency` in three letters.
- `visit` is `frondsight.visit` from the page. With it the payment has a source. `accountId` or `userId` says who it was, if you know, and `customer` is their number where they paid, so later payments find the same account.
- Nobody has to be named. A payment without any of these counts as money, without a source.
- `renewal: true` is for a subscription that goes on. It brings no new customer. `amount: 0` begins a free trial.

Up to 100 go in one call, as a list. The answer says how many were stored and what was wrong with the others. [The API](api.md) has every field. **What was written for DataFast works as it is:** `transaction_id`, `customer_id`, `renewal`, `refunded` and `is_free_trial` mean the same here, and only the address and the key change. `datafast_visitor_id` says nothing here. Send `visit` in its place.

Send only payments that no connected provider tells of. [Counted twice](attribution.md#counted-twice) says what happens otherwise.

### When money goes back

Send the payment once more with `refunded: true`, and all of it goes back. For a part of it, or for several, give each refund an id of its own and say in `of` which payment it is about:

```json
{ "id": "REF-12", "refunded": true, "of": "PAY-4711", "amount": 10 }
```

A refund counts on the day on which it was made, for the account of its payment and by the same rate. More than was paid cannot go back. A refund that arrives before its payment waits for it.

### Subscriptions

[Recurring revenue](attribution.md#recurring-revenue) and trials need to know how a subscription stands. Send that to `/api/v1/subscriptions` when something changes, or send all of them once a night:

```json
{ "id": "sub-81", "accountId": "org_1", "status": "active", "plan": "Pro", "amount": 290, "interval": "year", "currency": "EUR" }
```

`status` is `trial`, `active`, `late`, `paused` or `ended`. What a month is worth is worked out from `amount` and `interval`, or you send `monthly`. FrondSight compares it with what it knew, and writes down who started, upgraded, downgraded and left. The payments themselves go to `/api/v1/payments` all the same. A subscription that a connected provider tells of is refused.

### Keep the visit until somebody pays

The page knows the visit, and your server is told of the payment later, sometimes by a machine that never saw the page. So take the visit along:

- **You make the order.** Send `frondsight.visit` with the form, keep it with the order, and read it from there when the money comes.
- **PayPal** gives back what stands in `custom_id` of the purchase, with every webhook. Put the visit there.
- **A link to a checkout somewhere else** mostly takes a reference in its address. Put the visit there, and the webhook brings it back.
- **An app store** can carry an id of the account: `appAccountToken` at Apple, which has to be a UUID, and `obfuscatedAccountId` at Google. Send it as `accountId`.
- **A bank transfer** knows only the number of your invoice. Look the account up by it, and send `accountId`.
- **Zapier, Make and the like** can send the call without a server: an action that posts JSON to the address, with the key in the header `Authorization`.

Leave `visit` out when you have none, and never let a purchase wait or fail because of FrondSight.

### When all you have is an email address

FrondSight keeps [no names and no addresses](privacy.md). Fields such as `email` and `name` are thrown away unread, and an address as an id is refused. Make an id out of it that only you can make, with a secret of your own:

```js
import { createHmac } from "node:crypto";
const customer = createHmac("sha256", process.env.CUSTOMER_ID_SECRET).update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
```

The same address always gives the same id, so all payments of one customer stand together. A plain hash without a secret is not enough, because anybody can hash a list of addresses and compare.

## Take payments out

A test, a payment of your own, or one that belongs to another product should not count. An admin takes it out:

- **One of them:** behind the three dots beside the payment, under **Latest payments** on Revenue, on the page of the account, or on that of the visit. A free trial that your server sent goes the same way.
- **Many at once:** under **Settings → Payments**, by days, by origin or by account. First you see how many they are and what they come to.
- **From a program:** `DELETE /api/v1/payments?id=PAY-4711`, or with `visit`, `account`, or `from` and `to`. It needs a key that may [delete for good](api.md#get-a-key), made by an admin. A word that it does not know is refused, so that nothing goes that you did not mean. More than 1,000 go in the background. The change [`delete_payments`](api.md#reports-and-addresses) does the same and can be tried with `dry`.

Refunds go with their payment. What your own server sent is deleted, and counts again when you send it again with the same `id`. What a provider or your database tells of would come back with the next reading, so it stays and is not counted any more. Nothing changes over there, and **Count it again** under **Settings → Payments** brings it back, one by one or all at once. Whoever [erases somebody](privacy.md#delete-someone) takes their payments out for good.

## Disconnect

Payments and refunds that were read stay. Subscriptions leave, because nobody would say any more when one ends. Connecting the same account again brings them back, and nothing counts twice.

## From a program

A program can connect a provider too, for example one that sets up a site for each of its customers. It needs [a key](api.md#get-a-key) with the right "Share and connect":

```bash
curl https://analytics.example.com/api/v1/changes/connect_payments \
  -H "Authorization: Bearer $FRONDSIGHT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"provider":"stripe","key":"rk_live_your_restricted_key"}'
```

| To do this | Ask |
| --- | --- |
| Connect a provider, or give it another key | `connect_payments` |
| Disconnect it | `disconnect_payments` |
| Read everything of it again | `read_payments_again` |
| Count payments once that you tell of as well | `count_payments_once` |
| See how each provider is doing | `get_payment_connections` |

- The key is tried first, and nothing changes when it does not work. No answer, no error and no log shows it.
- WooCommerce also takes `shop` and `secret`, and Shopify `shop` and `client`.
- When the key belongs to another account than the payments that are here, the answer is an error with the field `old`. Send `"old": "keep"` if you have moved, or `"old": "drop"` to take the former payments out. That needs the right "Take out what was counted" as well.
- An [assistant](claude.md) is never offered `connect_payments`, because a key that stands in a chat is no secret any more.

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
