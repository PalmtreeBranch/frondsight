# Read from your own Postgres

If your product already stores what happened, FrondSight can read it. Past rows come along, so funnels, retention and revenue have history on the first day, and your code stays as it is.

The first steps are for an install of your own. Where somebody else runs FrondSight for you, [the address goes into the page](#on-a-service) and not into a file.

## Connect it

**1. Name the database.** In `.env`:

```ini
SOURCE_DATABASE_URL=postgres://user:password@host:5432/database
```

Then run `docker compose up -d`. The address stays on your server: FrondSight does not store it and never shows it. For more than one database, use other names that start with `SOURCE_` and end with `URL`, such as `SOURCE_BILLING_URL`. If the database runs on the same computer but outside Docker, its host is `host.docker.internal`.

**2. Pick what to read.** Open **Settings → Database** and select **Look at the tables**. FrondSight reads the names of your tables and columns, finds the one with your customers, and ticks what looks useful. Nothing is copied yet. Change what you like: which table holds the customers, what to keep about them, and which tables become subscriptions, events, payments or leads.

**3. Preview.** You see one real row per line, the way it would be stored, and how many rows there are. Whatever stands in the way is listed too: a missing right, a date column without an index, rows that lead to no customer.

**4. Give it a user of its own.** The preview comes with SQL that makes a user called `frondsight_reader`. It can read the columns you picked and nothing else. Run the SQL in your database and put that user into the address. This step is optional, because FrondSight only ever reads. With its own user it could not do anything else.

**5. Select Connect database.** All rows are read at once. After that, new and changed ones are read every five minutes. `SYNC_EVERY_MINUTES` changes that.

The databases in `.env` belong to the whole install. Somebody who is in for some of its sites works with those that are connected to these, and [finds no other](people.md#what-a-connection-may-show).

## On a service

Where somebody else runs FrondSight for you, there is no `.env`. You paste the address on the page, and it is only kept when its user can do nothing but read.

**1. Paste the address.** Open **Settings → Database**, paste it and select **Look at the tables**. Any user will do for that, even a new one without any rights. Nothing is copied or stored by it.

**2. Pick what to read, and preview.** Both work as they do on an install of your own.

**3. Give it a user who can only read.** If the user in your address could also change something, the page shows SQL below the preview. It makes the user `frondsight_reader`, who can read the columns you picked and nothing else. Run it in your database, as its owner, and select **Check the new user**. The page puts the new address together by itself. The password was made in your browser and stands in the SQL.

**4. Select Connect database.** The first read begins in a moment, and it goes on when you close the page.

The address is stored encrypted, and its password is never shown again. The connection is always encrypted too. A database that does not offer that is not read.

### Where the address stands

It looks like `postgres://user:password@db.example.com:5432/app`, and it has to work from the internet.

| Provider | |
| --- | --- |
| Supabase | Under Connect at the top of the project. Take the session pooler, because the direct connection usually needs IPv6. Then put the password of the database where the address leaves room for it. |
| Neon | Under Connect. It works with and without pooling. |
| Railway | Turn on Public Access under Settings, Networking. Then copy `DATABASE_PUBLIC_URL` from the variables. `DATABASE_URL` only works inside Railway. |
| Render | Under Connect on the page of the database. Take the external address. |
| DigitalOcean | Under Connection Details on the Overview page. Choose Public network, and then Connection string. |
| Heroku | `heroku pg:credentials:url DATABASE` shows it. The user who can only read is [made in another way](#where-sql-cannot-make-a-user). |
| Amazon RDS | Put it together yourself. The endpoint and the port stand under Connectivity & security, and the name of the database under Configuration. The database has to be publicly accessible. |
| Google Cloud SQL, Azure | Put it together yourself, from the public address of the server, a user and the name of the database. |
| Your own server | Put it together yourself. Postgres has to offer SSL and take connections from outside. |

Many databases only take connections from addresses on a list. The provider calls it trusted sources, authorized networks, a security group or a firewall rule. The page names the address to add there.

### Where SQL cannot make a user

Heroku and a few others make users only on their own pages, or with a command. Make one there and call it `frondsight_reader`. On Heroku, with a Standard plan or a larger one:

```bash
heroku pg:credentials:create DATABASE --name frondsight_reader --app your-app
heroku pg:credentials:url DATABASE --name frondsight_reader --app your-app
```

Run the lines of the SQL that begin with `grant`. Then press **Change** next to the address on the page, and paste the one of the new user. The smaller plans of Heroku have a single user, who can change everything, so such a database cannot be connected on a service. [Send what happens from your server](server.md) instead.

### What else is different there

- New and changed rows are read every five minutes. A table without a date column that moves is read whole, and that once an hour.
- When a read fails, the card of the database says why. It is tried again by itself, less and less often, but at least once a day. **Read now** tries at once.
- When a month is full, or the plan has ended, nothing is read. What is missing stays in your database, and is read as soon as the workspace has room for it.
- There is room for a number of events from before your workspace was made. If your database holds more, the preview says so and offers a later day to start on.

## Subscriptions

If you keep your subscriptions in a table, [recurring revenue](attribution.md#recurring-revenue) is worked out from it. That covers what your payment provider does not know: customers you invoice yourself, and those who pay through another service.

Every row is one subscription. The page asks four things about it:

- **What it costs.** The price can stand in the row, or in a table of plans that the row points to. If no column says it, write down a price for each plan, or one for all of them.
- **How often that is paid.** Every month, every year, or what a column such as `billing_interval` says.
- **From when until when.** Only the first day is required. The end of the trial, the first paid day, the cancellation and the last day are read when there are columns for them.
- **How it is right now.** Words such as `active`, `past_due` and `canceled` are understood. For your own, such as `on_ice`, you choose what they mean. Rows with a word that nobody has explained are left out, and the page names the word.

When a date and the status disagree, the date counts. A subscription whose last day was yesterday has ended, also if its status still says `active`.

Your table says what a subscription costs today, and not what it cost last year. The past is drawn with today's price, and upgrades are seen from the day you connect.

That a subscription started, changed or ended also becomes an event, so funnels and alerts can use it. The page leaves out lines that would say the same a second time.

**Together with a payment provider.** Stripe, Polar and the others can be connected at the same time. If a column holds the id that the provider gave the subscription, the two are recognised as one: the provider says what it costs, and your table whose it is. That can also be the `id` of the row itself. Without such a column, add a condition that leaves out what is paid there.

The same goes for customers. If your table keeps the id that they have at the provider, choose that column under **Their id at your payment provider**. Every payment there then finds its customer, the earlier ones too.

## Leads

A table with demo requests, callbacks or bookings becomes [leads](attribution.md#leads): when each of them came in, what became of it, which customer it is now, and where it came from if your form saved that. Names, addresses and messages are not offered on the page, and never read.

If the form has the [hidden field](server.md#leads), save its value with the request and choose that column under **Column with the visit**. The lead is then tied to its visit. If the page has counted it already, it is one lead and not two.

## Change it later

**Manage** on the database's card lets you change what is read, pause it or disconnect it. On a service, that is also where a new address goes, such as after a new password. A change also reaches rows that were read before. Before you save, the page says which tables are read again and what is removed.

Rows are found by a date column that moves when a row is added or changed, such as `updated_at`. A table without one is read whole each time, which is fine for a few thousand rows. A changed row updates what it became. If a row is deleted from your database, its event or lead stays in FrondSight, and its subscription has ended.

Disconnecting keeps what was read, unless you tick the box that removes it too. Only subscriptions always leave, because nobody would say any more when one ends. When you connect the same address again, FrondSight carries on as if nothing had happened, and nothing counts twice.

## Encryption and certificates

A database on a public address is asked for an encrypted connection first. If it offers none, the page warns you. To insist, end the address with `?sslmode=require`, or with `?sslmode=verify-full` to check the certificate as well. For a certificate that the database's owner signed:

```bash
docker compose cp ca.crt app:/data/ca.crt
```

and end the address with `?sslmode=verify-full&sslrootcert=/data/ca.crt`.

[On a service](#on-a-service), every connection is encrypted. There `?sslmode=verify-full` works when a public authority signed the certificate, because a file has no place in the address.

## Supabase, Neon and others with a pooler

The direct address works, and so does a pooler in session or transaction mode, which is tested with PgBouncer. FrondSight looks inside read-only transactions, so nothing it sets reaches your own app on a shared connection. Some poolers want the project in the user name, as in `frondsight_reader.yourproject`. If a pooler does not know the new user at all, use the direct address.

With row level security, a user without a policy sees no rows and gets no error. The preview looks for this, and the SQL includes the policies.

## Write the mapping yourself

What you pick on the screen is stored as JSON. **Edit as text** shows it, and **Paste a mapping** takes one that you or a coding assistant wrote:

```json
{
  "accounts": [{
    "name": "organizations",
    "table": "public.organizations",
    "id": "id",
    "account": "id",
    "created_at": "created_at",
    "cursor": "updated_at",
    "props": { "plan": "plan" },
    "exclude_when": [{ "column": "is_demo", "op": "eq", "value": true }]
  }],
  "events": [{
    "name": "activity",
    "table": "public.activity_log",
    "id": "id",
    "cursor": "created_at",
    "time": "created_at",
    "event": { "column": "action" },
    "account": "organization_id",
    "user": "user_id"
  }, {
    "name": "invoices",
    "table": "public.invoices",
    "id": "id",
    "cursor": "updated_at",
    "time": "paid_at",
    "event": "invoice_paid",
    "account": "organization_id",
    "where": [{ "column": "status", "op": "eq", "value": "paid" }],
    "revenue": { "amount": "amount_cents", "currency": { "column": "currency" }, "divide_by": 100 }
  }, {
    "name": "comments",
    "table": "public.comments",
    "id": "id",
    "cursor": "created_at",
    "time": "created_at",
    "event": "comment_added",
    "account": "task_id",
    "through": [{ "table": "public.tasks", "id": "id", "account": "organization_id" }]
  }]
}
```

Subscriptions and leads have settings of their own:

```json
{
  "subscriptions": [{
    "name": "subscriptions",
    "table": "public.subscriptions",
    "id": "id",
    "cursor": "updated_at",
    "account": "organization_id",
    "plan": "plan",
    "amount": "price",
    "interval": { "column": "billing_interval" },
    "status": { "column": "status", "means": { "on_ice": "paused" } },
    "started": "created_at",
    "trial_ends": "trial_ends_at",
    "canceled": "canceled_at",
    "ended": "ended_at",
    "stripe_subscription": "stripe_subscription_id"
  }],
  "leads": [{
    "name": "demo_requests",
    "table": "public.demo_requests",
    "id": "id",
    "cursor": "updated_at",
    "kind": "Demo request",
    "time": "created_at",
    "status": "status",
    "account": "organization_id",
    "visit": "frondsight_visit",
    "attribution": { "utm_source": "utm_source", "utm_campaign": "utm_campaign" }
  }]
}
```

| Setting | |
| --- | --- |
| `name` | Your name for this line. A new name reads the table from the start. |
| `table`, `id` | The table or view, and the column that is unique per row, or a list of up to six. |
| `cursor` | A date column that moves when a row is added or changed. If it stays empty until the first change, name the day the row was added as well: `["updated_at", "created_at"]`. Without a cursor, the whole table is read each time. |
| `where` | Only rows that match. `op` is `eq`, `neq`, `in`, `not_in`, `is_null`, `not_null`, `gt` or `lt`. |
| `account`, `user` | The columns with the ids of the customer and the person. In the customers table, `account` is usually the same as `id`, and its line comes first. When that is a table of people, such as `users`, each customer is a user as well, and what a page says about the user with the same id is theirs. An event needs one of the two. |
| `through` | The way to the customer when the row does not name it: up to three tables, each with its id and the column that leads on. |
| `event`, `kind` | What an event or a lead is called: a fixed name, or `{ "column": "…", "prefix": "…" }` to take it from a column. |
| `time` | When the event happened, or the lead came in. |
| `created_at` | When the customer signed up. |
| `props` | What to keep, as name and column. Emails, phone numbers and columns that name a person are left out even if you list them. |
| `revenue` | The column with the amount, a currency code or column, and what to divide by. |
| `exclude_when` | Customers to leave out of every report, such as demos and your own team. |
| `attribution` | For customers and leads: columns with `utm_source`, `utm_medium`, `utm_campaign`, `referrer`, `landing_path` or `channel`, if your form stores them. |

For a subscription:

| Setting | |
| --- | --- |
| `amount` | The column with the price, or a number if all of them cost the same. |
| `prices` | Instead of `amount`: what each plan costs a month, as in `{ "pro": 49 }`. |
| `interval` | How long a period is: `month`, `3 months`, `year`, or `{ "column": "…", "means": { "quarterly_eu": "3 months" } }`. A month, if left out. |
| `quantity`, `divide_by`, `currency` | The column with the number of seats, `100` for a price in cents, and a currency code or column. The site's currency, if left out. |
| `plan` | The column with the name of the plan. |
| `plans` | A table of plans, as in `{ "column": "plan_id", "table": "public.plans", "id": "id" }`. Its columns can then be used as `plans.name` and `plans.price`. |
| `started` | The first day. |
| `trial_ends`, `paid_from` | The last day of the trial, and the first day that is paid for. |
| `canceled`, `ends`, `ended` | When the customer said no, the last day if it is known beforehand, and when it was over. |
| `status` | The column that says how it is. `means` explains your own words: `trial`, `active`, `late`, `paused`, `ended`, or `skip` for what never was a subscription. |
| `stripe_subscription`, `stripe_customer` | Columns with the ids that the subscription and the customer have at your payment provider. They are called this for every provider. `stripe_customer` also works for customers. |

For a lead:

| Setting | |
| --- | --- |
| `status` | The column that says what became of it, in your own words. |
| `visit` | The column with what the hidden field held. |
| `path` | The column with the page it was sent from. |

There is no place for SQL. If a line needs more than this, make a view and map that. A view is also where rules of your own belong, such as leaving out demo accounts or counting only your share of a price. The user that reads needs a right to the view, and none to the tables behind it.
