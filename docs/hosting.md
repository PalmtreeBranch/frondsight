# Hosting

FrondSight is one container and one Postgres, 14 or newer. Idle, the two use about 120 MB of memory together. Building the app needs about 1 GB for a minute or two, so give a very small server some swap. Docker Compose has to be 2.24 or newer.

Settings go in a file called `.env` next to `docker-compose.yml`. [`.env.example`](../.env.example) lists them all. Run `docker compose up -d` after a change.

This page is for an install of your own, for one team. To offer FrondSight to many customers, read [Running it as a service](service.md).

FrondSight is open source, under the [MIT license](../LICENSE). Only the [interface components of Arc Pro](../components/arc-pro/LICENSE.md) have another one: they may be used as a part of FrondSight, but not taken out of it.

## On a server with a domain

Take a subdomain of the site you measure if you can, because [some browsers block what comes from another domain](tracking.md#when-nothing-arrives). Point it at the IPv4 address of the server and leave ports 80 and 443 open. For sites on other domains, [each can have a name of its own](own-domain.md#on-an-install-of-your-own) that leads to the same server. Then, on the server:

```bash
git clone https://github.com/PalmtreeBranch/frondsight.git
cd frondsight
```

Write this in `.env`:

```ini
COMPOSE_PROFILES=https
DOMAIN=analytics.example.com
SETUP_CODE=something-only-you-know
```

```bash
docker compose up -d
```

Caddy gets the certificate and renews it. The setup code is asked for when the first admin is created, so nobody else can get there before you.

When it runs, open **Settings → Server**. It looks up what usually goes wrong: the address, https, whether visitors can be told apart, background work, email and the database.

## Behind a proxy you already run

Leave `COMPOSE_PROFILES` and `DOMAIN` out, set `PUBLIC_URL=https://analytics.example.com`, and send traffic to port 3000. The proxy has to pass on the `Host` header, `X-Forwarded-For` and `X-Forwarded-Proto`. Caddy does that by itself. For nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

FrondSight tells visitors apart by their address. It recognises a proxy on the same machine or network, and Cloudflare in front of that. What a visitor writes into `X-Forwarded-For` themselves is ignored. Other services need a setting, and **Settings → Server** says which one:

| What stands in front | Set |
| --- | --- |
| A service on the internet, and nothing else | `TRUSTED_PROXY_HOPS=1` |
| Such a service, and then your own proxy | `TRUSTED_PROXY_HOPS=2` |
| The same, and your own proxy is Caddy, which drops what came before it | `CLIENT_IP_HEADER` with the name of the header where the service writes the address |

If your proxy runs in Docker, publish its ports as `0.0.0.0:80:80` and `0.0.0.0:443:443`. Docker hides who comes over IPv6, and all of them would count as one visitor.

Some proxies block every path that starts with a dot. Let `/.well-known/` through, or [Claude](claude.md) cannot sign in.

## Without a domain

Only the machine itself can reach the port. From somewhere else, go through SSH and open http://localhost:3000:

```bash
ssh -L 3000:localhost:3000 you@your-server
```

`BIND=0.0.0.0` opens the port to everyone who can reach the machine. Without https, passwords then travel in the clear, so do that only on a network you trust. `PORT=3001` moves it to another port.

## With a Postgres you already have

Set `DATABASE_URL` in `.env`. The address of a connection pooler works too. FrondSight makes a schema called `frondsight` and touches nothing else. Then start only the app:

```bash
docker compose up -d --no-deps app
```

Over the internet, the connection is encrypted when the database offers it. To check the certificate as well, add `?sslmode=verify-full` to the address. If the database signs its own, hand over the certificate of the signer:

```bash
docker compose cp ca.crt app:/data/ca.crt
```

and end the address with `?sslmode=verify-full&sslrootcert=/data/ca.crt`.

## Without Docker

Needs Node 22.18 or newer. Copy `.env.example` to `.env` and set `DATABASE_URL`.

```bash
npm ci && npm run build && npm start
```

It listens on port 3000 of the machine itself. `BIND=0.0.0.0` opens it to others. To keep it running, save this as `/etc/systemd/system/frondsight.service`, with your own folder and user:

```ini
[Unit]
Description=FrondSight
Wants=network-online.target
After=network-online.target

[Service]
User=frondsight
WorkingDirectory=/opt/frondsight
ExecStart=/usr/bin/node scripts/start.mjs
SuccessExitStatus=143
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now frondsight
```

To update, run `git pull && npm ci && npm run build` and restart the service. The commands from this page are `npm run demo` and `npm run password -- you@example.com`.

## On a platform that runs containers

Railway, Render, Fly, Coolify and others can build the `Dockerfile`. Give it a Postgres and these settings: `DATABASE_URL`, `PUBLIC_URL`, `SETUP_CODE`, and `APP_SECRET` from `openssl rand -hex 32`. With `APP_SECRET` set it needs no disk. The app listens on `PORT`, and `/api/health` answers when it is ready. One instance is enough. If you run several, they agree on who syncs and who sends.

## On Vercel or another serverless host

The app builds and runs there, also with the database at Supabase behind its connection pooler. That was tried with the functions as Vercel builds them and with Supabase's own Postgres and pooler, on one machine, and not with an account at either of them.

For every day, a server or a host for containers is still the better choice. Every page view is a call of a function, so the bill grows with your visitors. And limits, such as the one against guessing passwords, count in each instance by itself.

1. Set `DATABASE_URL` to the pooled address. At Supabase that is the **Transaction pooler**, with port 6543.
2. Set `APP_SECRET`, `PUBLIC_URL`, `SETUP_CODE`, `CRON_SECRET` and `TRUSTED_PROXY_HOPS=1`, and on Vercel `PLACE_HEADERS=vercel`. Leave Vercel's own system environment variables switched on, because they tell FrondSight that it sleeps between two requests. On hosts other than Vercel and AWS Lambda, set `SCHEDULER=off` as well.
3. Have `/api/cron` called every minute, with the header `Authorization: Bearer <CRON_SECRET>`. That call reads databases, sends alerts and summaries, and does the small work in the background, so an alert comes with the next call. The first read of a large database takes longer than on a server, because it goes on only while a call runs.

On Vercel's Pro plan, a file `vercel.json` beside `package.json` makes these calls:

```json
{ "crons": [{ "path": "/api/cron", "schedule": "* * * * *" }] }
```

On the free plan Vercel calls no more than once a day, and refuses to deploy with this file. Let another service make the calls there.

A database with many million events gets its new indexes faster from your own computer: run `npm run migrate` there, with the direct address in `DATABASE_URL` and not the pooled one.

## Regions and cities

By itself FrondSight knows the country of a visitor and nothing closer. For regions and cities, put this into `.env` and run `docker compose up -d`:

```
PLACES=dbip
```

The server then fetches [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) once a month, 60 MB each time and 130 MB on the disk, and looks up each address there by itself. No address is sent to anybody, and none is kept. Visits from before stay without a region and a city.

Places are estimated. The country is almost always right, the region about seven times out of ten, and on phones most cities are wrong. The file is free as long as "IP Geolocation by DB-IP" stands beside the places, and FrondSight writes it there.

A network in front of the server can say where a visitor is, too. Name only the one that really stands there, because from anybody else these headers are made up:

| What stands in front | Set | What has to be switched on there |
| --- | --- | --- |
| Cloudflare | `PLACE_HEADERS=cloudflare` | First **Rules → Settings → Managed Transforms → Add visitor location headers** |
| Vercel | `PLACE_HEADERS=vercel` | Nothing. A file has no place there, so this is the only way |
| bunny.net | `PLACE_HEADERS=bunny` | Nothing. It sends no city |
| CloudFront | `PLACE_HEADERS=cloudfront` | The origin request policy `AllViewerAndCloudFrontHeaders-2022-06` |

With both settings, the file fills in what the headers leave out. **Settings → Server** shows where places come from and how old the file is, or what is wrong.

`PLACES` can also be the path of an `.mmdb` file that you bring, such as GeoLite2 City. MaxMind wants an account for it, and a new file within 30 days of each release. Never write over the file that is in use. Copy the new one beside it, and then give it its name:

```bash
docker compose cp GeoLite2-City.mmdb app:/data/GeoLite2-City.new
docker compose exec app mv /data/GeoLite2-City.new /data/GeoLite2-City.mmdb
```

On a host without a lasting disk, such as Railway or Render, the file is fetched again after each deploy.

## How much room it takes

An event takes about 730 bytes in the database, with its share of the visits and of all indexes. A page view is an event like any other. This is what 24 months come to:

| Events a month | Room in the database |
| --- | --- |
| 100,000 | 1.8 GB |
| 500,000 | 9 GB |
| 1 million | 18 GB |
| 2 million | 35 GB |
| 5 million | 88 GB |
| 10 million | 175 GB |

The [totals by day](privacy.md#keep-less) that stay after that take little: about 30 MB a year for a site with 250,000 events a month.

Keep a quarter of the disk free beside that, for what Postgres writes while it works. Backups on the same disk come on top.

## Update

```bash
git pull
docker compose up -d --build
```

With a Postgres of your own, add `--no-deps app` to the second line. Tables are updated when the app starts. [What changed](../CHANGELOG.md).

Make a [backup](#back-up) first. An older version does not know the new tables. After an update from 0.2, that version still takes in visits and shows reports, but it can add no site and connect no app. To go back for good, [restore](#restore-or-move-to-another-server) the backup under the older version.

## Back up

The database holds everything but one secret. It encrypts what Slack and Stripe need, and it makes the keys for visits that come [through your own site](own-domain.md#through-your-own-site).

```bash
docker compose exec db pg_dump -U frondsight -n frondsight --exclude-table-data=frondsight.daily_salts -f /tmp/frondsight.sql frondsight
docker compose cp db:/tmp/frondsight.sql frondsight.sql
docker compose exec app cat /data/app-secret
```

Keep the file and the secret in different places. If you set `APP_SECRET` yourself, that is the secret, and the last line finds no file.

The table `daily_salts` stays out on purpose. With it, whoever has the file could work out [who a visitor was](privacy.md). It is empty after a restore, and the app fills it again.

## Restore, or move to another server

Clone FrondSight there, write `APP_SECRET=` and the saved secret in `.env`, and start only the database:

```bash
docker compose up -d --wait db
docker compose cp frondsight.sql db:/tmp/frondsight.sql
docker compose exec db psql -U frondsight -d frondsight -v ON_ERROR_STOP=1 -q1 -f /tmp/frondsight.sql
docker compose up -d
```

Everybody signs in with the same password as before. The third line stops without changing anything if this server already holds data. To replace that, stop the app and run this first:

```bash
docker compose exec db psql -U frondsight -d frondsight -c "drop schema frondsight cascade"
```

## When something is wrong

`docker compose ps` shows what runs, and `docker compose logs app` why it does not. The lines with `scripts/frondsight.ts` below are the commands of the server, for whoever runs it. The [program for the terminal](terminal.md) is another one: it asks for reports, and works from any computer.

| What you see | What to do |
| --- | --- |
| `port is already allocated` | Set `PORT` to a free one. |
| `password authentication failed` | The database keeps the password of its first start. Put that one back in `POSTGRES_PASSWORD`. |
| The build stops with `Killed`, or code 137 | The server ran out of memory. Add 1 GB of swap. |
| `env_file` is not accepted | Docker Compose is older than 2.24. |
| No visits arrive | **Settings → Tracking** says when a domain was turned away, and lists what usually stops the script. |
| You are locked out | `docker compose exec app node scripts/frondsight.ts password you@example.com` prints a new password. |
| The owner of the install is gone | `docker compose exec app node scripts/frondsight.ts owner you@example.com` makes you the owner. Whoever had it stays an admin, and now you can remove them. |

## Remove it

Take the script off your site first. This deletes the containers and all the data:

```bash
docker compose down -v
```

In a Postgres of your own, `drop schema frondsight cascade` does the same.
