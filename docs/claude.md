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

## What it can read

| Report | |
| --- | --- |
| `get_overview`, `get_breakdown` | Visitors and what they brought: leads, signups, customers and revenue, over time and by page, country, region, city, device and so on. |
| `get_live`, `get_live_history` | [Who is there now](live.md), and how many were in the last eight hours. |
| `get_visits`, `get_visit` | Single visits under made-up names, and one of them from its first page on. |
| `get_sources`, `get_revenue` | [Where customers come from](attribution.md), with any way to give credit. |
| `get_leads` | [Who asked for something, and what became of them](attribution.md#leads): signed up, customers, revenue and what a lead costs, by source, kind, status or page. |
| `get_recurring` | [What subscriptions bring in a month](attribution.md#recurring-revenue): new, upgraded, downgraded and lost, by plan, source or anything you know about the account. |
| `get_bots`, `get_bot_pages` | [Which assistants and search engines read your pages](bots.md), what they looked for in vain, and which pages they have never seen. |
| `list_notes` | [What happened on which day](notes.md): what you wrote down, releases, commits, mentions and new sites, and what was unusual about a day. |
| `list_events`, `get_event` | Event names, and one event over time and by property. |
| `list_funnels`, `suggest_funnels`, `run_funnel`, `explain_funnel` | [Funnels](funnels.md), saved or not, and what goes together with finishing one. |
| `get_stuck_accounts`, `get_alerts` | Who stopped where, and what your alerts match right now. |
| `list_accounts`, `get_account` | Accounts, and the timeline of one, with how likely each is to pay when that is switched on. |
| `get_retention`, `get_journeys` | Who comes back, and which paths people take. |
| `get_data_status` | Whether connected databases are up to date. |

When something is wrong with the numbers for a while, the answer says so in a sentence, and Claude can pass it on.

## The same reports over HTTP

A program of yours can ask for each of these reports too, with a read key from **Settings → Claude**:

```bash
curl "https://analytics.example.com/api/v1/reports/get_sources?by=utm_campaign&range=90d&filter.country=SE" \
  -H "Authorization: Bearer fs_read_..."
```

[The API](api.md) has every setting and every field, with examples.
