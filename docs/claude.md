# Ask from Claude and other assistants

FrondSight is an MCP server. Claude, ChatGPT, Codex, Cursor and others can run the same reports as the dashboard, try out funnels that are not saved, and answer questions such as "why do trials from Google stop after the first project?"

They read what you tick, and change settings or write notes only if you tick that too. They can never delete anything for good, invite anybody or send numbers elsewhere.

All of them take one address, that of your FrondSight with `/api/mcp` behind it:

```text
https://analytics.example.com/api/mcp
```

The first time, your browser opens FrondSight. Sign in there, tick the sites, and tick what the assistant may do. Beyond reading sums, nothing is ticked beforehand.

When you run FrondSight yourself, it has to be on a public https address and on the usual port 443, because Claude and ChatGPT on the web connect from servers of their own. A program on your computer also reaches a FrondSight on that computer, at `http://localhost:3000/api/mcp`.

## Claude

On claude.ai and in the Claude apps:

1. Open [Connectors](https://claude.ai/customize/connectors), select **Add**, then **Add custom connector**.
2. Paste the address and connect.
3. Sign in to FrondSight, and choose the sites and what it may do.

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
4. Install the plugin, sign in to FrondSight, and choose the sites and what it may do.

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

Whatever speaks MCP over HTTP and signs in with OAuth takes the address as it is. An app registers itself, and on a service it can instead send the address of its Client ID Metadata Document as `client_id`.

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

**It cannot sign in.** [Make a key](api.md#get-a-key) with the set **Read** under **Settings → API and assistants**, and have it sent as the header `Authorization: Bearer fs_...`. A key opens the sites that you tick.

```bash
# Claude Code
claude mcp add --transport http frondsight https://analytics.example.com/api/mcp \
  --header "Authorization: Bearer fs_..."

# Codex, which reads the key from a variable
codex mcp add frondsight --url https://analytics.example.com/api/mcp \
  --bearer-token-env-var FRONDSIGHT_READ_KEY
```

If signing in fails behind your own proxy, check that it lets paths under `/.well-known/` through.

## Who is connected

**Settings → API and assistants** lists the apps and keys that open a site, with what each may do and when it was last used. **Change** gives an app of yours other sites or rights, and it stays connected. **Disconnect** ends it at once. Admins see those of everybody. An app that is not used for 90 days is disconnected by itself.

## What they can change

Two ticks let an assistant change something. Each change has a page in [the API](api.md#reports-and-addresses).

- **Write notes** is for [notes on the chart](notes.md). A note that an assistant deletes is only hidden, so you can bring it back.
- **Change settings** is for [alerts](alerts.md#from-a-program), [segments](filters.md#segments), [funnels](funnels.md#from-outside), the [names of events](events.md#from-a-program), and adding and changing sites. Messages of an alert go only where the site already sends them. Only a connection to every site can add one.

Each change can be tried first with `dry`. The names of pages, campaigns and events come from visitors, and somebody could write an order for an assistant into one of them. So these two are all that there is, and it is good to leave them out where you only want to ask. A key that you give to an assistant can let it add a name of your own as well. Deleting a site and making keys take a program, whatever the key may do.

## What they can read

An assistant that may only read sums gets reports without customers, money and single visits, and is told what is missing.

| Report | What is in it |
| --- | --- |
| `get_overview`, `get_breakdown` | Visitors and what they brought: leads, signups, customers and revenue, over time and by page, country, region, city, device and so on. |
| `get_live`, `get_live_history` | [Who is there now](live.md), and how many were in the last eight hours. |
| `get_visits`, `get_visit` | Single visits under made-up names, also those of one account, user or browser, and one of them from its first page on. `text` gives it as Markdown. |
| `get_sources`, `get_revenue` | [Where customers come from](attribution.md), with any way to give credit. `known` says behind how many of the new accounts and customers there is a visit. `renewals: false` counts [new payments alone](revenue.md#new-renewals-and-refunds), here as in `get_overview`, `get_breakdown` and `run_funnel`. |
| `get_payments` | Single payments and refunds, the latest first, each with [what it was for](revenue.md#new-renewals-and-refunds), its account and where that came from. |
| `get_leads` | [Who asked for something, and what became of them](attribution.md#leads): signed up, customers, revenue and what a lead costs, by source, kind, status or page. |
| `get_recurring` | [What subscriptions bring in a month](attribution.md#recurring-revenue), now and at the end of each day, week or month: new, upgraded, downgraded and lost, by plan, source or anything you know about the account. |
| `get_bots`, `get_bot_pages` | [Which assistants and search engines read your pages](bots.md), what they looked for in vain, how that went over time, and which pages they have never seen. `save_bots` changes what is counted. |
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
| `get_search_terms` | [What people typed at Google](search-console.md), once whoever connected Search Console has allowed that. |
| `get_ad_costs` | [What was spent on ads](ads.md), per campaign. |
| `list_links` | Saved links with campaign tags. |
| `list_exclusions` | [What the site does not count](tracking.md#leave-your-own-visits-out), how often that was, the spam protection, and how far a removal is. Of addresses it says only how many are on the list. |
| `whoami`, `list_sites`, `get_plan`, `list_keys` | What the connection may do, its sites, and on a service the plan with what is used of it. |
| `get_data_status` | Whether databases, payment providers, Search Console and ad accounts are up to date, and whether payments count twice. |
| `get_domain` | [The names of your own](own-domain.md) that the script loads from: how each one stands, and the record it needs. |

When something is wrong with the numbers for a while, the answer says so in a sentence, and the assistant can pass it on.

## The same reports over HTTP

A program of yours can ask for each of these reports too, with [a key](api.md#get-a-key):

```bash
curl "https://analytics.example.com/api/v1/reports/get_sources?by=utm_campaign&range=90d&filter.country=SE" \
  -H "Authorization: Bearer fs_..."
```

Three reports are for programs alone: [`list_people`](people.md#from-a-program), [`list_shares`](sharing.md#from-a-program) and [`get_delivery`](alerts.md#from-a-program). An assistant is not told who works with you, or an address that shows your numbers.

Or [in the terminal](terminal.md), where the same question is `frondsight sources utm_campaign --range 90d --country SE`.

[The API](api.md) has every setting and every field, with examples.
