# Read from your own Postgres

If your product already stores what happened, FrondSight can read it. You get history from day one without changing your code.

1. Put the connection string on the server as `SOURCE_DATABASE_URL`, in `.env`, and restart. It is never stored in FrondSight or shown in the app. Any name works that starts with `SOURCE_` and ends with `URL`.
2. Open **Settings → Database** and write the mapping.
3. Select **Check mapping**. It says what is missing, and gives you the SQL for a role that can read exactly those columns and nothing else. Run that SQL in your database, and change the connection string to use the role.
4. Select **Connect database**. The first read starts at once, and new rows are read every five minutes.

## The mapping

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
  }]
}
```

| Setting | |
| --- | --- |
| `name` | Your name for this part of the mapping. Changing it reads the table again from the start. |
| `table`, `id` | The table or view, and a column that is unique per row. |
| `cursor` | A timestamp that moves when a row is added or changed. Leave it out to read the whole table each time, which is fine for small tables. |
| `where` | Only rows that match. `op` is one of `eq`, `neq`, `in`, `not_in`, `is_null`, `not_null`, `gt`, `lt`. |
| `props` | Property name to column. |
| `event` | A fixed name, or `{ "column": "…", "prefix": "…" }`. |
| `exclude_when` | Accounts to leave out of every report, such as demos and your own team. |
| `attribution` | Columns with `utm_source`, `utm_medium`, `utm_campaign`, `referrer`, `landing_path` or `channel`. |
| `revenue` | The amount column, a currency code or column, and what to divide by. |

There is no place for SQL. If you need a join, make a view and map that.

## Good to know

- With row level security, a role without a policy sees zero rows and no error. The check looks for this, and the SQL it gives you includes the policies.
- Supabase: use the session pooler or the direct address, with the restricted role.
- A changed row updates its event. A deleted row does not remove one.
