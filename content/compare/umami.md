---
title: FrondSight or Umami
description: Prices, history, payments and what each shows after the signup, line by line with its source. And who should stay with Umami.
day: 2026-12-24
order: 4
tool: Umami
who: Stay with Umami if you have one website with up to 100,000 events a month, want recordings and heatmaps, or look after more than 50 websites.
---
We make FrondSight, so check what we say. Every line about Umami has its source and the day on which we looked. Up to 100,000 events a month for one website Umami costs nothing, and for a million it costs about what we do.

## Who should stay with Umami

Stay if you have one website with up to 100,000 events a month, because there it costs nothing. Stay if you want recordings and heatmaps, or if you look after more than 50 websites. And if visitors, pages and sources are all that you ask for, on a server of your own, there is nothing to gain by moving.

## Line by line

| What | FrondSight | Umami | Where | Looked up |
| --- | --- | --- | --- | --- |
| Price for 100,000 events a month | {price:starter} | $0 for one website | https://umami.is/pricing | 2026-12-24 |
| Price for 1 million | {price:scale} | $20 | https://umami.is/pricing | 2026-12-24 |
| Price for 10 million | {price:m10}, and [you write to us first](/pricing) | $200 | https://umami.is/pricing | 2026-12-24 |
| More than the plan has room for | The reports stay open and nothing is billed for it. Collecting goes on up to {ceiling} times the plan, and then stops until the next month. | Each further event is billed, up to a budget if you set one. The free plan pauses until the next month. | https://umami.is/pricing | 2026-12-24 |
| Websites and people | 50 and 50 in every plan | 1 website on the free plan. 20 and 10 with Pro, and more for a fee. No limit with Business | https://umami.is/pricing | 2026-12-24 |
| Cookies | None. Once a visitor has agreed, an id in their browser | None | https://docs.umami.is/docs/faq | 2026-12-24 |
| What is missing without them | Whoever comes back on another day counts as new, unless they sign in. | Whoever comes back in another month counts as new, unless you set it otherwise. | https://umami.is/privacy-faq | 2026-12-24 |
| Where payments come from | [Stripe](/docs/server#stripe), your own Postgres or your server. Polar, Paddle and [others](/docs/payments) as test versions | Stripe, Paddle, Polar, Dodo Payments, WooCommerce and Lemon Squeezy, from Pro on | https://umami.is/integrations | 2026-12-24 |
| After the signup | Funnels of accounts, [who comes back](/docs/retention), recurring revenue with what came and what went, and a message when an account goes quiet | Funnels, retention and a revenue report, in every plan. Of recurring revenue and alerts we found nothing on their pages. | https://umami.is/pricing | 2026-12-24 |
| When a browser blocks the script | {names} | A proxy that you set up yourself, or a copy of the script on your own site | https://docs.umami.is/docs/bypass-ad-blockers | 2026-12-24 |
| How long visits and events stay | {history}. Accounts and payments stay as long as you do. | 6 months on the free plan, 2 years with Pro, 5 years with Business | https://umami.is/pricing | 2026-12-24 |
| What you can take along | Every visit, event, payment and account, as files, on any day | "Export your analytics via the API or the dashboard" | https://umami.is/pricing | 2026-12-24 |
| API and assistants | [An API](/docs/api) for every report, and [Claude, ChatGPT or Cursor](/docs/claude), in every plan | Both from Pro on | https://umami.is/pricing | 2026-12-24 |
| Source code, and a server of your own | Open source. [On your own server](/docs/hosting) it is free and has every report. | Open source, and free on your own server | https://umami.is/pricing | 2026-12-24 |
| Where the data lies | {region} | The EU or the US, as you choose. Logs and routing can lie elsewhere. | https://umami.is/subprocessors | 2026-12-24 |

Prices are for one month, paid by the month, as each site states them: ours in euros and without VAT, theirs in dollars. We sell a size once we have tried it under full load, so for more than a million events write to us first.

## What Umami does better

- [A free plan](https://umami.is/pricing) for one website.
- [Error tracking, loading times and dashboards of your own](https://umami.is/pricing), in every plan. We have none of them.
- [Recordings and heatmaps](https://umami.is/pricing), with Business, and five years of history.
- Without cookies it recognises a visitor [for a month](https://umami.is/privacy-faq). We do so for one day, because we would rather know less than keep a fingerprint for weeks.
- Websites and people without a limit, with Business.

## What we do better

- Every signup and every payment leads back to [an account](app:/accounts), and from there to the visit that began it.
- [Recurring revenue](app:/revenue?view=recurring): what came, what grew and what left, by plan and by channel.
- [A message](app:/alerts) when an account gets stuck or goes quiet, while there is still time to help.
- [An event counts once](/pricing), whatever you send along with it. There ["Each event property you store also counts as one event"](https://umami.is/pricing).
- [The API](/docs/api) and [the assistants](/docs/claude) are in the plan for {price:starter}.

## Moving over

For Umami with Postgres on a server of your own there is [a ready-made command](/docs/history#umami). It reads the sums of each day and changes nothing. From Umami Cloud, bring [a table with a row for each day](/docs/history#any-other-tool).
