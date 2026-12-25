---
title: FrondSight or DataFast
description: Prices, limits, cookies and what each shows after the signup, line by line with its source. And who should stay with DataFast.
day: 2026-12-24
order: 1
tool: DataFast
who: Stay with DataFast if you want to watch recordings of visits, hear of mentions on X and Reddit, or have your numbers in an app on your phone.
---
We make FrondSight, so check what we say. Every line about DataFast has its source and the day on which we looked.

## Who should stay with DataFast

Stay if you want to watch recordings of visits, see on the chart when somebody mentions you on X or Reddit, or open your numbers in an app on your phone. FrondSight has none of these. Stay, too, if you go back to single visits from three years ago.

## Line by line

| What | FrondSight | DataFast | Where | Looked up |
| --- | --- | --- | --- | --- |
| Price for 100,000 events a month | {price:starter} | $19 for one website, $39 for up to 30 | https://datafa.st/ | 2026-12-24 |
| Price for 1 million | {price:scale} | $69 for one website, $139 for up to 30 | https://datafa.st/ | 2026-12-24 |
| Price for 10 million | {price:m10}, and [you write to us first](/pricing) | $169 for one website, $339 for up to 30 | https://datafa.st/ | 2026-12-24 |
| More than the plan has room for | The reports stay open and nothing is billed for it. Collecting goes on up to {ceiling} times the plan, and then stops until the next month. | "Once you exceed your plan's event limit, your dashboard will be locked." It goes on recording "all events even if you exceed your plan limit". | https://datafa.st/tos | 2026-12-24 |
| Websites and people | 50 and 50 in every plan | 1 and 1 with Starter, 30 and 30 with Growth. Anybody else can look on by a link. | https://datafa.st/ | 2026-12-24 |
| Cookies | None. Once a visitor has agreed, an id in their browser | Yes, with the default script. A second script does without. | https://datafa.st/docs/gdpr-cookieless-tracking | 2026-12-24 |
| What is missing without them | Whoever comes back on another day counts as new, unless they sign in. | Whoever comes back on another day counts as new. What Identify knows is "not applied in the same way", and new against returning, User and Journey are "unavailable or less reliable". | https://datafa.st/docs/gdpr-cookieless-tracking | 2026-12-24 |
| Where payments come from | [Stripe](/docs/server#stripe), your own Postgres or your server. Polar, Paddle and [others](/docs/payments) as test versions | "Stripe, LemonSqueezy, Polar, Shopify, etc." | https://datafa.st/docs/connect-payment-provider | 2026-12-24 |
| After the signup | Funnels of accounts, [who comes back](/docs/retention), recurring revenue with what came and what went, and a message when an account goes quiet | Funnels of visitors, and goals that a payment provider sets off, such as a subscription that began, grew or ended | https://datafa.st/docs/custom-goals | 2026-12-24 |
| When a browser blocks the script | {names} | It can load from a name of your own, with one DNS record, and at times a second one that proves the domain is yours. | https://datafa.st/docs/managed-proxy | 2026-12-24 |
| How long visits and events stay | {history}. Totals by day, accounts and payments stay as long as you do. | "3 years of data retention" with Starter, "5+ years" with Growth | https://datafa.st/ | 2026-12-24 |
| What you can take along | Every visit, event, payment and account, as files, on any day | Its API gives "access to all personal data processed on behalf of customers". It "does not provide consolidated archive exports or raw event logs". | https://datafa.st/tos | 2026-12-24 |
| API and assistants | [An API](/docs/api) for every report, and [assistants over MCP](/docs/claude), in every plan | An API, a command line tool, and assistants over MCP | https://datafa.st/docs/mcp-introduction | 2026-12-24 |
| Source code, and a server of your own | Open source. [On your own server](/docs/hosting) it is free and has every report. | Not stated on the pages we read | https://datafa.st/ | 2026-12-24 |
| Where the data lies | {region} | "Most of our infrastructure is located outside the EU, including in the United States." | https://datafa.st/dpa | 2026-12-24 |

Prices are for one month, paid by the month, as each site states them: ours in euros and without VAT, theirs in dollars. We sell a size once we have tried it under full load, so for more than a million events write to us first.

## What DataFast does better

- Recordings of visits, [with Growth](https://datafa.st/docs/session-replay). They are kept for 7 days.
- [Mentions on X and Reddit](https://datafa.st/docs/twitter-mentions), of your domain and the words that you name, with Growth. We look on [Hacker News and Bluesky](/docs/notes#let-it-write-notes-by-itself), and posts on X have to be sent to us by another service.
- An app [for iPhone and Android](https://datafa.st/docs/mobile-app). Ours is a web page that you put on the home screen.
- Visits stay longer, and above the plan it goes on counting without a limit.
- [Ready-made installs](https://datafa.st/docs) that are out and in use: a plugin for WordPress, an app for Shopify, a package for React Native. With us you paste one line.
- [A command line tool](https://datafa.st/docs/cli-alerts).

## What we do better

- A good month does not lock you out. The reports stay open, and [once a year](/pricing) a launch may bring ten times the plan.
- The second website and the second colleague [cost nothing](/pricing).
- It goes on after the signup: [which accounts stop](app:/funnels), [who comes back](app:/retention), and [what recurring revenue came and went](app:/revenue?view=recurring).
- [Everything can leave with you](/docs/settings#your-data), down to the single event.
- The script works without cookies from the start, and the whole product runs [on a server of your own](/docs/hosting) if you like.

One thing is the same for both. Without cookies nobody can recognise a visitor on another day, and neither can we. What stays here is everything after the sign-in: the account, its way through your product, its payments, and the visit of the day on which it signed up.

## Moving over

[Bring your history](/docs/history#datafast) before you cancel. It comes over as sums for each day, and DataFast deletes its copy 30 days after you cancel, or 7 days after a trial that ran out. We built this from their documentation and have not tried it with a real account yet.

If your pages call `window.datafast(...)`, [those calls can stay](/docs/tracking#pages-that-were-written-for-datafast) as they are.
