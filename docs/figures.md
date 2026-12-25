# What the figures mean

Every figure that FrondSight shows, and how it is counted. All days are days in the time zone of the site, which stands under **Settings → Site**.

## Visits

| Figure | How it is counted |
| --- | --- |
| Visitors | How many came, each counted once in the period. Without [consent](tracking.md#returning-visitors) somebody is recognised for one day, so a person who comes on three days is three visitors. Whoever [signed in](tracking.md#say-who-is-signed-in) is one, on however many days and devices. |
| Visits | One stay on the site. It ends after 30 minutes in which nothing happens. A click on another campaign link begins a new one, so that this click gets its credit. |
| Page views | How often a page was opened, also by an app that changes pages without a reload. |
| Pages per visitor | Page views, divided by visitors. |
| Bounce rate | The share of visits with one page and nothing else. Whoever clicked something that you [count as an event](tracking.md#events) has not bounced. |
| Visit time | From opening the first page to leaving the last one, on average over all visits. |
| New | Visitors who came for the first time. Only of people who signed in or [agreed to be recognised](tracking.md#returning-visitors) can that be told. |
| Returning | Visitors who had been here before the period. |
| Not known | All others. Without a sign-in or consent everybody looks new on the next day, so they are kept apart. |

Programs that say they are bots are left out. What they read has [a page of its own](bots.md).

## What came of visits

These stand in the second row of figures on the overview, and beside each channel, page, country and device. One that a site has never had is left out.

| Figure | How it is counted |
| --- | --- |
| Leads | People who asked for something: a form, a call, a booking. [How to count them](tracking.md#leads). |
| New accounts | Accounts that were created in the period. |
| New paying accounts | Accounts that paid for the first time in the period. One whose first payment your server sent as a renewal had paid before, so it is none. |
| New recurring | What those new customers pay a month. |
| Revenue | Everything that was paid in the period, less what was paid back in it. [New payments, renewals, upgrades and refunds](revenue.md#new-renewals-and-refunds) stand apart, and **Without renewals** counts only the new ones. |
| Payments | How many payments came in. A refund is none. |
| An event of yours | Everybody who did it, once each. Choose it with **Count an event**. |
| Conversion | How many of a hundred visitors became what the chosen figure counts. While an amount is chosen, it is about **New paying**, or the closest that your site has. |
| Per visitor | The chosen amount, divided by the visitors. While something else is chosen, it is about **Revenue**. |

Both rates count from the first visit of all. What was sold before the script was on the site has no visitors beside it, so it stays out of them on every page, in answers to programs and in the mails, and beside them stands since when they count. No rate is shown when more people did something than came, because then somebody from before has a part in it.

Two rows of the lists are no place. **Direct** are visits that came without a link: somebody typed the address, used a bookmark, or came from an app that does not say so. **No known visit** is what came from people without a recorded visit, such as customers from before the script was on the site.

An account is whatever pays you: a company, a team, a shop, a person. **Settings → Site** has the word that your reports use for it.

On the overview all of this stands with the first visit of whoever did it, also when that visit was before the period. [Other pages](attribution.md#which-visit-gets-the-credit) let you give the credit to the last visit, or share it out.

## Accounts and money

| Figure | How it is counted |
| --- | --- |
| Active accounts | Accounts that did something in the period. A renewal that Stripe collects by itself is not something they did. |
| Paying accounts | On the overview, how many have a subscription that costs something at the end of the period. On **Revenue**, how many paid in the period, for whatever it was. |
| Recurring revenue a month | What all subscriptions together are worth a month, at the end of the period. A yearly plan counts for a twelfth. [More about it](attribution.md#recurring-revenue). |
| New customers | On [Buyers](buyers.md), accounts that paid for the first time in the period. The same as **New paying accounts**. |
| Per paying account | Revenue of the period, divided by the accounts that paid. Under **Recurring revenue** it is what one of them pays a month. |
| Refunds | What you paid back in the period, also for older sales. A payment that a bank took back is one too. |
| Return on ad spend | What the channels that you paid for earned, divided by what the ads cost. At 1.42x, every 1.00 that you spent brought 1.42 back. It stands on the overview, on **Sources** and on **Revenue** once [costs are there](ads.md), and follows **Without renewals**. On the overview the first visit gets the credit, and on the others whichever you choose. Its line stops on days without costs, and there is none for hours, because costs are known by the day. What a channel earned before the first day with a cost of it is left out, and so are costs from before your first visit. The page says so. With a filter that costs know nothing about, such as a country, there is no return. |

## Subscriptions

These stand under **Revenue → Recurring revenue**, below what [came and went](attribution.md#recurring-revenue).

| Figure | How it is counted |
| --- | --- |
| Lost per month | Of a hundred accounts that pay, how many leave in a month, at the pace of this period. |
| Still there from the start | What those who paid at the start of the period pay at its end, out of what they paid then. Upgrades count, so it can be more than 100%. Below it stands the same without upgrades. |
| Value of an account | What one pays until it leaves: its amount a month, divided by the share that leaves in a month. Before five have left, nobody can say. For one source or plan it takes ten customers as well. |
| Trials that went on to pay | Of the trials that ended in the period, how many pay now. |
| In a year, as it is now | Recurring revenue of a month, times twelve. |
| Trials now | Trials that still run today, and what they bring in a month if all of them stay. |
| Subscriptions that will end | Cancelled already, and paid until a day that is still to come. |
| Late payments | Subscriptions whose last payment has not come in. They count until they end. One whose first payment after the trial is missing does not count yet, and is no part of the amount at risk. |

## Leads

**Leads** follows everybody who asked for something in the period, up to today. So a lead of last month that pays tomorrow changes the figures of last month.

| Figure | How it is counted |
| --- | --- |
| Signed up | Leads that have an account by now. |
| Leads that became customers | How many of a hundred leads have paid since. Whoever was a customer before they asked is not one of them. |
| From lead to customer | How many days that took. Half of them took less. |
| Revenue from them | Everything that they have paid by today. |
| Cost per lead from ads | What ads cost in the period, divided by the leads of the channels that the money went to. |

## One account, event or funnel

| Figure | How it is counted |
| --- | --- |
| Last seen | When the account, or somebody in it, last did something. |
| Created | The day of its [signup event](settings.md#site), or the one that your database has. |
| Active days, 30 days | On how many of the last 30 days it did something. Three people on one day are one active day. |
| Paid | Everything that the account has paid, less what was paid back. |
| Times | How often an event came in. |
| Started | How many did the first step of [a funnel](funnels.md) in the period. |
| Finished | How many of those did the last step, in the time that the funnel gives them. |
| Finished, share | The same, out of a hundred that started. |

## Visits of bots

| Figure | How it is counted |
| --- | --- |
| Pages fetched | Every page or file that [a bot](bots.md) asked for, once each time. A bot that is [hidden](bots.md#what-is-counted) is counted, but the page leaves it out of its sums until you ask for it. |
| Ended with an error | Of those, how many got an error instead of a page, for example because it is gone. "Unknown" when your setup does not tell how a page was answered. |

## The small figure beside each one

It compares with the period before, or with the same days a year ago, whichever you [choose](reports.md#periods). A share changes in points: from 40% to 42% is 2 points. Where there was almost nothing before, it says how many more there are, because "+600%" of two is no news.

Green is better and red is worse. A bounce rate that falls is green.

## When a number looks wrong

**Fewer or more visitors than in another tool, such as Google Analytics.** [Ad blockers](tracking.md#through-your-own-site) stop many scripts, and which ones differs from tool to tool. Tools also differ in when a visit ends, in whether they count bots and people who said no to cookies, and in the time zone of a day. Two tools never agree. What counts is whether both go up and down together.

**More visitors than people you know of.** Whoever [signed in](tracking.md#say-who-is-signed-in) is one visitor. Everybody else is two when they come on a phone and a computer. Without consent they are also two on two days. With it they are two when they go from one of your domains to another, until you [name both](tracking.md#one-visitor-on-several-domains).

**Revenue differs from Stripe.** Payments count with their tax and on the day they came in, and refunds are taken off on the day they were made. Stripe's own reports often take off fees as well. Accounts that you leave out of reports are not in the sum. Neither are payments in another currency that is not [converted](payments.md#several-currencies). The page says so below its sums.

**Revenue is too high.** The same payment may arrive in two ways, for example from Stripe and from an event that your server sends with an amount. **Settings → Payments** says how many there are and by how much, and [counts each of them once](attribution.md#counted-twice).

**A sale has no source.** Then nobody knows which visit it came from. The customer is from before the script was there, or [the visit does not get into the checkout](selling.md).

**Numbers of last month have changed.** They follow what is known today. A lead of March that pays in May counts in March. Costs of ads arrive later than the clicks, a channel rule sorts old visits again, and your database may bring rows with an older date.

**The last point of the line is dotted.** That day, week or month still goes on.

**Regions and cities look odd.** They are estimated from the network of a visitor. A phone can stand in the city of its provider.

When FrondSight itself knows that something is missing, for example because a workspace had no plan on some days, it says so above the numbers and names the days.
