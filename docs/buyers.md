# What makes people pay

The page **Buyers** puts everything that is known about paying in one place: who pays, what they did before, when, and how long it took. All of it follows the period and the [filters](filters.md) of the page.

It shows what goes together with paying, never why. An event that all buyers have in common can still be one that everybody has in common, so each is held against accounts that did not pay.

## What it needs

From 200 visitors and 5 payments on, the page says something to go by. Below that it shows what is there and says what is missing. Payments come from a [payment provider](payments.md), your [server](server.md) or your [database](database.md).

## What it shows

**Where they come from.** Channels, services, campaigns, countries, devices, browsers, systems and first pages, by revenue or by the share of visitors who paid. The credit goes to the first visit, and the numbers are those of Sources. A row with fewer than 30 visitors or 3 customers stands apart under "Too few to tell", so that one lucky buyer never leads the list. "The largest share paid" is only said when the difference is too large for chance.

**What they did before.** Up to seven events and pages that customers had in the 90 days before their first payment, how often, and what those customers paid in the period. Beside it stands how many accounts that did not pay did the same. For that, both are watched for the same time, from the visit on in which they signed up, and it takes ten of each.

**When they pay.** Weekdays and blocks of four hours, by the clock of the site. From 20 payments on, the page names the time that stands out, if there is one. Payments that come with a date only are shown by weekday.

**How long they take.** Days and visits from the first visit to the first payment, and how many paid on their first visit. Every visit counts here, also those to use the product. Revenue counts only the visits that can have brought somebody, so its number is lower. Without consent the first visit that is known is the one on the day of the signup, so the real time is longer rather than shorter. The page says for how many customers the first visit is known.

**Who comes back.** New and returning visitors over time, and how many pages each opened. That is known for people who signed in or [agreed to be recognised](tracking.md#returning-visitors). Without either, everybody is new on the next day, and they stand under "Not known". To see only one kind on another page, use the filter "Number of visits".

**Who is likely to pay next.** The ten accounts that look most like those that paid, with the reasons. See [Who is likely to pay](score.md).

## The way to a payment

On [Journeys](retention.md#journeys), choose something under "Ending at" and read backwards: the last steps before it, for each visit or each account. It stops at the first time it happened. A payment that your provider reports belongs to no visit, so follow accounts there.

## Over the API

`get_buyers` gives the same in parts: `where`, `before`, `when`, `time`, `back` and `likely`. Ask for the ones you need with `parts`. `enough` says whether there are enough visitors and payments. `get_journeys` takes `end`.
