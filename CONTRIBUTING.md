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
| `tracker/`, `sdk/` | What runs in other people's products. Keep both small and free of dependencies. |
| `content/` | Guides, and comparisons with other tools, which a service shows under `/guides` and `/compare`. A new file is a new page. `{price:starter}` and its like take what we charge from `lib/billing/plans.ts`, and `app:/sources` leads to the reader's own site or to the demo. `tests/guides.test.ts` says what each page has to have. |
| `lib/ingest/` | Everything that comes in. `privacy.ts` decides what may be stored. |
| `lib/query/` | The reports. `attribution.ts` gives credit for signups and payments, `funnels.ts` runs funnels. |
| `lib/reports/registry.ts` | The list of reports that the HTTP API and MCP offer. A new report goes here once and shows up in both. Its page in the documentation is made from it: a test names each setting and field that has no sentence yet in `lib/docs/answers.ts`, and `node --env-file-if-exists=.env scripts/api-docs.ts` makes the examples. |
| `lib/sync/` | Reading from other databases. |
| `lib/alerts/` | Alerts and summaries: what they are about, what they say, where they go, and the list of what was sent. `lib/hooks/` writes to chats and programs, `lib/push/` to phones. |
| `lib/reports/changes.ts` | What a program can change, such as alerts. A new change goes here once. |
| `lib/core/migrations.ts` | The tables. Add a new migration at the end, and never change an old one. The version before has to work with the new tables too, because both run side by side during an update, and `./service.sh back` leads back to it. So add first, and take away only in a later version. |
| `deploy/hosted/`, `scripts/operator.ts` | Everything that runs the service on one server, and the commands for it. |
| `app/`, `components/app/` | The dashboard. |
| `components/arc/`, `components/arc-pro/` | Interface components from [Arc](https://uiarc.dev). The Pro folder has [its own terms](components/arc-pro/LICENSE.md): changing a file in it takes an Arc Pro seat of your own. |
| `docs/`, `lib/docs/` | The guides, and what turns them into the pages under `/docs`. A new guide needs a line in `docs/README.md`. Tests check links, settings and examples. |
| `lib/help.ts` | What Help says about each page of the app, and the chapter it leads to. A new page or tab needs a line there. |

Two rules decide most questions: nothing that identifies a person gets stored, and a report that cannot be trusted says so instead of showing a number.
