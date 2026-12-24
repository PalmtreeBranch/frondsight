# Running it as a service

With `HOSTED=on`, one install serves many customers. They sign up by themselves, each gets a workspace that nobody else can see, and they pay through Stripe. This page is for whoever runs such a service. For a team of your own you need none of it, and [Hosting](hosting.md) is the page to read.

It takes one server, one person and about an hour. One script does the work, `deploy/hosted/service.sh`. Without a word behind it, it lists what it can do.

| What happened | Where to look |
| --- | --- |
| The service does not answer | [Something does not run](#something-does-not-run) |
| The server is gone, or its disk is broken | [A new server](#when-the-server-is-gone) |
| Data was damaged or deleted by mistake | [Back to an earlier moment](#back-to-an-earlier-moment) |
| An update went wrong | [Updates](#updates) |
| A message says that a disk is filling up | [Make room](#a-disk-is-filling-up) |
| A message says that a backup is missing | [The backups do not work](#the-backups-do-not-work) |
| Somebody saw data they should not have seen | [A breach](#a-breach) |
| Certificates for names of customers do not come | [Names of customers](#names-of-customers) |
| A customer asks for something | [When a customer writes](#when-a-customer-writes) |

## What you need

- **A server** with Linux, Docker 25 and Docker Compose 2.24.4 or newer, 8 GB of memory, 4 cores and a fast disk. An event takes about 700 bytes, so 100 million of them take 70 GB. The file that knows regions and cities takes 130 MB, and 250 MB more for a moment once a month. Give it 4 GB of swap, because every update builds the app there.
- **A domain** that points at the IPv4 address of the server, such as `stats.example.com`. Ports 80 and 443 are open.
- **A storage for the backups** that speaks S3, best with another company than the server. Make one bucket, and a key that opens this bucket and nothing else.
- **A mail server**, from any company that sends mail for others.
- **A Stripe account**, unless the service is free.
- **A place away from the server** for a copy of one file, such as a password manager.

The server itself is yours to look after: sign in to it with a key and not with a password, let it install security updates by itself, and close every port but 22, 80 and 443. The database has no port to the outside.

## The first start

```bash
git clone https://github.com/PalmtreeBranch/frondsight.git
cd frondsight/deploy/hosted
./service.sh start
```

The first time, this makes a file called `.env`, puts three secrets into it, and says what is still missing. Fill that in and run the same command again. The first build takes a few minutes. In the end the script says that the service runs, and what has to be filled in before anybody can sign up: a mail server, who you are, and Stripe. Until then the public pages say that signing up is not possible yet.

**Now put a copy of `.env` where you keep your passwords**, and do it again after every change. `BACKUP_KEY` opens the backups, and `APP_SECRET` what customers have stored with you. If the only copy is on the server and the server is gone, nobody can read the backups any more.

After each change in `.env`, run `./service.sh start` again. Nobody notices it, unless the change is about the domain, the database or the backups. Then requests wait for some seconds, or do not get through.

A few of the settings go straight into the terms and the data processing agreement, so they have to be true:

- `DATA_REGION` names every country where the server and the storage for the backups stand.
- `SUBPROCESSORS` names at least the company of the server, that of the storage and that of the mail server. For one outside the European Economic Area, the fourth part names the ground for handing data there. Before another company gets to handle customers' data, or the data goes to another country, write to all customers with `./service.sh announce` at least 30 days before, and change the setting on the day that you named. The agreement promises that.
- `BACKUP_DAYS` is how long deleted data can live on in the backups, and the backups here follow it. It is 9 or more. `0` tells customers that there are no backups, so never write that while there are some.

Whoever is not signed in now sees a front page. It is public like `/pricing`, `/terms`, `/privacy` and `/dpa`, and these five are all that search engines may list, once nothing is missing. To count the visits to them with FrondSight itself, add a site for your own domain and put its id into `OWN_SITE`. To let them look around first, share a page of your own site under **Settings → Sharing** without a password and without an end, and put its address into `EXAMPLE_LINK`. The front page then leads to it as a live example.

## Mail

Signing up, a new password and every message to customers go by mail. After `SMTP_URL` and `MAIL_FROM` are set and the service has started again, send one to yourself:

```bash
./service.sh mail you@example.com
```

Look at three things: it did not land among the spam, the sender is the right one, and an answer goes to `SUPPORT_EMAIL`. If it lands among the spam, the domain of the sender has no SPF, DKIM or DMARC yet. The company that sends the mail says which lines to add to the domain.

Most mails are alerts and summaries. The alerts of a workspace send up to 500 a day. The rest is counted, and comes in one mail for each person when the day is over.

## Stripe

By default Stripe sells in its own name and takes care of VAT in every country. Stripe calls this Managed Payments. It has to be switched on in the Dashboard first, and Stripe looks at each business before it lets it in. Customers then see `LINK.COM` on the statement of their card. With `BILLING_TAX=automatic` you sell yourself and Stripe Tax works out the VAT, with `off` nobody does. With `BILLING_STRIPE_KEY=none` there are no plans and no limits.

Do all of this with a test key first, and once more with the live one:

1. Put the key into `.env` as `BILLING_STRIPE_KEY` and run `./service.sh start`.
2. Run `./service.sh billing setup`. It makes the products, the prices, the customer portal and the address that Stripe calls, and prints `BILLING_STRIPE_WEBHOOK_SECRET`. That goes into `.env` too. The last line says whether anybody could buy. As long as nobody can, the command ends with an error: do what the line says and run it again. Then start the service again.
3. Run `./service.sh billing check`. It compares what stands at Stripe with what is sold here. Run it again whenever something about money looks wrong. It also asks Stripe about every plan anew.
4. Sign up as a customer would, buy a plan, change it, and cancel it.

Some things can only be set in the Dashboard:

- **When a payment fails**: try again for one month, then cancel the subscription. Not "unpaid", not "past due" and not a pause, because each of these leaves a plan behind that is neither paid nor over.
- **When a payment is disputed**: cancel the subscription at once. The terms say so.
- **Refunds** are not approved by themselves.
- **The support address** is right, and somebody reads it every day. With Managed Payments, Stripe forwards questions about payments there, and pays back on its own when nobody answers within 48 hours.
- **SEPA debit is switched off**, unless `BILLING_TAX` is `managed`. Such a payment takes days, and a change of plan cannot wait for it.

Before the live key goes in, take out what the test key left behind, or it is taken for customers whom Stripe does not know:

```bash
docker compose exec -u postgres db psql -d frondsight -c "delete from frondsight.billing"
```

People who signed up while there were no plans have no date on which their trial ends, and stay without a limit for good. `./service.sh trial <id> 14` puts one of them on the clock.

Once a month, save the invoices and the report on payouts from the Dashboard for your books.

A customer who needs more than the largest plan gets a price of their own: in the Dashboard, make another price for the product of the largest plan, and write `plan`, `interval` and `events` into its metadata, as the other prices have them, with a larger number of `events`. Let them buy the largest plan here first, as everybody does, and then put that subscription on the new price. The limit follows that number, and their page says what they pay. Do not make a second subscription: they would pay for both, and it does not know its workspace. If there is one, you get a note that says what to do.

## Backups

Every night the database is copied to the storage, once a week as a whole and on the other days what has changed. In between, everything that is written goes there too, after five minutes at the latest. So a restore can go back to any moment of the last weeks, and when the server is lost, at most five minutes are lost with it. The backups are encrypted before they leave the server. After `BACKUP_DAYS` what was deleted is gone from them as well.

`./service.sh status` lists them. `./service.sh backup` makes one now.

There is one thing that is in no backup, and that is on purpose: `daily_salts`. With it, somebody could find a visitor again. If you ever make a `pg_dump`, leave it out: `pg_dump --exclude-table-data=frondsight.daily_salts`.

### Try a restore

A backup that was never brought back is a hope. Do this before the first customer comes, and once every three months:

```bash
./service.sh rehearse
```

It brings the newest backup back into a copy next to the service, says how long that took and how much is in there, and how to look at it. The copy has no background work, no mail and no Stripe, so it writes to nobody, reads nobody's database and ends no plan. Never start one in another way: a second service with the real `.env` would do all of that.

Sign in, look at the numbers of yesterday, and take the copy away on the same day, because it holds what customers have deleted since:

```bash
./service.sh rehearse stop
```

`./service.sh rehearse "2026-05-20 14:00"` shows an earlier moment. All times are in UTC. When the disk has no room for a copy, do it on another server with the same `.env`.

Write down how long it took. That is how long the service is away when you need it in earnest.

### When the server is gone

On a new server with Docker, get FrondSight as for the first start, put your copy of `.env` into `deploy/hosted`, and run:

```bash
./service.sh restore
```

It fetches the newest backup and everything that was written after it. Then let the domain point at the new server. The certificate comes by itself as soon as it does. If `OUTGOING_IP` is set, it has changed, and customers who opened their firewall for the old address have to know. Make sure that the old server never starts again.

### Back to an earlier moment

This is for a disaster, such as an update that destroyed data. It takes everybody back, so it is the wrong way when a single customer has made a mistake. For them there is `reopen`, `reopen-site`, or a look at an earlier moment with `rehearse`.

```bash
./service.sh restore "2026-05-20 14:00"
```

What happened after that moment is gone: visits, new customers, changed settings. But some of it must not come back. A colleague who was removed at three would read the reports again, a password that was changed because it was stolen would work again, and a workspace that was deleted would be back. So the script first writes down what was taken away since then, brings the moment back, says how many of each it is about to take away again, and waits for your yes. Only then does the service open again.

Take your time over the numbers. When they look wrong, answer no. The service stays closed, and the script says how to go on. This happens when what was there last is damaged itself. Then name the last moment that was still in order, and it counts from there:

```bash
./service.sh restore "2026-05-20 14:00" "2026-05-20 15:30"
```

What to do afterwards:

- Tell the customers which hours are missing. `./service.sh announce <file>` writes to all of them, with the first line of the file as the subject.
- Write to everybody whom the script named. They signed up in the lost hours, or came to a workspace, and have to do it again. If one of them pays already, cancel that subscription in the Dashboard and [pay it back](#paying-somebody-back), because nothing here belongs to it any more.
- `./service.sh billing check` asks Stripe about every plan that is here.
- Addresses of databases and Stripe keys that customers changed in these hours are the old ones again. Their sources page says so when one does not work.
- Payments, leads and what comes from databases are read again by themselves. Page views and what was sent with a key are not. A summary can go out a second time.
- If you have [erased a visitor](#erasing-a-visitor) by hand since that moment, do it again.

A restore that was interrupted, by a lost connection or because the server went down, goes on with `./service.sh restore`. Until it has come to its end, nothing else opens the service, also not a restart of the server.

If your database is not the one from `deploy/hosted`, you do the same by hand. Stop the app, but keep the newest state of the database. With it, `removals export "2026-05-20 14:00" > removals.json` writes down what was taken away since. Bring the moment back, look at the numbers that `removals apply removals.json` shows, and run that again with `--yes`. Then start the app, and delete the file, which is as secret as the database.

### The backups do not work

`./service.sh start` tries the way to the storage and says when something is wrong. `docker compose logs --tail 50 backup db` shows the errors as they come.

| What stands there | What it means |
| --- | --- |
| `[039]` with `403` | The key, the secret or the region is wrong, or the key may not write into this bucket. |
| `[039]` with `404` and `NoSuchBucket` | There is no bucket with this name. Some storages want `BACKUP_S3_STYLE=host`. |
| `[049]` | The address in `BACKUP_S3_ENDPOINT` is wrong, or this server cannot reach it. |
| `[029]` | The backups were made with another `BACKUP_KEY`. |
| `[028]` | The backups belong to another database. Set `BACKUP_S3_FOLDER` to a folder that is not in use. |
| `[082]` | What the database writes does not arrive within a minute. The lines of `db` say why. |
| `[103]` with `FileMissingError` | The folder in the bucket is empty. The next try begins there with a new whole backup. If there were backups in it, find out who deleted them. |

As long as the storage takes nothing, everything waits on the disk of the server, and nothing is lost until it is full. When the storage is back, it goes there by itself. `./service.sh backup` then makes the backup that was missed.

If your database is not the one from `deploy/hosted`, FrondSight does not know about your backups. Note each one at its end with this line, or it tells you every day that there is none:

```sql
insert into frondsight.leases (name, holder, until) values ('backup', 'mine', now()) on conflict (name) do update set until = now();
```

## Updates

```bash
git pull
./service.sh update
```

This builds the new version while the old one goes on, brings the tables up to date, and starts the new one next to the old one. Only when it works does the old one go, so nobody notices and no page view is lost. When the new version does not start, the old one simply goes on. Read [what changed](../CHANGELOG.md) first.

An update can be interrupted, by a lost connection or because the server went down. The service then goes on with one of the two versions. Run the update again, or `./service.sh back` for the old one.

Try it once before you rely on it. In one window:

```bash
./service.sh views
```

This sends four page views a second to a site of its own. Run the update in another window, come back, and press Enter. It says how many it sent, how many of them were stored, and how long the slowest one took.

When a new version turns out to be wrong later:

```bash
./service.sh back
```

This puts in the one before again, in about a minute, and keeps all data. `start` and `update` put in what lies in the folder, so get a version that is in order before you run one of them again. Only when the new version has damaged data is that not enough. Then go [back to the moment](#back-to-an-earlier-moment) before the update as well. `update` names that moment when it is done.

Every few weeks, run `./service.sh update all`. It also fetches new versions of the database and of Caddy, with what was repaired in them. Requests wait for up to half a minute then, and the address itself is away for a few seconds, so do it when few people are there. A new major version of Postgres never comes this way. The one in here gets repairs until November 2029.

## Names of customers

Customers can let the script come from a name of their own, such as `stats.example.com`. They make one DNS record that leads to your service, and Caddy gets a certificate for that name from Let's Encrypt. [Visits through your own domain](own-domain.md) is what they read about it. Under such a name nothing answers but the script and the way in for visits.

Where their records lead stands in `OWN_DOMAIN_TARGET`, and without it, that is `DOMAIN`. **Choose it before the first customer does, because it can never change.** It stands in the DNS of every one of them. Best is a domain that you use for nothing else, such as `names.example.net`:

- It has an `A` record that leads to this server, and no `AAAA` record, because Caddy answers on IPv4 only here.
- It has the `CAA` record `0 issue "letsencrypt.org"`. It counts for every name that leads there. So nobody else can have certificates made for those names, and a customer whose own domain allows other companies only has one thing less to do.
- Its DNS is not at Cloudflare. A customer who has their own domain there may get an error from Cloudflare instead of your service.
- It is paid for years ahead and locked against a transfer. Whoever got hold of it could put a script of theirs on the sites of all your customers.

With `OWN_DOMAIN_TARGET=off` nobody can add a name. Set that when something else than the Caddy from `deploy/hosted` stands in front, because then nobody would get the certificates.

Let's Encrypt gives 300 certificates for new names within three hours. FrondSight orders no more than 200, at most 40 for one customer who pays and 10 for one who does not. The next one waits for its turn, and the page of the customer says so. Renewing one does not count.

When a customer writes that their name does not work, `./service.sh workspaces stats.example.com` finds them, and `./service.sh workspace <id>` shows what stands on their page. It nearly always is their record. When several do not come, look here:

- `docker compose logs caddy` says what Let's Encrypt answered.
- Port 80 or 443 is closed from outside, or the name in `OWN_DOMAIN_TARGET` leads somewhere else.
- [Let's Encrypt itself has a problem](https://letsencrypt.status.io). Then they come later by themselves.

Four things to know before you change something:

- **Never start Caddy anew while the app is away.** Caddy then asks FrondSight about each name again, and until there is an answer, the names do not work. `./service.sh` does it in the right order.
- **The certificates are in no backup.** On a new server they come again by themselves, each when somebody visits, 300 within three hours. When you move with more names than that, copy the volume `caddy` to the new server first.
- **When `APP_SECRET` changes**, the texts that customers have copied for [their own server](own-domain.md#through-your-own-site) hold a wrong key, and their visits are missing. Tell them to copy the text again.
- **Update Caddy in January 2027.** Let's Encrypt begins with a new kind of certificate in February and asks everybody to have the newest program by then. `./service.sh update all` fetches it.

## Watching it

The service looks after itself once an hour and writes to `SUPPORT_EMAIL`, at most once a day, when a disk is more than 70% or 85% full, when the last backup is older than 26 hours, when the storage no longer takes what the database writes, when some [small work](#small-work-in-the-background) fails again and again, and when something about a customer needs a person, such as a plan that was paid twice.

It cannot tell you that it is gone. Let another service ask for these two addresses every few minutes, and write to you when one does not answer with 200:

- `https://stats.example.com/api/health`: the app and its database answer. The front page is no such sign, because it needs no database.
- `https://stats.example.com/api/health?work`: the background work goes round, which reads databases and Stripe, sends alerts and looks after the workspaces. It answers 503 when a part of it is more than 30 minutes late.

`./service.sh status` shows what runs, how much memory it takes, the backups, the disk, and what the service has told you lately.

### Small work in the background

Besides the reading, the alerts and the care for workspaces there is small work that each has a name and is done every few minutes, hours or days. What fails is tried again by itself, after twice as long each time. When it fails for one site, the page that it is for says so to the customer. When it is for the whole install and fails three times in a row, you get a message with its name:

| Name | What it does | What happens without it |
| --- | --- | --- |
| `tidy` | Deletes what is only kept for some hours or days, such as the ids by which a repeated message is known. | Those tables grow. No report changes. |
| `bot-ids` | Deletes the ids by which a visit of a bot counts once. | That table grows. No report changes. |
| `bot-lists` | Fetches the addresses and keys that makers of bots publish, once a day. | The lists that came with the release go on, and fewer visits of bots can be confirmed. |
| `bot-months` | Adds up what is older than 90 days by the month. | The table of visits of bots grows. |
| `imports` | Reads the history of a site from DataFast or Google Analytics with the customer's key, makes the last sums of files that a page has sent, and deletes what was taken back. | Imports by key stand still. They go on where they stopped. |
| `alerts` | Looks every ten seconds at what has just happened, for the alerts that somebody made about it, and writes the messages down. | Alerts about events, payments and trials do not go out. The ones of the last day follow when it is back. |
| `messages` | Sends every alert and summary to its places, by mail, to chats, to programs of customers and to phones, and tries again what did not arrive. | Nothing goes out. What waits stands in the list of messages of each site. |
| `mornings` | Sends the numbers of the day before to whoever wants them every morning, at the hour each of them chose. | Those messages do not go out. When it is back within four hours they follow, and otherwise they come the next morning. |
| `names` | Looks where the names of customers lead, every minute while a new one waits for its record and once a day afterwards, and keeps their certificates new. | A new name gets ready only while somebody has its page open, and nobody hears of one that stopped working. |
| `notes-feeds` | Asks the feeds that customers follow for something new, every hour, and those at GitHub and GitLab once a day. | No new releases or posts from feeds. |
| `notes-gone` | Asks once a day whether the posts behind the notes of the last 30 days are still there. | A post that was deleted keeps its note until somebody opens it. |
| `notes-new-sites` | Notes when another site sent visitors for the first time, once a day. | Those notes are missing. |
| `ads` | Deletes the ids of clicks on ads that a customer chose to keep, after ninety days. | They stay longer than you promise. |
| `ads-meta` | Asks Meta what ads cost, in the night after each day. | No new costs from Meta. |
| `ads-quiet` | Notices once a day that a script which sent costs every night has stopped. | Nobody hears of it. |
| `search` | Deletes search terms from Google that are older than a day, and sign-ins that nobody finished. | They stay longer than you promise. |
| `rates` | Fetches the rates of the European Central Bank, once on each of its working days. It is a public list, and nothing about anybody goes there. | Payments in other currencies wait, and are counted once the rates are here. |
| `money` | Counts the amounts of a site again after its currency or the switch for other currencies was changed, and those that waited for a rate. | Sums stay in what was counted before. |
| `scores` | Learns at night from the accounts of each site that has it switched on who is likely to pay, and rates the others. | The steps of the accounts stay as they were. |
| `search-check` | Asks Google once a day whether each connection to Search Console still stands. | Nobody hears that one ended. |
| `search-revoke` | Tells Google that a permission has ended, when somebody disconnects or leaves. | The permission stays at Google until the person takes it back. |
| `notes-words` | Looks for the domains and names of customers on Hacker News and Bluesky, every word once an hour. | No new mentions from there. |
| `payments` | Reads payments and subscriptions from Polar, Paddle, Dodo Payments, Creem, WooCommerce and Shopify. | Nothing new comes in from them. It goes on where it stopped. |
| `icon` | Fetches the picture of each site from its first domain, as a browser does for its tabs. A new site is asked every day, one without a picture once a month after that, and one with a picture every three months. | New sites show the first letter of their name. |
| `places` | Fetches the file from which regions and cities are read, once a month, from `download.db-ip.com`. | The one from before goes on, and more and more places are wrong. A server that never had one knows only countries. |

### Something does not run

```bash
./service.sh status
docker compose logs --tail 50 web worker db caddy
```

`./service.sh start` puts everything back that is not there, and can be run at any time. After a restart of the server everything comes back by itself.

The logs hold errors and no visits. They name no visitor, no address and nothing that stood behind a question mark. Each part keeps its last 100 MB. When the app does not answer, visitors of the pages read that the service does not answer right now, and Caddy holds page views for up to a minute.

### A disk is filling up

`df -h` shows how full it is, and `docker system df -v` what Docker holds. From the quickest to the lasting:

1. `./service.sh rehearse stop`, if a copy is still there.
2. `docker system prune -a` takes away what is left of old versions. It leaves the data alone, but there is nothing to go `back` to until the next update.
3. If the storage takes no backups, the log of the database waits on the disk. See [above](#the-backups-do-not-work).
4. Give the server a larger disk. For Docker, nothing else has to change.
5. `./service.sh workspaces` shows who uses how much.

When it is full to the last byte, the database stops. Make room and run `./service.sh start`. Nothing that was stored is lost.

### A larger service

| Memory of the server | `WEB_MEMORY` | `WORKER_MEMORY` | `DB_MEMORY` | `DB_BUFFERS` | `DB_CACHE` |
| --- | --- | --- | --- | --- | --- |
| 8 GB | `2g` | `1500m` | `3g` | `1GB` | `2GB` |
| 16 GB | `3g` | `2g` | `9g` | `3GB` | `7GB` |
| 32 GB | `4g` | `3g` | `22g` | `8GB` | `18GB` |
| 64 GB | `4g` | `4g` | `52g` | `16GB` | `44GB` |

How long a whole backup and a restore take depends on the disk and on the way to the storage. `rehearse` says how long the restore took, and `docker compose logs backup` how long each backup did. Look at both again when the data has doubled.

When a whole backup takes longer than two hours, a message says once a week that the last one is older than 26 hours. It stops when the backup is through.

Reports get slow before anything else does, because the events of all customers lie in one table. Then it helps to split `events` and `sessions` by site. Every question that the app asks already names the site. In short: a unique index on `(site_id, id)` as the replica identity, a second pair of tables made with `partition by hash (site_id)`, logical replication from the old ones into the new ones, and the change of names while `web` is stopped and Caddy holds the page views. In a trial, 6 million events moved into 64 parts in about two minutes while 200 new ones came in every second. A terabyte takes about 15 hours that way, and the service goes on meanwhile. This needs somebody who knows Postgres, and it is tried on a copy first.

## When a customer writes

`./service.sh workspaces` with a name, an address, the id of a site or of a customer at Stripe finds who it is. `./service.sh workspace <id>` shows their people, sites, errors, use and dates, and which messages they got.

**Be sure who is asking before you give anybody access or tell them anything.** Whoever talks you into it gets all the data. An address in a mail is easily made up, so answer to the address that is known here and never to another one. For anything that opens a door, that is not enough: call the company at a number that you found yourself, or have them write something you choose into the imprint of their site or into its DNS. If you are not sure, the answer is no.

| What they want | What to do |
| --- | --- |
| Numbers look wrong, nothing arrives | `workspace <id>` shows the last event of each site and the errors of its databases. **Settings → Tracking** tells them the same. |
| More time to try it | `trial <id> <days>` counts from today and never makes it shorter. |
| It for nothing | `gift <id> <plan> [months]`. Without months it has no end. That is also the way for a workspace of your own. |
| They are over their plan because of a mistake or a robot | `lift <id>` lets in ten times the plan until the end of the month. |
| Their money back | See [below](#paying-somebody-back). |
| An invoice | Stripe sends it by mail. All of them are in the portal, which the page of their plan leads to. |
| To cancel | They can do it themselves, on the page of their plan. It goes on until the end of the time that is paid. |
| All their data deleted | An admin can do it on the page of the workspace. `close <id>` does the same. For seven days `reopen <id>` takes it back. In the backups it lives on for `BACKUP_DAYS`. |
| A site or a workspace back | `reopen-site <site>`, `reopen <id>`, within seven days. A plan that was cancelled with it has to be taken up again before it ends. |
| What is known about them, as a person with an account | The page of their account shows most of it. `workspaces <email>` names the workspaces they are in, and `workspace <id>` their role and the agreement they accepted. Send it to that same address, within a month. |
| Somebody who is no customer asks about their visits to a customer's site | Write to the admins of that workspace, and tell whoever asked to turn to them. Do not answer in their place, because the agreement promises that. |
| One of their customers erased | An admin can do it on the page of the workspace, with the id of the user or the account. |
| A visitor erased, with an id from the browser | See [below](#erasing-a-visitor). |
| A new password | The sign-in page sends a link. If no mail arrives, `link <email>` prints one that works for an hour. Send it to that same address and to no other. |
| They have lost their mailbox | Another admin can invite the new address. If there is none, and only after you are sure who it is: they make an account with the new address, and `admin <id> <email>` gives it the workspace. If the old address owned it, `owner <id> <email>` hands it over, and then they can remove the old one themselves. |
| The only admin has left the company | The same. The company has to ask, not the person who wants to get in. |
| The owner of a workspace is gone, and other admins are there | Nobody but the owner can hand it over, so ask the same questions first. `owner <id> <email>` gives it to one of the other admins. All of them get a mail that says who had it and who has it now. |
| Mails do not arrive | Your mail company keeps a list of addresses it no longer writes to. Take theirs off it. |
| Somebody sends rubbish or worse | `suspend <id> <reason>` locks it at once and cancels the plan. The admins read the reason. `resume <id>` takes it back, but the plan stays cancelled until they take it up again. |

Write in short words what you did and when. A list of who asked for what, and how you made sure who it was, is what a customer or an authority will want to see one day.

### Paying somebody back

In the Dashboard, open the subscription, cancel it, and choose the refund in the same step. A refund alone leaves the plan running, a yearly one for up to a year. A plan that was cancelled alone pays nothing back.

When Stripe writes that a buyer wants their data deleted, Stripe has ended the plan by itself. The workspace is still here, and its data goes 60 days after the end of the plan. If they want it sooner, `close <id>`.

### Erasing a visitor

A visitor who said yes to being recognised has a lasting id in the browser, and may ask your customer to erase it. The customer sends you the id and the site:

```bash
docker compose exec -u postgres db psql -d frondsight
```

```sql
delete from frondsight.events where site_id = '<site>' and visitor_id = 'p' || '<id>';
delete from frondsight.leads where site_id = '<site>' and visitor_id = 'p' || '<id>';
delete from frondsight.sessions where site_id = '<site>' and visitor_id = 'p' || '<id>';
```

Keep the id and the day on a list for as long as `BACKUP_DAYS` says. After a restore to an earlier moment, it has to be done again.

## A breach

Somebody read, changed or took data that was not theirs, or may have. In this order:

1. **Stop it.** `suspend <id>` closes one workspace, `docker compose stop caddy` everything. If a secret has leaked, change it where it was made: the key of the storage, of Stripe, of the mail server. Then `./service.sh start`. A new `APP_SECRET` signs everybody out, customers have to connect their databases, Stripe and Slack again, and those who send visits through [their own server](own-domain.md#through-your-own-site) have to copy the text for it again. A new `BACKUP_KEY` cannot open what is in the storage, so set `BACKUP_S3_FOLDER` to a new folder with it, and delete the old folder once you no longer need it.
2. **Keep what shows it.** Save `docker compose logs` before anything is made anew, and make a copy of the disk if your server company offers one.
3. **Find out how far it went.** Which workspaces, which kind of data, from when to when. `rehearse` with a moment from before shows what has been changed.
4. **Tell the customers** it concerns, without undue delay, with what you know: what happened, whose data it is about and how much, what may follow from it, what you have done, what they should do, and whom to ask. What you do not know yet follows later. You promise this in the data processing agreement. They have 72 hours to tell their own authority, and these begin when they hear of it. `./service.sh announce <file>` writes to everybody, `./service.sh workspace <id>` names the admins of one.
5. **Tell your authority** within 72 hours when accounts of your customers are concerned, so addresses and passwords. For these you are responsible yourself.
6. **Write it down**: what happened, what followed, what you did. The law asks for this list, also when nobody had to be told.

## Before the first customer

- [ ] A copy of `.env` lies where your passwords are, and you have opened it there once.
- [ ] `./service.sh rehearse` has worked, and you know how long it took.
- [ ] `./service.sh views` has seen an update and missed nothing.
- [ ] `./service.sh mail` has sent a message that did not land among the spam.
- [ ] `OWN_DOMAIN_TARGET` names a domain that you will keep for good, and a name of a site of yours that leads there has become ready.
- [ ] A service somewhere else asks for the two addresses of [Watching it](#watching-it), and has written to you when you stopped `web`.
- [ ] Messages to `SUPPORT_EMAIL` reach a person every day, also when you are away.
- [ ] You have signed up, bought a plan, changed it and cancelled it. Everything that only the Dashboard can set is set.
- [ ] `frondsight.billing` was emptied before the live key went in, and `billing check` finds nothing.
- [ ] `DATA_REGION` is true for the server and for the bucket. `SUBPROCESSORS` has everybody who handles customers' data, at least the server, the storage and the mail.
- [ ] You have an agreement on data processing with each of them, and you know its address and a person to turn to there. `/dpa` offers both to customers who ask.
- [ ] What Annex III of `/dpa` says about backups, logs and encryption is true for your server. It is, when you use `deploy/hosted` as it is. It claims no encrypted disk and no second factor for signing in.
- [ ] You have read `/terms`, `/privacy` and `/dpa` as they stand on your service, and so has a lawyer.
- [ ] You have decided whether you need a data protection officer.
- [ ] The server lets in only ports 22, 80 and 443, takes keys and no passwords, and installs security updates by itself.
- [ ] A second person can do all of this, or knows whom to ask.

## What a lawyer has to decide

The terms, the privacy notice and the data processing agreement are drafts that the app fills in from your settings. The agreement uses the clauses of the European Commission word for word. No page says that a lawyer has looked at them, because none has. Do not open before these are answered:

1. Liability: a year of fees as the limit, and only gross negligence before anything was paid.
2. Changes of the terms: 30 days of notice, and whoever stays has agreed. Is that enough for the agreement on data as well?
3. A new company that handles data, and a customer who objects. Today the customer can only leave.
4. The legal bases in the privacy notice: contract, and legitimate interest for employees, for people who were invited, for the hash that remembers a trial, and for the proof of agreements.
5. The grounds for handing data to countries outside the European Economic Area, also back to a customer there. An operator outside the European Union needs a representative and other words.
6. Whether the script needs the consent of visitors in your country. The terms leave this to the customer. If `OWN_SITE` is set, it is your question too.
7. Whether you may end the contract yourself. Nothing is written about it, so today you can only suspend.

These can come later:

- How many hours you give yourself to tell customers of a breach. The text says "without undue delay".
- Audits: who may come, how often, and who pays.
- How long agreements (10 years), books and mails to support are kept.
- The Data Act of the European Union: notice to switch, and whether somebody who leaves gets back the rest of a year.
- A yearly plan that renews without a reminder.
- An unpaid invoice that falls away when the plan ends, and a plan that ends at once when a payment is disputed.
- Customers who handle data for others themselves, such as agencies.
- Consumers who sign up although the service is for businesses.
- How the contract with you fits with Stripe selling in its own name.
- Changes of the product itself: whether a customer who pays may leave early when something goes away.
- People who join a workspace never accept the terms. The admin answers for them.
- What the Digital Services Act of the European Union asks of a service of this kind and size.
- Handing the contract to another company, events that nobody can help, and a price that stays while a plan runs. The terms say nothing about the first two.
- Whether Annex III should name certificates and the guarded rooms of your server company, and a contact person by name.
- Whether it is fast enough that a visitor with a lasting id is [erased by hand](#erasing-a-visitor).
- What your country wants to read about you on the pages, and whether the court that the terms name is the right one.

To change the words, change the files in `lib/legal`, and the date `CHANGED` in `lib/legal/texts.ts`. A test then names the new hash that has to go into `tests/legal.test.ts`. Tell all customers with `announce` at least 30 days before, and put the new version live on the day that you named, not earlier.

## From an install of your own to a service

An install for one team can become a service. It is then the first workspace, without a limit and without an end, and nothing in it is ever deleted for its age. [Back it up](hosting.md#back-up) as always, stop it, and put the saved secret as `APP_SECRET` into the `.env` of the service, together with the settings that name a database to read from. Copy the dump to the new server. Then, in `deploy/hosted`:

```bash
./service.sh start
docker compose stop web worker
docker compose exec -T -u postgres db psql -d frondsight -c "drop schema frondsight cascade"
docker compose exec -T -u postgres db psql -d frondsight -v ON_ERROR_STOP=1 -q1 < frondsight.sql
./service.sh start
```

What changes for its people:

- **Settings → Team** and **Settings → Server** are gone. People stand on the page of the workspace, and the server is looked after with the commands of this page.
- Alerts by mail go only to people of the workspace. Any other address stops getting them.
- Databases that were connected through a setting of the server go on being read. New ones are connected by their address.
- New sites keep their visits for 24 months.
