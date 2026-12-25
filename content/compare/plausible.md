---
title: FrondSight or Plausible
description: Prices, cookies, funnels and what each shows after the signup, line by line with its source. And who should stay with Plausible.
day: 2026-12-24
order: 2
tool: Plausible
who: Stay with Plausible if you want one page with visitors, sources and pages, nothing kept on the visitor's device, and figures that stay for as long as you pay.
---
We make FrondSight, so check what we say. Every line about Plausible has its source and the day on which we looked.

## Who should stay with Plausible

Stay if one page with visitors, sources and pages is what you open in the morning, and you need nobody's account behind it. Plausible does that well, it keeps your figures for as long as you pay, and it can compare two versions of a page. FrondSight can do neither of the last two.

## Line by line

| What | FrondSight | Plausible | Where | Looked up |
| --- | --- | --- | --- | --- |
| Price for 100,000 events a month | {price:starter} | $19 for one website, $39 with funnels, revenue and the API | https://plausible.io/ | 2026-12-24 |
| Price for 1 million | {price:scale} | $69 for one website, $139 with funnels, revenue and the API | https://plausible.io/ | 2026-12-24 |
| Price for 10 million | {price:m10}, and [you write to us first](/pricing) | $169 for one website, $339 with funnels, revenue and the API | https://plausible.io/ | 2026-12-24 |
| More than the plan has room for | The reports stay open and nothing is billed for it. Collecting goes on up to {ceiling} times the plan, and then stops until the next month. | After two months in a row they ask you to take a larger plan. A week later the dashboards are locked until your traffic fits the plan again, and collecting goes on. | https://plausible.io/docs/subscription-plans | 2026-12-24 |
| Websites and people | 50 and 50 in every plan | 1 website with Starter, 3 and 3 with Growth, 10 and 10 with Business | https://plausible.io/docs/subscription-plans | 2026-12-24 |
| Cookies | None. Once a visitor has agreed, an id in their browser | None. "Our script stores nothing on the visitor's device." | https://plausible.io/data-policy | 2026-12-24 |
| What is missing without them | Whoever comes back on another day counts as new, unless they sign in. | Whoever comes back on another day counts as new. | https://plausible.io/data-policy | 2026-12-24 |
| Where payments come from | [Stripe](/docs/server#stripe), your own Postgres or your server. Polar, Paddle and [others](/docs/payments) as test versions | An amount that your page or your server sends along, with Business. "You don't need a payment integration" | https://plausible.io/docs/ecommerce-revenue-tracking | 2026-12-24 |
| After the signup | Funnels of accounts, [who comes back](/docs/retention), recurring revenue with what came and what went, and a message when an account goes quiet | Funnels of visitors, with Business. "Use your billing tool for MRR, churn and refunds." | https://plausible.io/docs/ecommerce-revenue-tracking | 2026-12-24 |
| When a browser blocks the script | {names} | A switch in their plugin for WordPress, a proxy that you set up yourself, or one that they run with Enterprise | https://plausible.io/docs/proxy/introduction | 2026-12-24 |
| How long visits and events stay | {history}. Totals by day, accounts and payments stay as long as you do. | For as long as you are a customer | https://plausible.io/data-policy | 2026-12-24 |
| What you can take along | Every visit, event, payment and account, as files, on any day | All figures as CSV files. Single events come with Enterprise. | https://plausible.io/docs/export-stats | 2026-12-24 |
| API and assistants | [An API](/docs/api) for every report, [commands for the terminal](/docs/terminal), and [assistants over MCP](/docs/claude), in every plan | An API for the reports with Business, and assistants over MCP in every plan | https://plausible.io/docs/stats-api | 2026-12-24 |
| Source code, and a server of your own | Open source. [On your own server](/docs/hosting) it is free and has every report. | Open source. On your own server it lacks funnels, user journeys and revenue. | https://plausible.io/self-hosted-web-analytics | 2026-12-24 |
| Where the data lies | {region} | The EU, "on infrastructure owned by European companies" | https://plausible.io/data-policy | 2026-12-24 |

Prices are for one month, paid by the month, as each site states them: ours in euros and without VAT, theirs in dollars. We sell a size once we have tried it under full load, so for more than a million events write to us first.

## What Plausible does better

- [A/B tests](https://plausible.io/docs): two versions of a page, and which of them more people act on.
- [Your history stays](https://plausible.io/data-policy) for as long as you are a customer. Our single visits go after {history}.
- [How far people scroll](https://plausible.io/docs/scroll-depth), on every page. We count the parts of a page that you name, and nothing in between.
- [A connector for Data Studio](https://plausible.io/docs/subscription-plans), with Business, for reports that put the numbers beside those of other tools.
- [Single sign-on](https://plausible.io/docs/subscription-plans) for a whole company, with Enterprise.

## What we do better

- [Every plan has everything](/pricing). Funnels, revenue and the API are in ours for {price:starter}. There they need Business, for $39 with the same 100,000 events.
- A payment finds its visit. Plausible says of itself that it ["doesn't connect the trial visit to the later payment, because that would need an identifier for each person."](https://plausible.io/docs/ecommerce-revenue-tracking) Here the account ties the two together, once your site says [who is signed in](/docs/tracking#say-who-is-signed-in).
- A funnel may take longer than a day. There every step has to happen [on the same day](https://plausible.io/docs/funnel-analysis), here you give people [up to a year](/docs/funnels#make-one). A trial of two weeks fits into it.
- [Recurring revenue](app:/revenue?view=recurring), with who upgraded, who left, and which channel they came from.
- [On a server of your own](/docs/hosting) nothing is missing.

## Moving over

[Your history comes along](/docs/history#plausible), from the zip file that Plausible makes under "Imports & exports". It holds sums for each day, so visits from before cannot be tied to an account.
