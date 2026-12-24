---
title: Did the launch bring customers, or only visitors?
description: You know four weeks later. Give each place its own link, write down the day, and compare once the first trials are over.
day: 2026-12-24
order: 4
---
You know it four weeks later, and not on the evening. Give each place its own link before you post, write down the day, and look at the payments once the first trials are over.

## What you need

- [A link with tags](/docs/tracking#campaign-tags) for each place. Make them before you post, because afterwards the old link is out there.
- Your payments, from [Stripe](/docs/server#stripe) or [another provider](/docs/payments).
- Room for the rush. Two good days can bring more visitors than the month before them. What our plans do then stands under [Pricing](/pricing).

## Step by step

1. Make the links under [Campaign links](app:/sources?view=links). Give all of them the same campaign, and each place a source of its own, such as `producthunt` and `newsletter`.
2. Open every link once yourself and find your visit on [Live](app:/live). A typing error in a tag costs a minute now and four weeks of guessing later.
3. When you have posted, write a [note](app:/notes) with the day and the hour. It stands on every chart from then on. **What it brought** sets the 48 hours after it beside the 48 hours before.
4. Leave it alone for four weeks. That is enough for a trial of 14 days. With one of 30 days, wait seven.
5. Open [Sources by campaign](app:/sources?by=utm_campaign&range=90d) and compare the launch with your other rows: who signed up, who paid, and how much.

## How to read it

Our demo company paid EUR 900 for a place in a podcast about ten weeks ago. Its note says that the two days after the episode looked much like the two days before. If somebody had judged it on that evening, they would have called it a waste.

The campaign tells more. The link brought some 200 visitors and a few new customers, whose payments have not covered the EUR 900 yet. But they pay every month. If they stay, the episode earns back its price. If they leave after two months, it never does. That is the question to ask of a launch: whether the people it brought are still there, and the column **New recurring** is the one to watch.

## What it cannot tell you

Somebody who hears about you in the car does not click on a link. In the evening they search for your name. So look at [direct visits and searches](app:/sources?by=channel&range=90d) in the same days too, and count them as a hint and not as a result.
