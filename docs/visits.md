# Single visits

**Visits** lists who came, the latest first: where from, the first and the last page, what they did, how long they stayed, and what their account has paid. Click one to see it from its first page on.

## Who is who

FrondSight does not know who your visitors are, so each one gets a made-up name and a face. Both change every day, because without cookies nobody can be recognised for longer. They stay the same

- for visitors who agreed to be recognised ([how](tracking.md)), and
- for people who are signed in to your product, who go by the name of their account.

An account links to its visits, and the live page links to the visit that somebody is in.

## Finding visits

[Filters](filters.md) and the period work as on the overview. With "Page seen is /pricing" the list holds the visits that saw your prices, and with "Event in the visit is Signup clicked" those in which somebody clicked that button. It also finds what your server, your database or a payment company reported of somebody while they were there. "Reached on any day is Paid" finds every visit of people who ever paid, also those from long before.

With one event in the filter, two more columns say how long after the start of the visit it happened, and when.

**Find by id** opens a visit, or lists the visits of an account, a user or a browser, by an id that you have from elsewhere, such as your own database or a support request. Give the whole id. A made-up name cannot be found, because it is stored nowhere.

One look goes through 50,000 visits at most. When none of them fits, the page says how far back it looked, and you can go on from there.

## One visit

Everything about one stay on your site, on a page of its own:

- What happened, in a few sentences that you can copy.
- Every page with how long it was open, every event with its properties, and payments.
- Beside each page and event, a menu that leads on: everybody who did the same, what came before and after, or a funnel that begins there.
- The facts: channel, campaign tags, place, device, and the click ids of ad platforms where your site keeps them.
- **Copy as text** gives the whole visit as Markdown, for a note or for an assistant.
- Other visits of the same account or visitor. Without consent these are only visits of the same day from the same browser and network, which can be of several people. The page says so.

## One account

**Accounts** lists everybody who signed up. **Who pays** narrows it to customers, to those with a subscription now, to trials or to those who cancelled, and shows the dates that matter for each. **New in a period** lists who signed up or paid first in it. The search also finds an account by the id or a property of one of its users.

The page of an account shows its way from the first visit to today:

- The last 26 weeks as a grid, darker on days with more use, with the signup and the payments marked. Click a day to see only that one. With the keyboard, the arrow keys move from day to day.
- How many visits and days it took from the first visit to the signup and to the first payment. Without consent the first visit that is known is the one on the day of the signup, so the real time is longer rather than shorter.
- The timeline, visit by visit, from the latest or from the first on, with or without page views. What your server, a database or a payment provider reported while somebody was there stands in that visit. **Copy as text** gives the latest 2,000 steps as Markdown.
- Its users, with the properties you send as `userProps` to [`identify`](server.md) or from the browser. Click one to see only what that person did.

## What it never shows

- Names, email addresses, IP addresses or recordings. None of them is stored.
- Single visits from places where few people live. A filter that leads to such a place shows sums only.
- Visits of accounts that you leave out of reports.

Shared links never show single visits. To show nobody any, switch it off in **Settings, "Single visits"**. Then the live page and your assistant show sums only as well.
