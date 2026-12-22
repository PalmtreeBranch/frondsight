<img src="app/icon.svg" alt="" width="72" height="72">

# FrondSight

Open source analytics for products with customers. See where people come from, how far they get, who is stuck, and which channel pays. It runs on your own server: one container and one Postgres.

![The overview, with visitors, sources and pages](docs/overview.png)

## Start

You need [Docker](https://docs.docker.com/get-docker/).

```bash
git clone https://github.com/PalmtreeBranch/frondsight.git && cd frondsight
docker compose up -d
```

Open http://localhost:3000 and create the first admin. To look around with made-up data first:

```bash
docker compose exec app node scripts/frondsight.ts demo
```

To put it online with a domain and a certificate, see [Hosting](docs/hosting.md).

## Get data in

Use one of these, or all of them together:

- **[A script on your website](docs/tracking.md).** Under 2 KB, without cookies.
- **[Your own Postgres](docs/database.md).** Read only, and only the columns you name. Past events come along, so funnels are full on day one.
- **[Events from your server](docs/server.md).** A small JavaScript client, or plain HTTP.
- **[Stripe](docs/server.md#stripe),** for revenue.

## What you get

- **Funnels** that follow a visitor into the account they create. Click a step to see who stopped there.
- **Alerts** in Slack or email when an account gets stuck or goes quiet, and a weekly summary.
- **Revenue by channel,** from Stripe, your database or your server.
- **Retention, journeys and a timeline** for each account.
- **Web analytics:** sources, campaigns, pages, countries, devices and a live view.
- **[Answers from Claude](docs/claude.md)** through MCP, and every report over HTTP.

It works with ids, not people: no names, emails, IP addresses or session recordings. [What is stored](docs/privacy.md).

## Good to know

- Without cookies, a visitor is recognised for one day. Accounts and users are followed for as long as you like.
- It is made for small and mid-sized products. Everything is computed from raw events in Postgres, so with many millions of events a month you want something built on a column store.
- Counts from the browser can be blocked or faked, like in any analytics tool. Use the server or the database for what matters.

## License

[MIT](LICENSE), except [`components/arc-pro`](components/arc-pro/LICENSE.md): those interface components come from Arc Pro, and may be used as a part of FrondSight but not taken out of it.

[Contributing](CONTRIBUTING.md). FrondSight comes from the same tree as [frond](https://github.com/PalmtreeBranch/frond), a set of skills for coding agents.
