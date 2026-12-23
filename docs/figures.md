# What the figures mean

Every figure that FrondSight shows, and how it is counted. All days are days in the time zone of the site, which stands under **Settings → Site**.

## Visits

| Figure | How it is counted |
| --- | --- |
| Visitors | How many came, each counted once in the period. Without [consent](tracking.md#returning-visitors) somebody is recognised for one day, so a person who comes on three days is three visitors. |
| Visits | One stay on the site. It ends after 30 minutes in which nothing happens. A click on another campaign link begins a new one, so that this click gets its credit. |
| Page views | How often a page was opened, also by an app that changes pages without a reload. |
| Bounce rate | The share of visits with one page and nothing else. Whoever clicked something that you [count as an event](tracking.md#events) has not bounced. |
| Visit time | From opening the first page to leaving the last one, on average over all visits. |

Programs that say they are bots are left out. What they read has [a page of its own](bots.md).

## What came of visits

These stand in the second row of figures on the overview, and beside each channel, page, country and device. One that a site has never had is left out.

| Figure | How it is counted |
| --- | --- |
| Leads | People who asked for something: a form, a call, a booking. [How to count them](tracking.md#leads). |
| New accounts | Accounts that were created in the period. |
| New paying | Accounts that paid for the first time in the period. |
| New recurring | What those new customers pay a month. |
| Revenue | Everything that was paid in the period, less what was paid back in it. **First payments** come from new customers, **Later payments** from those you had. |
| An event of yours | Everybody who did it, once each. Choose it with **Count an event**. |
| Conversion | How many of a hundred visitors became what the chosen figure counts. |
| Per visitor | The chosen amount, divided by the visitors. |

An account is whatever pays you: a company, a team, a shop, a person. **Settings → Site** has the word that your reports use for it.

On the overview all of this stands with the first visit of whoever did it, also when that visit was before the period. [Other pages](attribution.md#which-visit-gets-the-credit) let you give the credit to the last visit, or share it out.

## Accounts and money

| Figure | How it is counted |
| --- | --- |
| Active accounts | Accounts that did something in the period. A renewal that Stripe collects by itself is not something they did. |
| Paying accounts | On the overview, how many have a subscription that costs something at the end of the period. On **Revenue**, how many paid in the period, for whatever it was. |
| Recurring revenue a month | What all subscriptions together are worth a month, at the end of the period. A yearly plan counts for a twelfth. [More about it](attribution.md#recurring-revenue). |
| Per paying account | Revenue of the period, divided by the accounts that paid. |
| Return on ad spend | What the channels that you paid for earned, out of what they cost. At 121% every euro brought back 1.21. |

## The small figure beside each one

It compares with the period before, or with the same days a year ago, whichever you [choose](reports.md#periods). A share changes in points: from 40% to 42% is 2 points. Where there was almost nothing before, it says how many more there are, because "+600%" of two is no news.

Green is better and red is worse. A bounce rate that falls is green.

## When a number looks wrong

**Fewer visitors than another tool shows.** [Ad blockers](tracking.md#through-your-own-site) stop many scripts, and which ones differs from tool to tool. Tools also differ in when a visit ends, whether they count bots, and in which time zone a day begins. Two tools never agree. What counts is whether both go up and down together.

**More visitors than people you know of.** The same person on a phone and a computer is two visitors. Without consent, so is the same person on two days.

**Revenue differs from Stripe.** Payments count with their tax and on the day they came in, and refunds are taken off on the day they were made. Stripe's own reports often take off fees as well. Accounts that you leave out of reports are not in the sum. Neither are payments in another currency, unless you [have them converted](payments.md#several-currencies). **Revenue** lists those below its table.

**Revenue is too high.** The same payment may arrive in two ways, for example from Stripe and from an event that your server sends with an amount. Leave the amount out of the event.

**A sale has no source.** Then nobody knows which visit it came from. The customer is from before the script was there, or [the visit does not get into the checkout](selling.md).

**Numbers of last month have changed.** They follow what is known today. A lead of March that pays in May counts in March. Costs of ads arrive later than the clicks, a channel rule sorts old visits again, and your database may bring rows with an older date.

**The last point of the line is dotted.** That day, week or month still goes on.

**Regions and cities look odd.** They are estimated from the network of a visitor. A phone can stand in the city of its provider.

When FrondSight itself knows that something is missing, for example because a workspace had no plan on some days, it says so above the numbers and names the days.
