---
title: Why do customers leave, and who is next?
description: No report knows the reason. It can show what those who left had in common, and which of today's customers look the same.
day: 2026-12-24
order: 3
---
No report knows why somebody left. It can show what those who left had in common, such as their plan, the place they came from or something they never did, and which of today's customers look the same.

## What you need

- Your subscriptions, from [Stripe](/docs/server#stripe), from [another provider](/docs/payments) or from [your own database](/docs/database).
- An event that only happens when somebody really uses your product. "Opened the app" is not one. "Sent an invoice" is.

## Step by step

1. Open [Recurring revenue](app:/revenue?view=recurring&range=90d). Under "What came and what went" stands how many left and what they had paid a month.
2. Split it by plan, and then by [channel](app:/revenue?view=recurring&range=90d&split=channel). "Lost per month" says how fast each group shrinks.
3. Go through the latest changes on that page and open the accounts that were lost. Read their last three weeks. Some stopped from one day to the next, others came a little less every week, and those two need different answers.
4. Open [Retention](app:/retention) and choose your event as what counts as coming back. Where a row stops falling, the people who are left have found a use for the product.
5. Switch on an [alert](app:/alerts) for accounts that have gone quiet, for example seven days without that event.
6. Go back to [Recurring revenue](app:/revenue?view=recurring&range=90d), to "What comes next". It lists the subscriptions that already have an end and the payments that are late. Begin with those, because they have a date.

## How to read it

In our demo about half of the new accounts do not come back in the week after they signed up. No later week loses nearly as many. This company loses its customers in the first week, whatever date stands on the cancellation, and a discount in the sixth month would come far too late.

Look at the number of accounts before you look at a percentage. A plan with five customers loses a fifth of them when one goes, and that says nothing about the plan.

## What it cannot tell you

The reason. You hear it when you ask, best with a single question and an empty field on the page where people cancel.

Somebody who paid for a year and stopped using your product in March still counts as a customer until next winter. Revenue does not show them. The alert for quiet accounts does, so for yearly plans it matters more than any chart.
