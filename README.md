<img src="app/icon.svg" alt="" width="72" height="72">

# FrondSight

Open source analytics for products with customers. It follows a visitor from the ad or search that brought them, through signup, to the invoices they pay, and shows where the others stopped. You run it on your own server: one container and one Postgres.

![The overview, with customers, revenue, visitors and where they came from](docs/overview.png)

## Start

You need [Docker](https://docs.docker.com/get-docker/). The first start builds the app, which takes a few minutes and about 1 GB of memory.

```bash
git clone https://github.com/PalmtreeBranch/frondsight.git
cd frondsight
docker compose up -d
```

Open http://localhost:3000 and create the first admin. A list on the first page takes you through the rest: the script, who is signed in, what happens in your product, and payments.

To look around first, add a site with six months of made-up data:

```bash
docker compose exec app node scripts/frondsight.ts demo
```

If port 3000 is taken, write `PORT=3001` in a file called `.env` next to `docker-compose.yml`, and start again. [Hosting](docs/hosting.md) puts it on a domain with a certificate, and covers updates, backups and running without Docker. To offer it to many customers, read [Running it as a service](docs/service.md).

## What you get

**Sources.** One line per channel, campaign or link: visitors, leads, signups, new customers, revenue, what the ads cost and what came back.

**Leads.** One attribute on a form, a phone number or a calendar counts everybody who asks for something. You see which campaigns bring them, what one costs, and which became customers. [Leads](docs/attribution.md#leads).

![Leads per channel, with how many signed up, how many pay, and what one costs in ads](docs/leads.png)

**Revenue by source.** Each payment is traced to the visits before it. Six ways to give credit stand next to each other, so you see which channels introduce people and which ones close them. [Where customers come from](docs/attribution.md).

![The same revenue per channel, under six ways to give credit](docs/revenue.png)

**Recurring revenue.** What subscriptions bring in a month, and why it changed: new, back, upgraded, downgraded, lost. By plan, by campaign, or by anything you know about the account. It comes from your payment provider, from the table where you keep the customers you invoice yourself, or from both. [How it is counted](docs/attribution.md#recurring-revenue).

**Funnels** made from the events you already have, with live numbers while you change them. Each one shows who stopped at a step, what they did instead, and what those who finished had done early on. [Funnels](docs/funnels.md).

![A funnel from signup to the first real use, with how many got to each step and how many stopped](docs/funnel.png)

**People** who only read, who run sites or who look after everything, for all sites or for some of them. They sign in with a password, a link by mail or Google. [People and roles](docs/people.md).

**Alerts** by mail, in Slack, Discord or Teams, on your phone, or at a web address of yours: when something happens, somebody pays, an account gets stuck or the traffic jumps. A summary every Monday, and one every morning if you want it. [Alerts and summaries](docs/alerts.md).

**The rest:** events, retention, journeys, a timeline for each account, pages, countries, devices, all your sites on one page, and [who is there right now](docs/live.md) on a map or a globe, and [which assistants and search engines read your pages](docs/bots.md). [Claude, ChatGPT and other assistants](docs/claude.md) can read all of it, and so can [your own code](docs/api.md) over HTTP.

It works with ids, not people: no names, emails, IP addresses or session recordings. [What is stored](docs/privacy.md).

## Get data in

Use one of these, or all of them together. They meet in the account id.

| | |
| --- | --- |
| [A script on your website](docs/tracking.md) | Visits, clicks and where people came from. About 3 kB, without cookies. |
| [Your own Postgres](docs/database.md) | Pick the tables on a screen: customers, subscriptions, leads, and what people do. It only reads, and the past comes along, so funnels are full on day one. |
| [Events from your server](docs/server.md) | A small JavaScript client, or plain HTTP. |
| [Stripe](docs/server.md#stripe) | Paste a key that can only read. Every payment, refund and subscription since your first day comes in. |
| [Polar, Paddle, Dodo Payments, Creem, WooCommerce, Shopify](docs/payments.md) | The same, with a key from there. New, and not yet tried against real accounts. |
| [What happened on which day](docs/notes.md) | Notes on the charts: your own, releases from GitHub and GitLab, feeds, and posts on Hacker News, Bluesky and X. |
| [What ads cost](docs/ads.md) | Costs of Google Ads, Microsoft Advertising and Meta by themselves, those of others from a file or a program of yours. |
| [What people type at Google](docs/search-console.md) | Search terms from Google Search Console, the place you stand on, and an estimate of what each term earned. |
| [A page for people without an account](docs/sharing.md) | A link to the overview of a site: read only, with or without amounts of money, with a password if you want one. Also small figures for your own website, such as how many people are there now. |
| [Single visits](docs/visits.md) | Who came, from where, what they opened and did, one visit at a time under made-up names. |
| [Events](docs/events.md) | One chart for all of them, what share of your visitors did each, and names and colours of your own. |
| [Filters](docs/filters.md) | Every report for one channel, one country, people who saw a page or did something, or one plan, with the same meaning everywhere. |
| [What makes people pay](docs/buyers.md) | Where buyers come from, what they did before, when they pay and how long they take, beside those that did not pay. |
| [Who is likely to pay](docs/score.md) | Five steps for accounts that never paid, learned from what your customers did before they paid, with the signs for and against. |
| [What another tool counted before](docs/history.md) | From DataFast, Plausible, Google Analytics, Umami or a table of your own, as sums by day, so your charts do not begin at zero. |

## Documentation

[All chapters](docs/README.md): how the script goes onto a site, what every page and figure means, what to do when a figure looks wrong, and each report of the API with an example. Your install shows them under `/docs` too, with your own address and site in the lines to copy.

## Good to know

- Without cookies, a visitor is recognised for one day. Accounts and users are followed for as long as you like.
- Everything is computed from raw events in Postgres. With two million of them, the slowest report over a whole year took three seconds. If you expect tens of millions a month, choose something built on a column store.
- Counts from the browser can be blocked or faked, like in any analytics tool. Use the server or the database for what matters.

## License

[MIT](LICENSE), except [`components/arc-pro`](components/arc-pro/LICENSE.md): those interface components come from Arc Pro, and may be used as a part of FrondSight but not taken out of it.

[Contributing](CONTRIBUTING.md), [changes](CHANGELOG.md), [security](SECURITY.md). FrondSight comes from the same tree as [frond](https://github.com/PalmtreeBranch/frond), a set of skills for coding agents.
