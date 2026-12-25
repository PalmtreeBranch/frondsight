# Contributing

You need Node 22.18 or newer and a Postgres.

```bash
docker run -d --name frondsight-dev -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine
```

```bash
npm ci
cp .env.example .env
```

Set `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres` in `.env`, then:

```bash
npm run demo    # a site with six months of made-up data
npm run dev
```

The tests use a database of their own called `frondsight_test`, and empty it. The test for upgrades also makes `frondsight_test_upgrade` and removes it when it is done.

```bash
docker exec frondsight-dev createdb -U postgres frondsight_test
npm run typecheck && npm test
```

`npm run smoke -- http://localhost:3000` checks a running install from the outside: tracking, the API, Stripe signatures, access rules and MCP.

## Where things are

| Folder | |
| --- | --- |
| `tracker/`, `sdk/` | What runs in other people's products (explicitly [MIT-licensed](tracker/LICENSE) / [`sdk/LICENSE`](sdk/LICENSE) so host apps have no AGPL obligations). Keep both small and free of dependencies. |
| `lib/ingest/` | Everything that comes in. `privacy.ts` decides what may be stored. |
| `lib/query/` | The reports. `attribution.ts` gives credit for signups and payments, `funnels.ts` runs funnels. |
| `lib/reports/registry.ts` | The list of reports that the HTTP API and MCP offer. A new report goes here once and shows up in both. |
| `lib/sync/` | Reading from other databases. |
| `lib/alerts/` | Alert rules, Slack, email and the weekly summary. |
| `lib/core/migrations.ts` | The tables. Add a new migration at the end, and never change an old one. The version before has to work with the new tables too, because both run side by side during an update, and `./service.sh back` leads back to it. So add first, and take away only in a later version. |
| `deploy/hosted/`, `scripts/operator.ts` | Everything that runs the service on one server, and the commands for it. |
| `app/`, `components/app/` | The dashboard. |
| `components/arc/`, `components/ui/`, `components/charts/` | [MIT-licensed](components/arc/LICENSE) interface primitives from [Arc](https://uiarc.dev) plus FrondSight's own app shell and chart components. |
| `docs/` | The guides. A test checks their links, settings and examples. |

## License

The FrondSight server and dashboard are licensed under [AGPL-3.0-only](LICENSE) (no commercial whitelabelling without releasing modifications or obtaining a commercial license). Contributions to `tracker/` and `sdk/` are licensed under [MIT](tracker/LICENSE) ([`sdk/LICENSE`](sdk/LICENSE)) so embedding `public/f.js` or `sdk/frondsight.mjs` in proprietary websites and apps never triggers AGPL.

Two rules decide most questions: nothing that identifies a person gets stored, and a report that cannot be trusted says so instead of showing a number.
