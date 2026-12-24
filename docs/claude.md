# Ask from Claude

FrondSight is an MCP server. Claude can run the same reports as the dashboard, try out funnels that are not saved, and answer questions such as "why do trials from Google stop after the first project?"

It can only read. It cannot send, change or delete anything.

## claude.ai and the Claude apps

FrondSight has to be on a public https address on the usual port 443, because Claude connects from Anthropic's servers.

1. Open [Connectors](https://claude.ai/customize/connectors) in Claude, select **Add**, then **Add custom connector**.
2. Paste `https://analytics.example.com/api/mcp`, with your own address, and connect.
3. Sign in to FrondSight and choose which sites Claude may read.

On a Team or Enterprise plan, an owner first adds the connector in the organization's settings. After that everybody connects with their own account.

## Claude Code

```bash
claude mcp add --transport http frondsight https://analytics.example.com/api/mcp
```

Then type `/mcp` in Claude Code, pick frondsight and sign in. A FrondSight on your own computer works as well, at `http://localhost:3000/api/mcp`.

## Other programs

Anything that speaks MCP over HTTP and signs in with OAuth uses the same address. For a program without sign-in, create a read key under **Settings → Claude** and send it as a header:

```bash
claude mcp add --transport http frondsight https://analytics.example.com/api/mcp --header "Authorization: Bearer fs_read_..."
```

A read key opens one site. **Settings → Claude** lists every app and key that can read, and when it last did. Disconnect one there and it is out at once.

If signing in fails behind your own proxy, check that it lets paths under `/.well-known/` through.

## The same reports over HTTP

```bash
curl "https://analytics.example.com/api/v1/reports/get_sources?by=utm_campaign&range=90d&filter.country=SE" \
  -H "Authorization: Bearer fs_read_..."
```

| Report | |
| --- | --- |
| `get_overview`, `get_breakdown` | Visitors and what they brought: leads, signups, customers and revenue, over time and by page, country, region, city, device and so on. |
| `get_live`, `get_live_history` | [Who is there now](live.md), and how many were in the last eight hours. |
| `get_visits`, `get_visit` | Single visits under made-up names, also those of one account, user or browser, and one of them from its first page on. `text` gives it as Markdown. |
| `get_sources`, `get_revenue` | [Where customers come from](attribution.md), with any way to give credit. `known` says behind how many of the new accounts and customers there is a visit. |
| `get_leads` | [Who asked for something, and what became of them](attribution.md#leads): signed up, customers, revenue and what a lead costs, by source, kind, status or page. |
| `get_recurring` | [What subscriptions bring in a month](attribution.md#recurring-revenue): new, upgraded, downgraded and lost, by plan, source or anything you know about the account. |
| `get_bots`, `get_bot_pages` | [Which assistants and search engines read your pages](bots.md), what they looked for in vain, and which pages they have never seen. |
| `list_notes` | [What happened on which day](notes.md): what you wrote down, releases, commits, mentions and new sites, and what was unusual about a day. |
| `list_events`, `get_event` | Event names, and one event over time and by property. |
| `list_segments` | [Filters that somebody gave a name](filters.md#segments), which every report with filters takes. |
| `list_funnels`, `suggest_funnels`, `run_funnel`, `explain_funnel` | [Funnels](funnels.md), saved or not, and what goes together with finishing one. |
| `get_stuck_accounts` | Who stopped where. |
| `get_alerts`, `get_sent_messages` | [What each alert is about](alerts.md), how often it came, which accounts match right now, and every message that was sent. |
| `draft_alert` | [Writes an alert for you](alerts.md#from-a-program), with its message and how often it would have come in the last 30 days. You get an address where you look at it and save it, and nothing is saved before. |
| `list_accounts`, `get_account` | Accounts, and the timeline of one, with how likely each is to pay when that is switched on. `pays` asks for customers, subscribers, trials or those who cancelled, `new` for those who signed up or paid first in the period. For one account, `user_id` narrows it to one person and `text` gives it as Markdown. |
| `get_buyers` | What the people who pay have in common: where they come from, what they did before, when they pay, how long they take, and who may be next. |
| `get_retention`, `get_journeys` | Who comes back, and which paths people take. |
| `get_data_status` | Whether connected databases are up to date. |
| `get_domain` | [The names of your own](own-domain.md) that the script loads from: how each one stands, and the record it needs. |

`range` is `30m`, `24h`, `today`, `yesterday`, `7d`, `30d`, `90d`, `3m`, `6m`, `12m`, `week`, `month`, `year` or `all`. Or give `from` and `to`, as days such as `2026-12-01` or as moments with their time zone such as `2026-12-01T09:00:00Z`. A last day counts whole, and a last moment is the first that does not count. A report with figures from before compares with the period right before, and with `versus=year` with the same days a year earlier. `per=week` cuts a series into weeks, and `minute` (up to three hours), `hour` (up to two weeks), `day` and `month` work the same way. Ask for a report that does not exist, and the answer lists all of them with their settings.

`get_overview`, `get_breakdown` and `get_sources` also say what the visitors were worth. `conversionRate` is the share of them who became customers, `signupRate` of those who signed up, both from 0 to 1 and `null` where nobody can tell, and `revenuePerVisitor` is an amount. In `get_overview`, `visitorsBy` tells the new ones from the ones who had been here before. `unknown` are those who neither signed in nor agreed to be recognised, because without that nobody can say. With `by=whole_link` a row names its first page, source, medium, campaign, ad and term one by one. A list has up to 1,000 rows.

### Filters

`filter.<name>` narrows a report about visitors, accounts or money, for example `filter.channel=Email`. Several filters have to fit all at once. Written twice, one takes either value. [What each of them asks](filters.md#what-a-filter-asks) is the same as on the pages.

- The names are `channel`, `service`, `referrer`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `entry`, `exit`, `host`, `country`, `region`, `city`, `device`, `browser`, `os`, `page`, `event`, `reached` and `visits`. A property of your accounts is `account:` with its name, as in `filter.account:plan=Pro`.
- `filter.channel.not` leaves a value out, `filter.page.has` looks for a part of the text and `filter.page.hasnt` for none of it. `filter.visits.least=2` is everybody who came at least twice, and `filter.visits.most` is the other way round.
- Capital letters do not matter in the names of channels, countries, devices, browsers and systems. A country is written `SE` or `Sweden`, a page `/pricing` or as its whole address, a region `SE:Stockholm` and a city `US:Illinois:Springfield`. A region or a city by its name alone is every place that is called that. `(none)` is what has no value, and `/blog/*` every page below `/blog`.
- `reached` takes the name of an event, or `signed_up`, `lead`, `paid`, `renewed`, `refunded`, `trial_started`, `subscription_started`, `subscription_resumed`, `subscription_upgraded`, `subscription_downgraded`, `subscription_canceled` or `subscription_ended`.

`segment` takes the name or the id of a [segment](filters.md#segments), as in `segment=Nordics`. Filters beside it narrow further, and the answer says which segment it was.

A filter that is not there, that a report cannot follow, or that is written without `filter.` is refused with the reason. When nothing fits, `nothingFits` names the filter that is in the way, so that `Organic` in place of `Organic search` is not taken for a channel without visitors. `notKnown` says of how many accounts or events nobody knows what you asked, so that they are left out. With a filter for a region or a city, `filtersEstimated` says how sure that is. With a filter for a small place, single people are not listed, and `notListed` says so.

When something is wrong with the numbers for a while, the answer says so in a sentence. `gap` names the days from which [a service](server.md#on-a-service) turned something away, and `sorting` says that older visits are still being sorted by new channel rules. In `get_alerts`, an alert that cannot be trusted right now has `waits`. A report that had to wait for too long answers with 503. Ask again after the seconds in `retry-after`.
