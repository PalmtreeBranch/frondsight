# Read from your own Postgres

If your product already stores what happened, FrondSight can read it. Past rows come along, so funnels, retention and revenue have history on the first day, and your code stays as it is.

## Connect it

**1. Name the database.** In `.env`:

```ini
SOURCE_DATABASE_URL=postgres://user:password@host:5432/database
```

Then run `docker compose up -d`. The address stays on your server: FrondSight does not store it and never shows it. For more than one database, use other names that start with `SOURCE_` and end with `URL`, such as `SOURCE_BILLING_URL`. If the database runs on the same computer but outside Docker, its host is `host.docker.internal`.

**2. Pick what to read.** Open **Settings → Database** and select **Look at the tables**. FrondSight reads the names of your tables and columns, finds the one with your customers, and ticks what looks useful. Nothing is copied yet. Change what you like: which table holds the customers, what to keep about them, and which tables become events or payments.

**3. Preview.** You see one real row per line, the way it would be stored, and how many rows there are. Whatever stands in the way is listed too: a missing right, a date column without an index, rows that lead to no customer.

**4. Give it a user of its own.** The preview comes with SQL that makes a user called `frondsight_reader`. It can read the columns you picked and nothing else. Run the SQL in your database and put that user into the address. This step is optional, because FrondSight only ever reads. With its own user it could not do anything else.

**5. Select Connect database.** All rows are read at once. After that, new and changed ones are read every five minutes. `SYNC_EVERY_MINUTES` changes that.

## Change it later

**Manage** on the database's card lets you change what is read, pause it or disconnect it. A change also reaches rows that were read before. Before you save, the page says which tables are read again and what is removed.

Rows are found by a date column that moves when a row is added or changed, such as `updated_at`. A table without one is read whole each time, which is fine for a few thousand rows. A changed row updates its event. A row deleted from your database stays in FrondSight.

## Encryption and certificates

A database on a public address is asked for an encrypted connection first. If it offers none, the page warns you. To insist, end the address with `?sslmode=require`, or with `?sslmode=verify-full` to check the certificate as well. For a certificate that the database's owner signed:

```bash
docker compose cp ca.crt app:/data/ca.crt
```

and end the address with `?sslmode=verify-full&sslrootcert=/data/ca.crt`.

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

| Setting | |
| --- | --- |
| `name` | Your name for this line. A new name reads the table from the start. |
| `table`, `id` | The table or view, and the column that is unique per row, or a list of up to six. |
| `cursor` | A date column that moves when a row is added or changed. Without it, the whole table is read each time. |
| `where` | Only rows that match. `op` is `eq`, `neq`, `in`, `not_in`, `is_null`, `not_null`, `gt` or `lt`. |
| `account`, `user` | The columns with the ids of the customer and the person. In the customers table, `account` is usually the same as `id`. An event needs one of the two. |
| `through` | The way to the customer when the row does not name it: up to three tables, each with its id and the column that leads on. |
| `event` | A fixed name, or `{ "column": "…", "prefix": "…" }` to take it from a column. |
| `time` | When it happened. |
| `created_at` | When the customer signed up. |
| `props` | What to keep, as name and column. Emails, phone numbers and columns that name a person are left out even if you list them. |
| `revenue` | The column with the amount, a currency code or column, and what to divide by. |
| `exclude_when` | Customers to leave out of every report, such as demos and your own team. |
| `attribution` | Columns with `utm_source`, `utm_medium`, `utm_campaign`, `referrer`, `landing_path` or `channel`, if your signup form stores them. |

There is no place for SQL. If a line needs more than this, make a view and map that.
