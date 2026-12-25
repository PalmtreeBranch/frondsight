# Running it as a service

With `HOSTED=on`, one install serves many customers. They sign up by themselves, each gets a workspace that nobody else can see, and they pay through Stripe. This page is for whoever runs such a service. For a team of your own you need none of it, and [Hosting](hosting.md) is the page to read.

It takes one server and one person, who does not have to know how servers are run. One script does the work, `deploy/hosted/service.sh`. It asks for what it needs, tries each answer at once, and says in words what is wrong. The first start takes about an hour, once you have [what you need](#what-you-need). Every command on this page is typed on the server, as root, in `/opt/frondsight/deploy/hosted`, unless it says something else. Without a word behind it, the script lists what it can do.

| What happened | Where to look |
| --- | --- |
| The first start does not go on | [When a step fails](#when-a-step-fails) |
| The service does not answer | [Something does not run](#something-does-not-run) |
| The server is gone, or its disk is broken | [A new server](#when-the-server-is-gone) |
| Data was damaged or deleted by mistake | [Back to an earlier moment](#back-to-an-earlier-moment) |
| An update went wrong | [Updates](#updates) |
| A message says that a disk is filling up | [Make room](#a-disk-is-filling-up) |
| A message says that a backup is missing | [The backups do not work](#the-backups-do-not-work) |
| Somebody saw data they should not have seen | [A breach](#a-breach) |
| Certificates for names of customers do not come | [Names of customers](#names-of-customers) |
| A customer asks for something | [When a customer writes](#when-a-customer-writes) |
| The mails, the backups or the server go to another company | [Changing something later](#changing-something-later) |

## What you need

Open these in this order. The company for the mails and Stripe look at every new customer, which can take some days, and both ask for your domain. The server and the storage are mostly there within minutes.

| What | What it is for | What it asks you for | What to write down |
| --- | --- | --- | --- |
| A domain | The address of the service, such as `stats.example.com`, and the sender of its mails | Your name and address, and a card | Where its DNS is managed, because lines are added to it there |
| A company that sends mail | Links that confirm an address, new passwords, alerts and summaries | The domain, and what you send. That is mail to your customers about their accounts and their own sites, and no newsletter | The name of its mail server, a user name, and a password or key |
| Stripe, unless the service is free | The plans | An ID, the number of your company in its register, a bank account, and the address of the service | A key for tests, and later the live one |
| A server | Everything runs on it | An ID or a payment ahead, and a card that is neither prepaid nor virtual | Its IPv4 address |
| A storage that speaks S3 | The backups | A card that is neither prepaid nor virtual | Its address, which many call the endpoint, its region, the name of a bucket, and a key with its secret |
| A mailbox | What customers write to you, such as to `help@example.com` | The domain | The address |

The domain costs some euros a year. Each of the others costs a few euros a month, and the server the most. Stripe takes a part of every payment instead.

- **The domain** can hardly change later, because it stands in the script on every site of your customers. Let it renew by itself, and pay for some years ahead. Whoever got hold of it after it ran out could put a script of their own on all of these sites.
- **The server** has 4 cores, 8 GB of memory, a fast disk of 80 GB or more, an IPv4 address, and Debian 12, Debian 13 or Ubuntu 24.04. An event takes about 730 bytes with its share of the visits and of the indexes, so 100 million of them take 73 GB. [Hosting](hosting.md#how-much-room-it-takes) has a table. The file that knows regions and cities takes 130 MB, and 250 MB more for a moment once a month.
- **The storage** best belongs to another company than the server, so that one closed account does not take both. Make one bucket there that is private, and a key that opens this bucket and nothing else.
- **Each company** that handles data of your customers stands in the agreement with them, with the country where it keeps that data. Inside the European Economic Area nothing more is needed. For any other country the law wants a ground for handing data there, and your contract with the company names it. With each of them you also need an agreement on data processing. At some it is part of the contract, at others you conclude it in your account.
- **A second factor** for signing in belongs on all of these accounts, and most of all on those of the domain and the server. Whoever gets in there has the service.
- **A place away from the server** is needed for a copy of one file, such as a password manager.

## The first start

### 1. A key for signing in

Nobody signs in to the server with a password. Your own computer has a key for that, which has two halves. Open a terminal there, which is called PowerShell on Windows, and type:

```bash
ssh-keygen -t ed25519
cat ~/.ssh/id_ed25519.pub
```

At the first line, Enter takes what it proposes. When it says that there is such a file already, answer `n`, because then you have a key. The second line shows the half that everybody may see. It is one long line that begins with `ssh-ed25519`. The other half never leaves your computer.

### 2. The server

Order it on the page of its company, with these answers. For one company, [a program can do this step](#letting-a-program-make-the-server).

| What it asks for | What to answer |
| --- | --- |
| The place | One in a country that you want to name to your customers |
| The system | Debian 13 |
| The size | 4 cores, 8 GB of memory, and 80 GB of disk or more |
| The network | With an IPv4 address |
| An SSH key | The long line of the first step |
| User data, which can also be called cloud config or cloud-init | Everything that stands in [cloud-init.yml](../deploy/hosted/cloud-init.yml). At GitHub, the button "Copy raw file" takes all of it |
| Backups or snapshots | No. [Here is why](#what-to-leave-switched-off) |
| A firewall, where the company has one of its own | Let in ports 22, 80 and 443 over TCP |

That file makes the server ready by itself, in about ten minutes. It brings security updates that install themselves, 4 GB of swap, a firewall, signing in with a key only, Docker, and FrondSight in `/opt/frondsight`. Then sign in from your own computer, with the address that the page of the company shows:

```bash
ssh root@203.0.113.7
```

The first time, it asks whether you trust this server, and wants the whole word `yes`. At some companies the name is `debian` or `ubuntu` and not `root`. There, type `sudo -i` as soon as you are in.

The server says at every sign-in what to type next, until nothing is missing any more.

When there is no field for such a file, or the server is an older one, sign in and type this instead. It does the same. The last line can be run again at any time, and changes only what is not yet as it should be:

```bash
apt-get update && apt-get install -y git
git clone https://github.com/PalmtreeBranch/frondsight.git /opt/frondsight
/opt/frondsight/deploy/hosted/server.sh
```

On a Linux that is neither Debian nor Ubuntu, that last line does not work, and what it does is up to you: Docker 25 and Docker Compose 2.24.4 or newer, 4 GB of swap because every update builds the app there, security updates that install themselves, a firewall that lets in ports 22, 80 and 443, and signing in with a key only. `./service.sh prepare` then builds everything, so that nobody waits for it later.

### 3. The questions

```bash
cd /opt/frondsight/deploy/hosted
./service.sh setup
```

This asks for one thing after the other, and tries each answer at once:

1. **The address.** It shows the [line](#the-lines-in-the-dns) that has to be added where the domain is managed, and looks whether the name leads here. That can take an hour, and you can go on meanwhile.
2. **The storage for the backups.** It writes a small file there, reads it, deletes it, and looks whether a stranger could see it.
3. **Mail.** It signs in at the mail server, sends you a mail, and shows which [lines](#the-lines-in-the-dns) your domain still lacks.
4. **Who runs the service.** This [goes into the terms](#what-goes-into-the-terms), so it has to be true.
5. **Stripe.** Take a key for tests first, or write `none` for a service without plans. [Stripe](#stripe) says more.

Then the service starts. An address and a storage are enough for that.

You can stop at any time with Ctrl-C, and the same command goes on from there. The answers are kept in a file called `.env`, next to three secrets that were made on the server. `./service.sh setup mail` asks for one part again. `./service.sh setup --check` tries everything that is set, and changes nothing.

### 4. Your own account

As soon as people can open the service, `setup` asks for the email address that you want to sign in with, and prints a link to choose a password. You get a workspace of your own, without a limit, an end or a price.

`./service.sh account you@example.com` does the same at any other time, and prints a new link when the old one is used up. With `--yes` behind the address of a colleague, they get into the same workspace.

### 5. A copy of `.env`

**Put a copy of `.env` where you keep your passwords, before you do anything else.** `BACKUP_KEY` opens the backups, and `APP_SECRET` what customers have stored with you. If the only copy is on the server and the server is gone, nobody can read the backups any more.

```bash
./service.sh copy
```

It shows the line that fetches the file to your own computer, and asks for the sign that stands at the end of it. So you have opened the copy once. After a change of the settings a new copy is needed, and `start` says so until there is one.

### 6. The door

```bash
./service.sh ready
```

This goes through [everything that is needed before the first customer](#before-the-first-customer). It looks up what a program can see, asks for what only you can know, and says what to do about each point that is open. When none is left, it asks whether strangers may sign up.

Until then, `SIGNUP` is `off` in `.env`. The public pages say that the service is being set up, and search engines are asked to list none of them. So you can try everything first:

- `./service.sh invite somebody@example.com` prints a link with which one address can sign up all the same. Take a second one of yours, and you see what a customer sees.
- `./service.sh signup on` lets everybody in, and `./service.sh signup off` keeps strangers out again. Whoever has an account notices nothing of either.

### When a step fails

`setup` says in words what is wrong and what to do about it. These are the cases where you see something else first:

| What you see | What to do |
| --- | --- |
| `Permission denied (publickey)` when you sign in | The server does not know your key, or wants another name than `root`. The page of its company says which one. If you forgot to choose the key, delete the server and make it again. |
| `Connection refused` or `timed out` when you sign in | It is still starting. Wait two minutes. If it stays like this, let in port 22 in the firewall on the page of the company. |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | You have made the server again, and it has the address of the one before. `ssh-keygen -R 203.0.113.7` on your own computer forgets that one. If you did not make it again, do not sign in, and ask its company. |
| Nothing about FrondSight when you are in | The file did not get to the server. Type the three lines that stand under [the server](#2-the-server). |
| The server says that it stopped at a step | Type the line that it shows. It goes on from that step. The end of `/var/log/frondsight-server.log` says why it stopped. |
| The name does not lead to this server, though you have added the line | Hold it against what `setup` shows. Many companies put the domain behind the name by themselves. There, only `stats` belongs into the field, and not `stats.example.com`. It can also take an hour until a line counts. |
| There is no certificate | Ports 80 and 443 have to be open to everybody, also in the firewall on the page of the company. After five tries that went wrong, Let's Encrypt wants an hour of rest. `docker compose logs --tail 50 caddy` says more. |
| A mail was sent and does not arrive | The page of the sender shows what has become of it. Many accounts write only to your own address until somebody there has looked at them. |
| `exit code: 137` or `Killed` while it builds | The server ran out of memory. `./server.sh` gives it swap. If it has less than 8 GB of memory, take a larger one. |
| `no space left on device` | [Make room](#a-disk-is-filling-up). |

Whatever it was, `./service.sh setup` goes on where it stopped, and `./server.sh` as well.

### Letting a program make the server

At some companies a program can order a server too. For one of them there is such a program here, as an example: [make-server.mjs](../deploy/hosted/make-server.mjs) for Hetzner Cloud, because its API is documented, and because a token there opens one project and not the whole account. It takes over [step 2](#2-the-server). **It has not been tried with a real account yet**, only with a made-up company that answers as the documentation says. So look at what it says with `--dry` first, and at the page of the company afterwards.

| What | Who |
| --- | --- |
| Open the account, show an ID, give a card | You |
| Make the project and a token for it | You |
| Put your key there, make the firewall, order an address and a server, give it `cloud-init.yml`, let the address lead back to the name | The program |
| Protect the server and its address, so that nobody deletes them by mistake | The program |
| Add the `A` line where your domain is managed | You |
| Sign in, and answer what `setup` asks | You |

1. In the console of the company, make a project that will hold nothing else. In it, make a token with "Read & Write" under "Security" and "API tokens". It is shown once. Whoever has it can delete everything in this project, and that is why nothing else belongs there.
2. The rest is typed on your own computer, which needs [Node](https://nodejs.org) 20 or newer and Git. After the last of these lines, paste the token and press Enter. Nothing is shown while you paste:

   ```bash
   git clone https://github.com/PalmtreeBranch/frondsight.git
   cd frondsight/deploy/hosted
   read -rs HCLOUD_TOKEN && export HCLOUD_TOKEN
   ```

   In PowerShell on Windows, the last line is `$env:HCLOUD_TOKEN = Read-Host`, and there the token is shown.
3. Say what you want. With `--dry` behind it, this makes nothing. It looks whether all of it can be had, and says what it costs. When that is right, type the same line without `--dry`:

   ```bash
   node make-server.mjs --name stats.example.com --place hel1 --type cpx22 --grow-to cpx32 --dry
   ```

4. Delete the token in the console, and go on where [step 2](#2-the-server) signs in.

**Why it names two types.** A server can get more cores and memory at any time, and also fewer again. But its disk never gets smaller, and so it can never become a type with a smaller disk than it has. In this example, `cpx32` has the 4 cores and the 8 GB of memory that the service needs, with a disk of 160 GB. `cpx22` has less of both and a disk of 80 GB, which is enough for a long time. So the program orders the one with the smaller disk, and lets it grow without its disk before it starts for the first time. Later it can become any type that has 80 GB or more, also a cheaper one. Types come and go. When one of yours is gone, the program shows which ones can be ordered instead.

It looks for each thing by its name before it makes it. So the same line can be typed again at any time: it makes nothing twice, and goes on where it stopped. When the server itself is gone one day, the same line makes a new one with the old address, and nothing has to change in the DNS. To get rid of a server, take off its protection in the console first.

## The settings

All settings are in `.env`, each with a remark above it. After a change by hand, run `./service.sh start`. Nobody notices it, unless the change is about the domain, the database or the backups. Then requests wait for some seconds, or do not get through. A value with a `$` or a `#` in it stands between `'single quotes'`.

### What goes into the terms

A few of the settings go straight into the terms, the privacy notice and the data processing agreement. `./service.sh setup company` asks for all of them, and each has to be true:

- `OPERATOR_NAME`, `OPERATOR_ADDRESS`, `OPERATOR_NUMBER`, `OPERATOR_VAT` and `OPERATOR_LAW` say who the contract is with, and which law counts.
- `SUPPORT_EMAIL` is where customers write to, and where the service sends what it has to tell you.
- `DATA_REGION` names every country where the server and the storage for the backups stand.
- `SUBPROCESSORS` names at least the company of the server, that of the storage and that of the mail server, and that of the mailbox if it is another one. For one outside the European Economic Area, the fourth part names the ground for handing data there.
- `BACKUP_DAYS` is how long deleted data can live on in the backups, and the backups here follow it. It is 9 or more. `0` tells customers that there are no backups, so never write that while there are some.

**Before another company gets to handle customers' data, or the data goes to another country, write to all customers** with `./service.sh announce` at least 30 days before, and change the setting on the day that you named. The agreement promises that.

### The lines in the DNS

The DNS is the list where everybody looks up what belongs to a name. You add lines to it on the page where your domain is managed, mostly under "DNS" or "Zone". `setup` says which ones are missing, and this is what each of them does:

| Type | Name | Value | What it does |
| --- | --- | --- | --- |
| `A` | `stats` | The IPv4 address of the server | Leads people from the name to your server. |
| `TXT` | `@`, or a name that the sender gives, such as `send` | `v=spf1 include:mail.example.com ~all` | **SPF** names the companies that may send mail for this name. Each name can have only one such line, so a second company goes into the same one. |
| `TXT` or `CNAME` | A name that ends with `._domainkey` | A long one, from the page of the sender | **DKIM** holds a key. The sender signs each mail, and with the key others see that it is from you and that nobody has changed it. |
| `TXT` | `_dmarc` | `v=DMARC1; p=none` | **DMARC** says what to do with a mail in your name that has neither of the two. With `p=none` it arrives all the same. After some good weeks, `p=quarantine` puts it among the spam. |
| `MX` | `@` | From the company of your mailbox | Says where mail to you goes. `SUPPORT_EMAIL` needs it. Some senders want one more below a name of their own, for mails that come back. |
| `CAA` | `@` | `0 issue "letsencrypt.org"` | Says who may make certificates for your domain. You need it only when there are such lines for others already. |

The sender is the company that sends your mails. `@` is the domain itself. Some pages want the whole name, so `stats.example.com` and not `stats`. Each line can have a time next to it, called TTL. That is how long others remember it, and an hour is fine.

### The public pages

Whoever is not signed in sees a front page. It is public like `/pricing`, `/terms`, `/privacy`, `/dpa`, the documentation under `/docs`, guides under `/guides`, comparisons with other tools under `/compare`, what is new under `/news` and the list of bots under `/bots`. These are all that search engines may list, once strangers can sign up. There they are led to a demo, and need no account for it.

The demo stands at `/demo`: every report of a made-up company, up to this minute. It is made anew every night, nothing in it can be changed, it takes no room from anybody, and its alerts go nowhere. It is there with `DEMO=on`, which the file `.env.example` has, and goes a few minutes after you write `DEMO=off`. If you would rather show real numbers, share a page of your own site under **Settings → Sharing** without a password and without an end, and put its address into `EXAMPLE_LINK`. The front page then leads there.

`OPERATOR_LETTER` puts a few words of yours on the front page, under "Who makes this": who you are, why you do this, and that you answer yourself. People who find no reviews look for that. Write it in one line between double quotes, with `\n` where a new line begins and `\n\n` for a new paragraph. It is shown as it is, up to 2,000 letters. A third setting, `STATUS_URL`, is for a [page that says whether the service works](#watching-it).

`EXAMPLE_LINK`, `OPERATOR_LETTER` and `STATUS_URL` can stay empty. When there is a mistake in one of them, or in `DEMO`, it does nothing, and `./service.sh ready` says so.

The guides and comparisons are files in `content/`, one for each page. Each line about another tool names the page where that tool says it, and the day on which somebody looked. Half a year after that day the page stops repeating the price by itself. So look at all of these sources twice a year, for example in January and July, correct what has changed, and write the new day into the last column and above the text.

FrondSight can count the visits to these pages itself. `setup` asks for that, and `./service.sh own-site` does it later: it makes a site in your own workspace, and prints the line that goes into `.env`. The privacy notice then says so by itself.

## Mail

Signing up, a new password and every message to customers go by mail. `./service.sh setup mail` asks for the company that sends it, signs in there, sends you a mail, and looks for its [lines in the DNS](#the-lines-in-the-dns). This sends another one at any time:

```bash
./service.sh mail you@example.com
```

Look at three things: it did not land among the spam, the sender is the right one, and an answer goes to `SUPPORT_EMAIL`.

Many companies that rent out servers keep ports 25, 465 and 587 closed against spam. Those that send mail often take it on 2465 or 2587 as well, and `setup` finds the one that is open.

Most mails are alerts and summaries. The alerts of a workspace send up to 500 a day. The rest is counted, and comes in one mail for each person when the day is over.

## Stripe

By default Stripe sells in its own name and takes care of VAT in every country. Stripe calls this Managed Payments. It has to be switched on in the Dashboard first, and Stripe looks at each business before it lets it in. Customers then see `LINK.COM` on the statement of their card. With `BILLING_TAX=automatic` you sell yourself and Stripe Tax works out the VAT, with `off` nobody does. With `BILLING_STRIPE_KEY=none` there are no plans and no limits.

```bash
./service.sh setup stripe
```

This asks for the key, and says whose it is and what it may not do yet. Then it makes what the plans need: the products, the prices, the page where customers find their invoices, and the address that Stripe calls. The signing secret of that address goes into `.env` by itself, and in the end everything is compared. Do it with a key for tests first, and then be a customer yourself:

1. Sign up with the link that `./service.sh invite` prints for a second address of yours.
2. Buy a plan with the card 4242 4242 4242 4242, any day to come and any three digits. That card works only with a key for tests, and nobody pays.
3. Change the plan, look at the invoice, and cancel it.

When all of that has worked, run `./service.sh setup stripe` once more, with the live key. It offers to take out the customers of the tests, because the live side of Stripe does not know them.

Some things can only be set in the Dashboard:

- **When a payment fails**: try again for one month, then cancel the subscription. Not "unpaid", not "past due" and not a pause, because each of these leaves a plan behind that is neither paid nor over.
- **When a payment is disputed**: cancel the subscription at once. The terms say so.
- **Refunds** are not approved by themselves.
- **The support address** is right, and somebody reads it every day. With Managed Payments, Stripe forwards questions about payments there, and pays back on its own when nobody answers within 48 hours.
- **SEPA debit is switched off**, unless `BILLING_TAX` is `managed`. Such a payment takes days, and a change of plan cannot wait for it.

`./service.sh billing check` compares what stands at Stripe with what is sold here, and asks Stripe about every plan anew. Run it whenever something about money looks wrong. `./service.sh billing setup` puts right what a program can.

People who signed up while there were no plans have no date on which their trial ends, and stay without a limit for good. `./service.sh trial <id> 14` puts one of them on the clock.

Once a month, save the invoices and the report on payouts from the Dashboard for your books.

A customer who needs more than the largest plan gets a price of their own: in the Dashboard, make another price for the product of the largest plan, and write `plan`, `interval` and `events` into its metadata, as the other prices have them, with a larger number of `events`. Let them buy the largest plan here first, as everybody does, and then put that subscription on the new price. The limit follows that number, and their page says what they pay. Do not make a second subscription: they would pay for both, and it does not know its workspace. If there is one, you get a note that says what to do.

## Signing in with Google

People can come in with their Google account once the service has a client there. Until then no page offers it, and nothing waits for it.

```bash
./service.sh setup google
```

This says which address to enter at Google, asks for the ID and the secret of the client, and tries them. [Signing in](signing-in.md#for-whoever-runs-frondsight-signing-in-with-google) goes through the pages there. Then sign in once with a Google account of your own, because only that shows whether Google lets people come back. The privacy notice names Google by itself as soon as both are set.

With `off` as the ID it ends again. Whoever has no password then comes in with a link by mail.

## What to leave switched off

Some of this comes switched on, or is offered as a good thing. Here it does harm:

| What | Where | Why not |
| --- | --- | --- |
| Automatic backups and snapshots of the whole disk | At the company of the server | The agreement with your customers says that the random value of the day is in no backup, because with it somebody could find a visitor again. A copy of the whole disk has it. The [backups](#backups) of the service leave it out. |
| A proxy in front of the address, such as the orange cloud at Cloudflare | Where the domain is managed | Its company would see every visitor of your customers, and no agreement names it. And everybody who signs in would seem to come from the same few places, so a few wrong passwords would keep all of them out. |
| A line of the type `AAAA` for the address | Where the domain is managed | The service answers on IPv4 only. Whoever comes over IPv6 would find nothing. |
| Old versions of files, or a lock that keeps files from being deleted | At the storage | What a customer has deleted would stay there for longer than `BACKUP_DAYS` promises. |
| Counting who opens a mail and who clicks a link | At the company that sends the mails | It leads every link over an address of its own, also the one for a new password. And the privacy notice does not mention it. |

## Backups

The database is copied to the storage every night, and once more each time after it was started: once a week as a whole, and otherwise what has changed. In between, everything that is written goes there too, after five minutes at the latest. So a restore can go back to any moment of the last weeks, and when the server is lost, at most five minutes are lost with it. The backups are encrypted before they leave the server. After `BACKUP_DAYS` what was deleted is gone from them as well.

`./service.sh status` lists them. `./service.sh backup` makes one now.

There is one thing that is in no backup, and that is on purpose: `daily_salts`. With it, somebody could find a visitor again. If you ever make a `pg_dump`, leave it out: `pg_dump --exclude-table-data=frondsight.daily_salts`.

### Try a restore

A backup that was never brought back is a hope. Do this before the first customer comes, and once every three months:

```bash
./service.sh rehearse
```

It brings the newest backup back into a copy next to the service, says how long that took and how much is in there, and how to look at it. The copy has no background work, no mail and no Stripe, so it writes to nobody, reads nobody's database and ends no plan. Never start one in another way: a second service with the real `.env` would do all of that.

Sign in, look at the numbers of yesterday, and take the copy away on the same day, because it holds what customers have deleted since. As long as it is there, `status` and `ready` say so.

```bash
./service.sh rehearse stop
```

`./service.sh rehearse "2026-05-20 14:00"` shows an earlier moment. All times are in UTC. When the disk has no room for a copy, do it on another server with the same `.env`.

Write down how long it took. That is how long the service is away when you need it in earnest.

### When the server is gone

Make a new server, as in [the first start](#1-a-key-for-signing-in), and wait until it is ready. If [the program](#letting-a-program-make-the-server) has made the old one, delete that one in the console, make a new token, and type the same line as then. The new server gets the old address. Do not run `setup` there. Save your copy of `.env` as a file on your own computer, and put it in the place of the one that the server has made:

```bash
scp frondsight-settings.txt root@203.0.113.8:/opt/frondsight/deploy/hosted/.env
```

Where people sign in as `debian` or `ubuntu`, it is these two:

```bash
scp frondsight-settings.txt debian@203.0.113.8:
ssh debian@203.0.113.8 "sudo install -m 600 frondsight-settings.txt /opt/frondsight/deploy/hosted/.env && rm frondsight-settings.txt"
```

Then, on the server:

```bash
./service.sh restore
./service.sh setup address
```

The first one fetches the newest backup and everything that was written after it. The last five minutes of the old server can be missing. The second one shows what has to change in the DNS: the line of the address, and that of `OWN_DOMAIN_TARGET` when the names of customers lead to another name. It looks until the address leads here, puts the new one into `OUTGOING_IP`, and sees to the certificate. Customers who opened their firewall for the old address have to know the new one. Make sure that the old server never starts again.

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

A restore that was interrupted, by a lost connection or because the server went down, goes on with `./service.sh restore`. Until it has come to its end, nothing else opens the service, also not a restart of the server.

If your database is not the one from `deploy/hosted`, you do the same by hand. Stop the app, but keep the newest state of the database. With it, `removals export "2026-05-20 14:00" > removals.json` writes down what was taken away since. Bring the moment back, look at the numbers that `removals apply removals.json` shows, and run that again with `--yes`. Then start the app, and delete the file, which is as secret as the database.

### The backups do not work

`./service.sh start` tries the way to the storage and says when something is wrong. `./service.sh status` shows what the storage answers now, and `docker compose logs --tail 50 backup db` the errors as they came.

| What stands there | What it means |
| --- | --- |
| `[039]` or `ProtocolError`, with `403` | The key, the secret or the region is wrong, or the key may not write into this bucket. |
| `[039]` or `ProtocolError`, with `404` and `NoSuchBucket` | There is no bucket with this name. Some storages want `BACKUP_S3_STYLE=host`. |
| `[049]` or `HostConnectError` | The address in `BACKUP_S3_ENDPOINT` is wrong, or this server cannot reach it. |
| `[029]` or `FormatError` | The backups were made with another `BACKUP_KEY`. |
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

If `cloud-init.yml` got the name of a tag from you, there is no branch that `git pull` could follow, and it says so. There, `git fetch --tags && git checkout v2.0` gets the version that you name.

An update can be interrupted, by a lost connection or because the server went down. The service still answers then, with one of the two versions or with both, but the work in the background can stand still, such as messages and what is read from Stripe. So run the update again, or `./service.sh back` for the old version.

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

Every few weeks, run `./service.sh update all`. It also fetches new versions of the database and of Caddy, with what was repaired in them. Requests wait for up to half a minute then, and the address itself is away for a few seconds, so do it when few people are there. A new major version of Postgres never comes this way. The one in here gets repairs until November 2029. Docker itself is updated by nobody but you, because the service starts again with it and is away for a minute. Do that right before, with `apt-get update && apt-get upgrade`.

## Names of customers

Customers can let the script come from a name of their own, such as `stats.example.com`. They make one DNS record that leads to your service, and Caddy gets a certificate for that name from Let's Encrypt. [Visits through your own domain](own-domain.md) is what they read about it. Under such a name nothing answers but the script and the way in for visits.

Where their records lead stands in `OWN_DOMAIN_TARGET`, and without it, that is `DOMAIN`. **Choose it before the first customer does, because it can never change.** It stands in the DNS of every one of them. `./service.sh setup names` asks for it, and looks whether it leads here. Best is a domain that you use for nothing else, such as `names.example.net`:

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

Many of these services also have a page that shows everybody what they have found. Put its address into `STATUS_URL`, and the foot of the public pages leads there. It has to start with `https://` and stand under another name than your service, because people need it when yours does not answer.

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
| `traffic` | Holds the visitors of the last hour against the same hour of other weeks, every ten minutes, for the alerts about many more visitors than usual or none at all. | Those alerts do not go out, and a jump that is over by then is not told afterwards. |
| `paid` | Where an alert waits for payments or subscriptions, has them read every five minutes and not every 30. | Those alerts come up to half an hour later. |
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
| `usage` | Counts once an hour what filled the month of each workspace: every day that is over by site, by kind and by the name of the event, for the tab "Plan" and the mails about usage. | The parts of the last days are missing there. What a plan has used is counted elsewhere, and stays right. |
| `demo` | Makes the demo at `/demo` anew every night, with everything that will happen in it until the next one, and takes it away when `DEMO` is off. | It stands still after a day and a half, and nobody new is at work there. |
| `rates` | Fetches the rates of the European Central Bank, once on each of its working days. It is a public list, and nothing about anybody goes there. | Payments in other currencies wait, and are counted once the rates are here. |
| `money` | Counts the amounts of a site again after its currency or the switch for other currencies was changed, and those that waited for a rate. | Sums stay in what was counted before. |
| `scores` | Learns at night from the accounts of each site that has it switched on who is likely to pay, and rates the others. | The steps of the accounts stay as they were. |
| `search-check` | Asks Google once a day whether each connection to Search Console still stands. | Nobody hears that one ended. |
| `search-revoke` | Tells Google that a permission has ended, when somebody disconnects or leaves. | The permission stays at Google until the person takes it back. |
| `notes-words` | Looks for the domains and names of customers on Hacker News and Bluesky, every word once an hour. | No new mentions from there. |
| `payments` | Reads payments and subscriptions from Polar, Paddle, Dodo Payments, Creem, WooCommerce and Shopify. | Nothing new comes in from them. It goes on where it stopped. |
| `twice` | Looks once a day whether a payment stands there twice, from a customer's own server and from the company that took the money. It takes nothing away. A person says which of the two counts. | Nobody hears that a payment counts twice. |
| `history` | Adds up the finished days of sites with 250,000 page views and events a month or more. | Nothing is lost: long periods are counted from the visits, which takes longer. |
| `remove` | Takes out the visits, events or payments that a customer no longer wants to have counted, a few thousand at a time. | What they chose goes on being counted. It goes on where it stopped. |
| `shield` | Works out once a night how many visits each hour of a week usually brings to a site, by which a rush of made-up ones is noticed, and tells the customer when spam protection went on by itself. | Spam protection still goes on, by what was usual before, and nobody hears of it. A new site has to be flooded with more before it does. |
| `icon` | Fetches the picture of each site from its first domain, as a browser does for its tabs. A new site is asked every day, one without a picture once a month after that, and one with a picture every three months. | New sites show the first letter of their name. |
| `places` | Fetches the file from which regions and cities are read, once a month, from `download.db-ip.com`. | The one from before goes on, and more and more places are wrong. A server that never had one knows only countries. |
| `brought` | Writes the country, the device and the browser of the visit that brought an account beside it, for accounts that do not have them yet. | Reports by country or device leave out older accounts. |
| `users` | Makes an account of each user from before, on sites where people do not share accounts, with all they did. | Signups and customers from before are missing on such a site, until each of them comes back. |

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

### Selling a larger size

A size is only for sale once it has been tried under full load. Until then the page with the prices shows it with "Write to us" beside it. To try one, rent a server like yours for a day, with a disk that has [room for it](hosting.md#how-much-room-it-takes). Make it ready with `cloud-init.yml` as you did with the first one, and leave out `./service.sh setup`. Then, on that server:

```bash
cd /opt/frondsight/deploy/hosted
./try-size.sh 2000000 --yes
```

It makes a customer with so many events a month for 24 months, and a hundred small ones. It opens every page of the large one, looks whether the small ones have to wait for them, and sends page views while ten people read. That takes hours, most of them for making the events. In the end it takes everything away again and says "Passed" when all of this is true:

- The overview is complete within 5 seconds for 30 days, and within 20 for 12 months. No other page takes longer than 20.
- The pages of a small customer take at most a quarter longer than without the large one, or less than 0.3 seconds longer.
- At 6,000 page views a minute, not one is missing. For 10,000, the rate of a launch, it says how many were stored.

On a server with more memory, put the values of [the table above](#a-larger-service) in front, such as `WEB_MEMORY=3g DB_MEMORY=9g DB_BUFFERS=3GB DB_CACHE=7GB ./try-size.sh 5000000 --yes`. The command refuses to run where the service itself is, because all customers would feel it.

After "Passed", give that server back. In `lib/billing/plans.ts`, move the line of that size from `LARGER` up to `plans`. Then `./service.sh update` puts it on the page, and `./service.sh billing setup` makes its two prices at Stripe. A size that has not passed on a server like yours can pass on a larger one, and then it can be sold after a [move](#another-server) to such a server.

## Changing something later

The sender, the storage and the server can change, and nothing is lost when it goes in this order. When a company or a country changes with it, [customers have to hear of it 30 days before](#what-goes-into-the-terms). On the day, `./service.sh setup company` changes the list in the agreement.

### Another company for the mails

1. Add your domain at the new company, and the lines for the DNS that it shows. DKIM can be there for both at once. Of SPF there can be only one line for each name, so both go into it, such as `v=spf1 include:one.example include:two.example ~all`.
2. When its page says that the domain is verified, run `./service.sh setup mail`. The service goes on with the old sender until the new one has worked and you say yes.
3. Keep the old account for a week, because some mails can still be on their way. Then take its lines out of the DNS, and close it.

### Another storage for the backups

1. Make the new bucket, and a key that opens nothing else.
2. Run `./service.sh setup storage`. When the new one works and you say yes, the service starts again with it, and requests wait for some seconds. A backup begins there at once.
3. When `./service.sh status` shows that backup, try it with `./service.sh rehearse`.
4. Make a new copy of `.env`. Keep the one before it as well, with the day on it, because only that one opens the old storage.
5. After as many days as `BACKUP_DAYS` says, delete the old bucket, its key and that old copy. Not earlier, because only there is a moment from before the change. And not later, because what customers have deleted has to be gone by then.

Should you have to go back to a moment from before the change, take the old storage once more: run `./service.sh setup storage` with the address, the key and the secret from the old copy of `.env`. When `./service.sh status` shows a new backup there, [go back to that moment](#back-to-an-earlier-moment) as always. Then `./service.sh setup storage` brings the new one back.

### Another server

The service is away for as long as a restore takes, and page views of that time are missing. `rehearse` says beforehand how long that will be.

1. A day before, set the TTL of the `A` line of your address to five minutes, and that of `OWN_DOMAIN_TARGET` as well, so that nobody remembers the old server for longer. When customers have opened their firewall for `OUTGOING_IP`, tell them the new address.
2. Make the new server and put your copy of `.env` there, as [when the server is gone](#when-the-server-is-gone), but do not restore yet.
3. Run `./service.sh rehearse` there, look at the copy, and take it away with `./service.sh rehearse stop`. When more than 300 customers have a [name of their own](#names-of-customers), copy the volume `caddy` there as well, because it holds their certificates.
4. When few people are there, close the old server. The second line brings the last changes to the storage:

   ```bash
   docker compose stop web worker
   ./service.sh backup
   docker compose down
   ```

5. Change the `A` line to the new address, and that of `OWN_DOMAIN_TARGET` as well.
6. On the new server, run `./service.sh restore`, and then `./service.sh setup address`.
7. Make a new copy of `.env`. Leave the old server switched off for a week, and then delete it with its disk. **Never start the old one again.** Two services with the same settings write to every customer twice, and spoil the backups.

### What has to stay

- `DOMAIN` stands in the script on every site of your customers. With another one, each of them has to change the script, and until then their visits are missing.
- `OWN_DOMAIN_TARGET` stands in the DNS of every customer who has a name of their own. With another one, each of them has to change the record, and until then their visits are missing.
- `APP_SECRET` and `BACKUP_KEY` change only when somebody else has got hold of them. [A breach](#a-breach) says what follows from that.

## When a customer writes

`./service.sh workspaces` with a name, an address, the id of a site or of a customer at Stripe finds who it is. `./service.sh workspace <id>` shows their people, sites, errors, use and dates, and which messages they got.

**Be sure who is asking before you give anybody access or tell them anything.** Whoever talks you into it gets all the data. An address in a mail is easily made up, so answer to the address that is known here and never to another one. For anything that opens a door, that is not enough: call the company at a number that you found yourself, or have them write something you choose into the imprint of their site or into its DNS. If you are not sure, the answer is no.

| What they want | What to do |
| --- | --- |
| Numbers look wrong, nothing arrives | `workspace <id>` shows the last event of each site and the errors of its databases. **Settings → Tracking** tells them the same. |
| More time to try it | `trial <id> <days>` counts from today and never makes it shorter. |
| It for nothing | `gift <id> <events> [months]`, such as `gift <id> 500000 12`. Without months it has no end. Your own workspace needs none. |
| They are over their plan because of a mistake or a robot | `lift <id>` lets in ten times the plan until the end of the month. For a good launch this happens [by itself](#the-day-of-a-launch). |
| Their money back | See [below](#paying-somebody-back). |
| An invoice | Stripe sends it by mail. All of them are in the portal, which the page of their plan leads to. |
| To cancel | They can do it themselves, on the page of their plan. It goes on until the end of the time that is paid. |
| All their data deleted | An admin can do it on the page of the workspace. `close <id>` does the same. For seven days `reopen <id>` takes it back. In the backups it lives on for `BACKUP_DAYS`. |
| A site or a workspace back | `reopen-site <site>`, `reopen <id>`, within seven days. A plan that was cancelled with it has to be taken up again before it ends. |
| What is known about them, as a person with an account | The page of their account shows most of it. `workspaces <email>` names the workspaces they are in, and `workspace <id>` their role and the agreement they accepted. Send it to that same address, within a month. |
| Somebody who is no customer asks about their visits to a customer's site | Write to the admins of that workspace, and tell whoever asked to turn to them. Do not answer in their place, because the agreement promises that. |
| One of their customers erased | An admin can do it on the page of the workspace, with the id of the user or the account. |
| A visitor of theirs erased | The same, with the id that the visitor's browser has once they agreed to be recognised. Nobody else can be found. |
| A new password | The sign-in page sends a link. If no mail arrives, `link <email>` prints one that works for an hour. Send it to that same address and to no other. |
| They have lost their mailbox | Another admin can invite the new address. If there is none, and only after you are sure who it is: they make an account with the new address, and `admin <id> <email>` gives it the workspace. If the old address owned it, `owner <id> <email>` hands it over, and then they can remove the old one themselves. |
| The only admin has left the company | The same. The company has to ask, not the person who wants to get in. |
| The owner of a workspace is gone, and other admins are there | Nobody but the owner can hand it over, so ask the same questions first. `owner <id> <email>` gives it to one of the other admins. All of them get a mail that says who had it and who has it now. |
| Mails do not arrive | Your mail company keeps a list of addresses it no longer writes to. Take theirs off it. |
| Somebody sends rubbish or worse | `suspend <id> <reason>` locks it at once and cancels the plan. The admins read the reason. `resume <id>` takes it back, but the plan stays cancelled until they take it up again. |

Write in short words what you did and when. A list of who asked for what, and how you made sure who it was, is what a customer or an authority will want to see one day.

### The day of a launch

Collecting stops at three times a plan, until the next month begins. For a customer who pays, it goes on by itself once in twelve months: what browsers send is then taken in up to ten times the plan, though not beyond 10 million events in that month, and at 10,000 page views a minute instead of 6,000. Nobody has to press anything, because on such a day nobody reads mails. All admins get a mail, you get a note, and `workspace <id>` shows the day on which it happened.

What comes with a key, from a database or from a payment provider keeps three times the plan. There is no more room either in a trial, with a plan as a gift, while a payment is open, for the largest sizes, or while a disk of the server is 70% full. A second time within the year is up to you, with `lift <id>`.

### Paying somebody back

In the Dashboard, open the subscription, cancel it, and choose the refund in the same step. A refund alone leaves the plan running, a yearly one for up to a year. A plan that was cancelled alone pays nothing back.

When Stripe writes that a buyer wants their data deleted, Stripe has ended the plan by itself. The workspace is still here, and its data goes 60 days after the end of the plan. If they want it sooner, `close <id>`.

## A breach

Somebody read, changed or took data that was not theirs, or may have. In this order:

1. **Stop it.** `suspend <id>` closes one workspace, `docker compose stop caddy` everything. If a secret has leaked, change it where it was made: the key of the storage, of Stripe, of the mail server. Then `./service.sh start`. A new `APP_SECRET` signs everybody out, customers have to connect their databases, Stripe and Slack again, and those who send visits through [their own server](own-domain.md#through-your-own-site) have to copy the text for it again. A new `BACKUP_KEY` cannot open what is in the storage, so set `BACKUP_S3_FOLDER` to a new folder with it, and delete the old folder once you no longer need it.
2. **Keep what shows it.** Save `docker compose logs` before anything is made anew, and make a copy of the disk if your server company offers one.
3. **Find out how far it went.** Which workspaces, which kind of data, from when to when. `rehearse` with a moment from before shows what has been changed.
4. **Tell the customers** it concerns, without undue delay, with what you know: what happened, whose data it is about and how much, what may follow from it, what you have done, what they should do, and whom to ask. What you do not know yet follows later. You promise this in the data processing agreement. They have 72 hours to tell their own authority, and these begin when they hear of it. `./service.sh announce <file>` writes to everybody, `./service.sh workspace <id>` names the admins of one.
5. **Tell your authority** within 72 hours when accounts of your customers are concerned, so addresses and passwords. For these you are responsible yourself.
6. **Write it down**: what happened, what followed, what you did. The law asks for this list, also when nobody had to be told.

## Before the first customer

`./service.sh ready` goes through this list, looks up what it can see itself, and asks for the rest.

- [ ] A copy of `.env` lies where your passwords are, and you have opened it there once.
- [ ] `./service.sh rehearse` has worked, and you know how long it took.
- [ ] `./service.sh views` has seen an update and missed nothing.
- [ ] `./service.sh mail` has sent a message that did not land among the spam.
- [ ] `OWN_DOMAIN_TARGET` names a domain that you will keep for good, and a name of a site of yours that leads there has become ready.
- [ ] A service somewhere else asks for the two addresses of [Watching it](#watching-it), and has written to you when you stopped `web`.
- [ ] Messages to `SUPPORT_EMAIL` reach a person every day, also when you are away.
- [ ] You have signed up, bought a plan, changed it and cancelled it. Everything that only the Dashboard can set is set.
- [ ] The customers of the key for tests are out, as `setup stripe` offers when the live one comes, and `billing check` finds nothing.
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
- The cookie that remembers for a year who has signed in with a browser. It is there so that nobody can lock somebody else out, and it also shows how you came in last. Does it need consent where you are?
- Whether Annex III should name certificates and the guarded rooms of your server company, and a contact person by name.
- What your country wants to read about you on the pages, and whether the court that the terms name is the right one.
- One of the comparisons under `/compare`. Whoever names a competitor may only say what can be checked and must not run them down, and the rules for that are stricter in some countries than in others.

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
- New sites keep their visits for 24 months, and their totals by day after that.
