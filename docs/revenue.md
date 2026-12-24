# Payments and what led to them

**Revenue** begins with what was paid and looks back at the visits before it. It needs your payments, from [your payment provider](payments.md), [your database](database.md) or an [event with an amount](server.md), and it needs to know [which visit a sale belongs to](selling.md).

## What stands at the top

Revenue is everything that was paid in the period, less what was paid back. Beside it stand how many payments there were, how many visitors came, how many of a hundred became customers, and what one visitor was worth. Choose a figure to draw it, and turn on **Compare** to see the period before.

## New, renewals and refunds

Growth that comes from new customers and growth that comes from old ones look the same in the sum. So the bars and the boxes below them keep them apart:

- **New** is the first payment of a customer. The first one of another subscription is new too, also when that customer already pays for one.
- **Renewals** are the later payments of a subscription, month after month or year after year.
- **Upgrades** are what somebody paid for a larger plan, or for more seats.
- **Other payments** came after the first one, and nobody said what for. A second purchase in a shop is one, and so is a payment that does not say who paid.
- **Refunds** went back.

A payment provider says what most payments were for. Payments from your own server or database can say it too, with the property `reason`: `new`, `renewal` or `change`. Without it the first payment of an account counts as new, and every later one as another payment. A refund belongs to the payment that has the same value in the property `payment`, and without one to the last payment before it. A part that there is nothing of is not shown. **Download as CSV** has them for each source.

**Without renewals** leaves out everything but new payments, less what went back of them. Turn it on to judge a campaign by the customers it won, and not by how long the ones from last year stay. It counts on the overview, Sources, Revenue and funnels: in revenue, in what a visitor is worth, and in the return on ads. The pages say so while it is on, and it stays on until you turn it off. Who paid and who became a customer is the same with and without.

**Refunds** are taken off on the day you made them. When you pay back a sale of April in May, May gets smaller and April stays as it was.

**Return on ad spend** appears once you [bring in what ads cost](ads.md). It sets what the paid channels earned against what they cost.

## Where the money comes from

**Split by** takes the channel, the referring site, a campaign, the first page, the country, or anything you know about an account, such as its plan. **Give the credit to** decides [which visit](attribution.md#which-visit-gets-the-credit) a payment belongs to when there were several.

Two lines below the table are easy to miss:

- What came **without a recorded visit**. That is normal for customers from before the script was there. When new customers are among them, the page does not [say who is signed in](tracking.md#say-who-is-signed-in), or the [checkout](selling.md) does not take the visit along.
- What came in payments **that do not say which account paid**. Unless the provider says what they were for, they count as other payments. [How to tie them](payments.md).

## The way to a first payment

Every visit of the accounts that paid for the first time in this period, up to that payment. It shows the paths that most of them took, how many days lay between the first visit and the first payment, and how many visits it took.

If most pay on the first day, an ad has to lead straight to your prices. If it takes three weeks, judge a campaign only after that, and [ask for consent](tracking.md#returning-visitors): without it a visitor is recognised for one day, and the first visits of a long way are missing.

## Latest payments

The newest payments, each with its account, what it was for, and the channel that won it. **Show** lists only the new ones, the renewals or the refunds. "Not linked" means that the payment does not say who paid, and "No known visit" that no visit of theirs was ever seen. Look here after your first test purchase.

## What comes in every month

The tab **Recurring revenue** is about subscriptions: what they are worth a month, who is new, who upgraded, who left, and where those who stay came from. [How it is counted](attribution.md#recurring-revenue).
