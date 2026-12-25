---
title: FrondSight or PostHog
description: Prices, cookies, companies and what each shows about money, line by line with its source. And who should stay with PostHog.
day: 2026-12-24
order: 3
tool: PostHog
who: Stay with PostHog if you have engineers who want analytics, feature flags, experiments, recordings and errors in one tool, or SQL over their own events.
---
We make FrondSight, so check what we say. Every line about PostHog has its source and the day on which we looked. Up to a million events a month PostHog costs nothing, so there the price speaks for PostHog.

## Who should stay with PostHog

Stay if you have engineers and want one tool for analytics, feature flags, experiments, surveys, recordings and errors, or if you like to ask your events in SQL. FrondSight has none of the last five and no SQL. Stay as well if you send up to a million events a month and are content, because then you pay nothing.

## Line by line

| What | FrondSight | PostHog | Where | Looked up |
| --- | --- | --- | --- | --- |
| Price for 100,000 events a month | {price:starter} | $0 | https://posthog.com/pricing | 2026-12-24 |
| Price for 1 million | {price:scale} | $0 | https://posthog.com/pricing | 2026-12-24 |
| Price for 10 million | {price:m10}, and [you write to us first](/pricing) | $324 by their list of prices, and about $1,080 when people are identified | https://posthog.com/pricing | 2026-12-24 |
| More than the plan has room for | The reports stay open and nothing is billed for it. Collecting goes on up to {ceiling} times the plan, and then stops until the next month. | The free plan stops at its limit. With a card on file each further event is billed, up to a limit that you can set, where collecting stops. | https://posthog.com/pricing | 2026-12-24 |
| Websites and people | 50 and 50 in every plan | 1 project on the free plan, 6 on the paid one. People without a limit | https://posthog.com/pricing | 2026-12-24 |
| Cookies | None. Once a visitor has agreed, an id in their browser | Yes, and localStorage, unless you set it otherwise | https://posthog.com/docs/libraries/js/persistence | 2026-12-24 |
| What is missing without them | Whoever comes back on another day counts as new, unless they sign in. | With `persistence: 'memory'`, what it knows of a visitor ends with the page. | https://posthog.com/docs/libraries/js/persistence | 2026-12-24 |
| Where payments come from | [Stripe](/docs/server#stripe), your own Postgres or your server. Polar, Paddle and [others](/docs/payments) as test versions | Stripe, or events with an amount that you send. In beta | https://posthog.com/docs/revenue-analytics/start-here | 2026-12-24 |
| After the signup | Funnels of accounts, [who comes back](/docs/retention), recurring revenue with what came and what went, and a message when an account goes quiet | Funnels, retention and alerts. Recurring revenue is in beta, and to count companies in place of people is a paid add-on. | https://posthog.com/docs/product-analytics/group-analytics | 2026-12-24 |
| When a browser blocks the script | {names} | A proxy on a name of your own, which they run for you | https://posthog.com/docs/advanced/proxy | 2026-12-24 |
| How long visits and events stay | {history}. Totals by day, accounts and payments stay as long as you do. | 1 year on the free plan, 2 years on the paid one, up to 7 with a larger package | https://posthog.com/pricing | 2026-12-24 |
| What you can take along | Every visit, event, payment and account, as files, on any day | Every event, sent in batches to storage or a database of yours | https://posthog.com/docs/cdp/batch-exports | 2026-12-24 |
| API and assistants | [An API](/docs/api) for every report, [commands for the terminal](/docs/terminal), and [assistants over MCP](/docs/claude), in every plan | An API, and assistants over MCP | https://posthog.com/docs/model-context-protocol | 2026-12-24 |
| Source code, and a server of your own | Open source. [On your own server](/docs/hosting) it is free and has every report. | Open source. On your own server without support, and "we don't offer any sort of guarantees" | https://posthog.com/docs/self-host | 2026-12-24 |
| Where the data lies | {region} | Frankfurt or Virginia, as you choose | https://posthog.com/pricing | 2026-12-24 |

Prices are for one month, paid by the month, as each site states them: ours in euros and without VAT, theirs in dollars. We sell a size once we have tried it under full load, so for more than a million events write to us first.

## What PostHog does better

- [Feature flags, experiments, surveys, recordings and error tracking](https://posthog.com/pricing) in the same place, each with an amount that is free every month.
- [SQL over your events](https://posthog.com/docs/data-warehouse), and over tables from Stripe, HubSpot or your own database.
- The first million events of each month cost nothing.
- [Alerts](https://posthog.com/docs/alerts) on any trend, on funnels, and on what you ask in SQL.
- An [audit after SOC 2](https://posthog.com/pricing), and a contract for health data with its larger packages. We have neither.
- Up to seven years of history, with its largest package.

## What we do better

- The question "which channel brings customers who pay" has [a page of its own](app:/sources?by=channel), filled by one script tag, one line after the sign-in and a key from Stripe. Nobody has to build it.
- The price stands still. There is [never a bill for extra use](/pricing).
- [Accounts](app:/accounts) are what everything is counted by, in every plan. There ["Group analytics is a paid add-on."](https://posthog.com/docs/product-analytics/group-analytics)
- [No cookies](/docs/tracking#returning-visitors) to begin with.

## Moving over

There is no ready-made way for PostHog yet. [A table with a row for each day](/docs/history#any-other-tool) brings your history. Your calls of `identify` and `capture` become [`identify`](/docs/tracking#say-who-is-signed-in) and [`track`](/docs/tracking#events) here.
