# Hosting

FrondSight is one container and one Postgres, 14 or newer. Idle, the two use about 120 MB of memory together.

## On a server with a domain

Point the domain at the server, then set these in `.env`:

```ini
DOMAIN=analytics.example.com
PUBLIC_URL=https://analytics.example.com
SETUP_CODE=something-only-you-know
```

```bash
docker compose --profile https up -d
```

Caddy gets the certificate and renews it.

## Behind a proxy you already run

Leave the profile out and send traffic to port 3000. The proxy has to pass on the `Host` header, `X-Forwarded-For` and `X-Forwarded-Proto`. Caddy does that by itself. For nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

FrondSight tells visitors apart by their address. A proxy on the same machine or network is recognised, and anything a visitor writes into `X-Forwarded-For` themselves is ignored. Two cases need a setting in `.env`:

| What stands in front | Set |
| --- | --- |
| A service such as Cloudflare, with nothing between it and FrondSight | `CLIENT_IP_HEADER=cf-connecting-ip`, and let only that service reach the server |
| Two proxies, such as Cloudflare and then nginx | `TRUSTED_PROXY_HOPS=2` |

## Without a domain

The port is only open to the machine itself. Without a domain, reach it through SSH:

```bash
ssh -L 3000:localhost:3000 you@your-server
```

## With a Postgres you already have

Set `DATABASE_URL` in `.env`. FrondSight makes a schema called `frondsight` and touches nothing else. Then start only the app:

```bash
docker compose up -d --no-deps app
```

## Without Docker

Needs Node 22.18 or newer. Copy `.env.example` to `.env` and set `DATABASE_URL` and `DATA_DIR`.

```bash
npm ci && npm run build && npm start
```

## On Vercel or another serverless host

This should work, but it is not covered by the tests. Set `DATABASE_URL` to a pooled address, `APP_SECRET`, `PUBLIC_URL`, `SCHEDULER=off` and `CRON_SECRET`, and call `/api/cron` every few minutes with the header `Authorization: Bearer <CRON_SECRET>`. That call reads databases, checks alerts and sends the weekly summary.

## Update

```bash
git pull && docker compose up -d --build
```

Tables are updated when the app starts.

## Back up

```bash
docker compose exec -T db pg_dump -U frondsight frondsight > frondsight.sql
```

Also keep `APP_SECRET`, or the file in the `app` volume if you never set one. Without it, Slack and Stripe have to be connected again:

```bash
docker compose exec -T app cat /data/app-secret
```

## Locked out

```bash
docker compose exec app node scripts/frondsight.ts password you@example.com
```
