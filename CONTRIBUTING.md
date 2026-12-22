# Contributing

You need Node 22.18 or newer and a Postgres.

```bash
docker run -d --name frondsight-dev -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine
docker exec frondsight-dev createdb -U postgres frondsight_test
cp .env.example .env    # set DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres
npm ci
npm run demo            # optional: a site with six months of made-up data
npm run dev
```

Before a pull request:

```bash
npm run typecheck && npm test
```

`npm run smoke -- http://localhost:3000` checks a running install from the outside: tracking, the API, Stripe signatures, access rules and MCP.

## Where things are

| Folder | |
| --- | --- |
| `tracker/`, `sdk/` | What runs in other people's products. Keep both small and free of dependencies. |
| `lib/ingest/` | Everything that comes in. `privacy.ts` decides what may be stored. |
| `lib/query/` | The reports. The dashboard, the HTTP API and MCP all use these. |
| `lib/sync/` | Reading from other databases. |
| `lib/alerts/` | Alert rules, Slack, email and the weekly summary. |
| `lib/core/migrations.ts` | The tables. Add a new migration at the end, and never change an old one. |
| `components/arc/`, `components/arc-pro/` | Interface components from [Arc](https://uiarc.dev). The Pro folder has [its own terms](components/arc-pro/LICENSE.md). |

Two rules decide most questions: nothing that identifies a person gets stored, and a report that cannot be trusted says so instead of showing a number.
