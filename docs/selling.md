# How do you sell?

A payment counts as revenue as soon as [your provider is connected](payments.md). To say which ad, search or link led to it, FrondSight has to know the visit behind it. How the visit gets into the checkout depends on how you sell:

- [A payment link](#a-payment-link) of Stripe or Polar
- [Stripe's button or pricing table](#stripes-button-or-pricing-table)
- [A window over your page](#a-window-over-your-page), as Paddle and Polar have it
- [A checkout that your server makes](#a-checkout-that-your-server-makes)
- [A payment form of your own](#a-payment-form-of-your-own), such as Stripe Elements
- [A shop](#a-shop) with Shopify or WooCommerce
- [A site builder](#a-site-builder), such as Webflow, Framer, Lovable or Replit
- [Another provider, or invoices of your own](#another-provider-or-invoices-of-your-own)

You can also [let an assistant do it](#let-an-assistant-do-it). [The script](install.md) has to be on your site in any case.

The visit has a name, `frondsight.visit` in the browser, which looks like `fs_visit_` and a long number. It says nothing about the person. Where the script was blocked there is none, so the lines below leave it out then. A purchase never waits for it.

## A payment link

Add `data-payments="true"` to the script tag. That is all.

```html
<script async src="https://analytics.example.com/f.js"
  data-site="your-site-id"
  data-payments="true"></script>
```

A click on a link to `buy.stripe.com` or `buy.polar.sh` then takes the visit along, and so does a form that leads there. If somebody is signed in, it takes the id of their account. A link that already carries an id of yours keeps it.

Do your payment links have an address of your own, such as `pay.example.com`? Mark them. At Polar write `data-frondsight-pay="polar"`.

```html
<a href="https://pay.example.com/b/your-link"
  data-frondsight-pay>Buy</a>
```

A button that opens the page with code asks for the address first. Where the script was blocked, the link stays as it is.

```js
const link = "https://buy.stripe.com/your-link";
location.href = window.frondsight?.("pay", link) ?? link;
```

A link in an email leads past your website, and nobody knows a visit then. Put [campaign tags](attribution.md#channels) on it, and [send buyers to a page of yours](payments.md#the-page-after-paying-says-it) when they have paid.

## Stripe's button or pricing table

Paste them the way Stripe gives them to you. With `data-payments="true"` on the [script tag](#a-payment-link), both take the visit along.

If you put an id of your own into `client-reference-id`, it stays. It [finds the account](server.md#how-a-payment-finds-its-account).

## A window over your page

The buttons of Paddle and Polar that open a window need no code either. With `data-payments="true"` on the [script tag](#a-payment-link), everything with the class `paddle_button` or the attribute `data-polar-checkout` takes the visit along.

When your own code opens the window of Paddle, add one line to it:

```js
Paddle.Checkout.open({
  items: [{ priceId: "pri_...", quantity: 1 }],
  customData: { frondsight_visit: window.frondsight?.visit ?? null },
});
```

Every other window shows a checkout that your server has made. That includes the one Stripe can show inside your page.

## A checkout that your server makes

**The short way**, at Stripe and Polar: let the address of the page after paying end in `?session_id={CHECKOUT_SESSION_ID}`, or at Polar in `?checkout_id={CHECKOUT_ID}`. The script on that page [says which checkout it was](payments.md#the-page-after-paying-says-it). Only whoever closes the window right after paying is missed.

**The sure way** knows them too. First the visit goes to your server, together with what somebody wants to buy:

```js
await fetch("/api/checkout", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ plan, visit: window.frondsight?.visit }),
});
```

In a plain form, a hidden field does the same. The script fills it in when the form is sent.

```html
<form method="post" action="/checkout">
  <input type="hidden" name="frondsight_visit">
  <button>Buy</button>
</form>
```

Then your server puts it into the metadata of the checkout, under the name `frondsight_visit`. Because the visit comes from a browser, look at it first: Stripe refuses a checkout with a value that it does not like, and then nobody can buy.

```js
// JavaScript
const fits = /^fs_visit_[\w-]{8,40}$/.test(body.visit);
const session = await stripe.checkout.sessions.create({
  mode: "subscription",
  line_items: [{ price, quantity: 1 }],
  metadata: fits ? { frondsight_visit: body.visit } : {},
  success_url: "https://example.com/welcome",
});
```

```python
# Python
visit = form.get("frondsight_visit", "")
fits = re.fullmatch(r"fs_visit_[\w-]{8,40}", visit)
session = stripe.checkout.Session.create(
    mode="subscription",
    line_items=[{"price": price, "quantity": 1}],
    metadata={"frondsight_visit": visit} if fits else {},
    success_url="https://example.com/welcome",
)
```

```php
// PHP
$visit = $_POST['frondsight_visit'] ?? '';
$fits = preg_match('/^fs_visit_[\w-]{8,40}$/', $visit);
$session = $stripe->checkout->sessions->create(array_filter([
    'mode' => 'subscription',
    'line_items' => [['price' => $price, 'quantity' => 1]],
    'metadata' => $fits ? ['frondsight_visit' => $visit] : null,
    'success_url' => 'https://example.com/welcome',
]));
```

```php
// Laravel with Cashier
$visit = (string) $request->input('frondsight_visit');
$fits = preg_match('/^fs_visit_[\w-]{8,40}$/', $visit);
$subscription = $request->user()->newSubscription('default', $price);
return $subscription->checkout(array_filter([
    'metadata' => $fits ? ['frondsight_visit' => $visit] : null,
    'success_url' => route('welcome'),
    'cancel_url' => route('pricing'),
]));
```

```ruby
# Ruby
visit = params[:frondsight_visit].to_s[/\Afs_visit_[\w-]{8,40}\z/]
session = Stripe::Checkout::Session.create({
  mode: "subscription",
  line_items: [{ price: price, quantity: 1 }],
  metadata: { frondsight_visit: visit }.compact,
  success_url: "https://example.com/welcome",
})
```

The other providers take the same name, and most of them call the field metadata too:

| Provider | Where it goes |
| --- | --- |
| Polar | `metadata: { frondsight_visit: visit }` of the checkout |
| Paddle | `custom_data: { frondsight_visit: visit }` of the transaction. Paddle's own JavaScript calls it `customData`. |
| Dodo Payments | `metadata: { frondsight_visit: visit }` of the checkout, the payment or the subscription |
| Creem | `metadata: { frondsight_visit: visit }` of the checkout |

**If somebody is signed in when they pay**, put the id of their account next to it as `account_id`. Then the payment stands under that account. Without an id it stands under the number that the buyer has at your provider.

## A payment form of your own

With Stripe Elements you make a PaymentIntent or a subscription on your server. The visit comes along as [above](#a-checkout-that-your-server-makes), and both go into the metadata:

```js
const intent = await stripe.paymentIntents.create({
  amount: 4900,
  currency: "eur",
  customer,
  metadata: {
    account_id: org.id,
    ...(fits && { frondsight_visit: body.visit }),
  },
});
```

## A shop

**Shopify.** Connect the shop under **Settings → Payments**. To know the visit behind an order, put it into the cart, in `theme.liquid` below the script of FrondSight. The two underscores keep it out of what buyers see. A buy button that skips the cart, such as Shop Pay on the page of a product, loses it.

```html
<script>
  addEventListener("load", function () {
    var visit = window.frondsight && frondsight.visit;
    var attributes = { __frondsight_visit: visit };
    if (visit) fetch(Shopify.routes.root + "cart/update.js", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attributes: attributes }),
    });
  });
</script>
```

**WooCommerce.** Connect the shop under **Settings → Payments**. In a shop with the classic checkout, these lines in `functions.php` of your theme keep the visit with the order:

```php
add_action('woocommerce_after_order_notes', function () {
    echo '<input type="hidden" name="frondsight_visit">';
});
add_action('woocommerce_checkout_create_order', function ($order) {
    $given = wp_unslash($_POST['frondsight_visit'] ?? '');
    $visit = sanitize_text_field($given);
    if (!preg_match('/^fs_visit_[\w-]{8,40}$/', $visit)) return;
    $order->update_meta_data('_frondsight_visit', $visit);
});
```

The newer checkout, made of blocks, has no form that could carry it. Payments count there all the same, without their source.

## A site builder

**Webflow, Framer, Squarespace, Carrd and the like** sell through payment links, or through a button of Stripe. For both, `data-payments="true"` on the script tag [is enough](#a-payment-link).

**Lovable, Bolt, v0 and Replit** write code, and an assistant writes it for you. Paste [the text below](#let-an-assistant-do-it) into the chat. It finds out itself how your site sells.

## Another provider, or invoices of your own

PayPal, Lemon Squeezy, Gumroad, Mollie and the rest have no connection of their own here. They tell your server when somebody paid, mostly with a webhook. Send each payment on from there, and one for an invoice of your own when the money has come in:

```js
await fetch("https://analytics.example.com/api/v1/payments", {
  method: "POST",
  headers: { authorization: `Bearer ${process.env.FRONDSIGHT_WRITE_KEY}`, "content-type": "application/json" },
  body: JSON.stringify({ id: invoice.id, amount: 49, currency: "EUR", accountId: org.id, visit }),
});
```

[From your own server](payments.md#from-your-own-server) has refunds, subscriptions, and how to keep the visit until somebody pays. If payments stand in a table of your own, FrondSight can [read them from there](database.md). Do either only for payments that no connected provider tells of, or they count twice.

## See whether it works

Connect the key of your provider's sandbox under **Settings → Payments**. A site that has no real payments yet allows that. Then open your website with `?utm_source=test` at the end of its address, and buy something there with one of the provider's test cards.

Look under *Latest payments* on the page Revenue. The payment says which channel it came from, and with that address it is Other campaign. If it says "No known visit", the checkout did not carry the visit, and the row of your provider under **Settings → Payments** says [what to do about it](payments.md#purchases-without-a-visit). At Stripe you see what it carried on the page of the payment, at its checkout session.

A visit on localhost is only counted with `data-local="true"` on the script tag. A browser that [you left out](tracking.md#leave-your-own-visits-out) is never counted.

## Let an assistant do it

Copy this to the assistant that writes your code. It covers all of the ways above.

```text
FrondSight, our analytics, counts the visits of this project already. If this project sells something, find out how, tell me what you found, and tie each payment to the visit that led to it. The script keeps the name of the visit in window.frondsight?.visit. Do only what fits:
- Links to buy.stripe.com or buy.polar.sh and forms that lead there, Stripe's pricing table and buy button, and the buttons of Paddle and Polar that open a window over the page: add data-payments="true" to the script tag of FrondSight, and nothing else. A payment link on an address of our own also needs the attribute data-frondsight-pay, which is data-frondsight-pay="polar" at Polar.
- Code that opens a payment link: ask for the address first, with window.frondsight?.("pay", link) ?? link.
- Code that opens a window of Paddle: customData: { frondsight_visit: window.frondsight?.visit ?? null }.
- A checkout that the server makes: send the visit along when the checkout starts. A plain form takes it in <input type="hidden" name="frondsight_visit">, which the script fills. Put it into the metadata of the checkout as frondsight_visit. At Paddle that is custom_data. With Stripe Elements it goes into the metadata of the PaymentIntent or of the subscription.
- The page after paying: let its address end in ?session_id={CHECKOUT_SESSION_ID} at Stripe, or in ?checkout_id={CHECKOUT_ID} at Polar. The script on that page passes the number on.
- Whoever is signed in when they pay: put the id of their account into the same metadata as account_id.
Leave the field out when there is no visit, and pass on only what matches /^fs_visit_[\w-]{8,40}$/. A purchase must never fail or wait because of FrondSight. Never write over what a checkout carries already, such as an id of ours in client_reference_id, or datafast_visitor_id from another tool. Never print a key, and never put a name or an email address into the metadata. At the end make a purchase in the sandbox of the payment provider, and show me that the checkout carries the visit.
```
