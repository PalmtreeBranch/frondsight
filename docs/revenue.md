# Payments and what led to them

**Revenue** begins with what was paid and looks back at the visits before it. It needs your payments, from [Stripe](server.md#stripe), [another provider](payments.md), [your database](database.md) or an [event with an amount](server.md), and it needs to know [which visit a sale belongs to](selling.md).

## What stands at the top

Revenue is everything that was paid in the period, less what was paid back. **First payments** are those of accounts that had never paid before, **Later payments** all others: renewals, upgrades, a second purchase. Growth that comes from new customers and growth that comes from old ones look the same in the sum, and quite different here.

**Refunds** are taken off on the day you made them. When you pay back a sale of April in May, May gets smaller and April stays as it was.

**Return on ad spend** appears once you [bring in what ads cost](ads.md). It sets what the paid channels earned against what they cost.

## Where the money comes from

**Split by** takes the channel, the referring site, a campaign, the first page, the country, or anything you know about an account, such as its plan. **Give the credit to** decides [which visit](attribution.md#which-visit-gets-the-credit) a payment belongs to when there were several.

Two lines below the table are easy to miss:

- What came **without a recorded visit**. That is normal for customers from before the script was there. When new customers are among them, the page does not [say who is signed in](tracking.md#say-who-is-signed-in), or the [checkout](selling.md) does not take the visit along.
- What came in payments **that do not say which account paid**. They count as later payments. [How to tie them](payments.md).

## The way to a first payment

Every visit of the accounts that paid for the first time in this period, up to that payment. It shows the paths that most of them took, how many days lay between the first visit and the first payment, and how many visits it took.

If most pay on the first day, an ad has to lead straight to your prices. If it takes three weeks, judge a campaign only after that, and [ask for consent](tracking.md#returning-visitors): without it a visitor is recognised for one day, and the first visits of a long way are missing.

## Latest payments

The newest payments, each with its account and the channel that won it. "Not linked" means that the payment names no account, and "Unknown" that no visit of this account was ever seen. Look here after your first test purchase.

## What comes in every month

The tab **Recurring revenue** is about subscriptions: what they are worth a month, who is new, who upgraded, who left, and where those who stay came from. [How it is counted](attribution.md#recurring-revenue).
