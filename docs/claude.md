# Ask from Claude and other assistants

FrondSight is an MCP server. Claude, ChatGPT, Codex, Cursor and others can run the same reports as the dashboard, try out funnels that are not saved, and answer questions such as "why do trials from Google stop after the first project?"

They can only read. They cannot send, change or delete anything.

All of them take one address, that of your FrondSight with `/api/mcp` behind it:

```text
https://analytics.example.com/api/mcp
```

The first time, your browser opens FrondSight. Sign in there and choose which sites the assistant may read.

When you run FrondSight yourself, it has to be on a public https address and on the usual port 443, because Claude and ChatGPT on the web connect from servers of their own. A program on your computer also reaches a FrondSight on that computer, at `http://localhost:3000/api/mcp`.

## Claude

On claude.ai and in the Claude apps:

1. Open [Connectors](https://claude.ai/customize/connectors), select **Add**, then **Add custom connector**.
2. Paste the address and connect.
3. Sign in to FrondSight and choose which sites Claude may read.

On a Team or Enterprise plan, an owner first adds the connector in the organization's settings. After that everybody connects with their own account.

## Claude Code

```bash
claude mcp add --transport http frondsight https://analytics.example.com/api/mcp
```

Then type `/mcp` in Claude Code, pick frondsight and sign in.

Tried on 23 December 2026 with version 2.1.

## ChatGPT

1. Open [Plugins](https://chatgpt.com/plugins) in a browser, press the plus and choose **Add custom MCP server**.
2. Call it FrondSight, and paste the address as the **Server URL**.
3. Choose **OAuth**, accept the warning about risks and press **Create as a plugin**.
4. Install the plugin, sign in to FrondSight and choose which sites ChatGPT may read.

Then type `@` in a conversation, pick FrondSight and ask.

OpenAI offers this in ChatGPT Business, Enterprise and Edu. In a Business workspace only an owner or an admin can add the plugin.

We have not tried this ourselves yet. Tell us if a step is wrong.

## Codex

```bash
codex mcp add frondsight --url https://analytics.example.com/api/mcp
```

Your browser opens for the sign-in. After that, `/mcp` in Codex lists what it can ask.

In the ChatGPT app for computers, and in the Codex extension of an editor, open the settings, then **MCP servers** and **Add server**. Choose **Streamable HTTP**, paste the address, save, restart and press **Authenticate**.

The command was tried on 23 December 2026 with version 0.180, the settings were not.

## Cursor

Put this into the file `.cursor/mcp.json` in your home folder, or in a project if only that one should have it:

```json
{
  "mcpServers": {
    "frondsight": { "url": "https://analytics.example.com/api/mcp" }
  }
}
```

Cursor finds out by itself that it has to sign in, and opens your browser.

We have not tried this ourselves yet. Tell us if a step is wrong.

## Something else

Whatever speaks MCP over HTTP and signs in with OAuth takes the address as it is.

**It can only start programs on your computer.** `mcp-remote` stands in between then, and signs in for it. It runs with Node. Most of these programs have a file for it that looks like this:

```json
{
  "mcpServers": {
    "frondsight": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://analytics.example.com/api/mcp"]
    }
  }
}
```

Tried on 23 December 2026 with version 0.19.

**It cannot sign in.** Make a read key under **Settings → Claude**, and have it sent as the header `Authorization: Bearer fs_read_...`. A read key opens one site.

```bash
# Claude Code
claude mcp add --transport http frondsight https://analytics.example.com/api/mcp \
  --header "Authorization: Bearer fs_read_..."

# Codex, which reads the key from a variable
codex mcp add frondsight --url https://analytics.example.com/api/mcp \
  --bearer-token-env-var FRONDSIGHT_READ_KEY
```

If signing in fails behind your own proxy, check that it lets paths under `/.well-known/` through.

## Who is connected

**Settings → Claude** lists every app and key that can read, and when it last did. Disconnect one there and it is out at once.

## What they can read

| Report | What is in it |
| --- | --- |
| `get_overview`, `get_breakdown` | Visitors and what they brought: leads, signups, customers and revenue, over time and by page, country, region, city, device and so on. |
| `get_live`, `get_live_history` | [Who is there now](live.md), and how many were in the last eight hours. |
| `get_visits`, `get_visit` | Single visits under made-up names, also those of one account, user or browser, and one of them from its first page on. `text` gives it as Markdown. |
| `get_sources`, `get_revenue` | [Where customers come from](attribution.md), with any way to give credit. `known` says behind how many of the new accounts and customers there is a visit. `renewals: false` counts [first payments alone](revenue.md#new-renewals-and-refunds), here as in `get_overview`, `get_breakdown` and `run_funnel`. |
| `get_payments` | Single payments and refunds, the latest first, each with [what it was for](revenue.md#new-renewals-and-refunds), its account and where that came from. |
| `get_leads` | [Who asked for something, and what became of them](attribution.md#leads): signed up, customers, revenue and what a lead costs, by source, kind, status or page. |
| `get_recurring` | [What subscriptions bring in a month](attribution.md#recurring-revenue), now and at the end of each day, week or month: new, upgraded, downgraded and lost, by plan, source or anything you know about the account. |
| `get_bots`, `get_bot_pages` | [Which assistants and search engines read your pages](bots.md), what they looked for in vain, and which pages they have never seen. |
| `list_notes` | [What happened on which day](notes.md): what you wrote down, releases, commits, mentions and new sites, and what was unusual about a day. |
| `list_events`, `get_event` | [Every event](events.md) with the name you gave it and the share of your visitors who did it, and one event over time, with all its properties. |
| `list_segments` | [Filters that somebody gave a name](filters.md#segments), which every report with filters takes. |
| `list_funnels`, `suggest_funnels`, `run_funnel`, `explain_funnel` | [Funnels](funnels.md), saved or not, and what goes together with finishing one. |
| `get_stuck_accounts` | Who stopped where. |
| `get_alerts`, `get_sent_messages` | [What each alert is about](alerts.md), how often it came, which accounts match right now, and every message that was sent. |
| `draft_alert` | [Writes an alert for you](alerts.md#from-a-program), with its message and how often it would have come in the last 30 days. You get an address where you look at it and save it, and nothing is saved before. |
| `list_accounts`, `get_account` | Accounts, and the timeline of one, with how likely each is to pay when that is switched on. `pays` asks for customers, subscribers, trials or those who cancelled, `new` for those who signed up or paid first in the period. For one account, `user_id` narrows it to one person and `text` gives it as Markdown. |
| `get_buyers` | What the people who pay have in common: where they come from, what they did before, when they pay, how long they take, and who may be next. |
| `get_retention`, `get_journeys` | Who comes back, and which paths people take. |
| `get_payment_connections` | [Which payment providers are connected](payments.md), how each is doing, and whether payments count twice. |
| `get_data_status` | Whether connected databases and payment providers are up to date. |
| `get_domain` | [The names of your own](own-domain.md) that the script loads from: how each one stands, and the record it needs. |

When something is wrong with the numbers for a while, the answer says so in a sentence, and the assistant can pass it on.

## The same reports over HTTP

A program of yours can ask for each of these reports too, with a read key from **Settings → Claude**:

```bash
curl "https://analytics.example.com/api/v1/reports/get_sources?by=utm_campaign&range=90d&filter.country=SE" \
  -H "Authorization: Bearer fs_read_..."
```

[The API](api.md) has every setting and every field, with examples.
