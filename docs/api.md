# The API

A program can ask for every report that you see in FrondSight, and send it what your server knows. Both work over HTTP, with JSON and a key.

In FrondSight, [each report and each address](#reports-and-addresses) has a page of its own below this chapter. Programs find the same at `https://analytics.example.com/api/v1/openapi.json` and need no key for it.

## Get a key

A key opens one site. There are two kinds:

| Begins with | What it does |
| --- | --- |
| `fs_read_` | Asks for reports and changes nothing. An admin makes one under **Settings → Claude**. |
| `fs_write_` | Sends data and [changes alerts](alerts.md#from-a-program), and reads no figures. An admin makes one under **Settings → Tracking**. |

For [visits of bots](bots.md) and [ad costs](ads.md), FrondSight makes a sending key that does nothing else. An editor can make those as well.

A key is shown once, so copy it to where your server keeps its secrets. Never put one into a page, or into an app that others install: whoever looks inside could use it. The script on your pages works without a key.

The same places say when each key was last used. Revoke one there and it opens nothing from then on.

## Ask for a report

```bash
curl "https://analytics.example.com/api/v1/reports/get_overview?range=7d" \
  -H "Authorization: Bearer $FRONDSIGHT_READ_KEY"
```

What stands behind the question mark are the settings of the report. In JavaScript they are easier to read in a list of their own:

```js
const settings = new URLSearchParams({
  by: "utm_campaign",
  range: "90d",
  "filter.country": "SE",
});
const url =
  `https://analytics.example.com/api/v1/reports/get_breakdown?${settings}`;
const response = await fetch(url, {
  headers: {
    Authorization: `Bearer ${process.env.FRONDSIGHT_READ_KEY}`,
  },
});
const answer = await response.json();
if (!response.ok) throw new Error(answer.error);
for (const row of answer.rows) console.log(row.value, row.visitors);
```

A setting that a report does not know is passed over, so look at the spelling when one seems to do nothing. A value that makes no sense is an error, and the error says what would.

**The period.** `range` is `24h`, `today`, `yesterday`, `7d`, `30d`, `90d`, `12m`, `week`, `month`, `year` or `all`. For any other period, give `from` and `to` as days. Without either it is the last 30 days. A report with figures from before compares with the period right before, with `versus=year` with the same days a year earlier, and with `versus=none` with nothing. `per` cuts a series into `hour`, `day`, `week` or `month`.

**Filters.** `filter.<name>` narrows a report, for example `filter.channel=Email`. Written twice, it takes either value. `filter.channel.not` leaves a value out, `filter.page.has` looks for a part of the text and `filter.page.hasnt` for none of it. The names are [those in the address of a page](reports.md#filters). To find one quickly, set the filter in FrondSight and read it off there.

## Read an answer

- Amounts are whole units of the `currency` in the answer, so 49 is 49 euros and not 49 cents.
- Shares go from 0 to 1. Where a name ends in `Percent`, they go to 100.
- Moments are written in UTC, such as `2026-12-01T09:30:00.000Z`. The days and hours of a series are those of your site, in its time zone, and have no `Z`.
- `null` means that nobody knows. 0 means that it was counted, and there was none.
- Long lists stop somewhere. `limit` asks for more or fewer rows, and a report whose list goes on says how to ask for the rest.
- New fields can join an answer at any time. Read the ones you know and pass over the others.

Some fields say that a number is not what it seems. They are only there when they have something to say, or they are `true` then:

| Field | What it says |
| --- | --- |
| `gap` | From which days [a service](server.md#on-a-service) turned something away, because the month was full, for example. |
| `sorting` | Older visits are still being sorted by new channel rules. Ask again later. |
| `truncated` | The period held more than one question reads, so the figures are too low. Ask for a shorter one. |
| `small`, `thin` | Too few people to say anything in percent. Quote the counts. |
| `estimated` | A part is worked out from sums of whole months. |
| `waits` | This alert cannot be trusted right now, and why. |

## Send data

```bash
curl https://analytics.example.com/api/v1/events \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "event": "invoice_paid", "accountId": "org_1",
    "revenue": 49, "currency": "EUR", "id": "invoice:2041"
  }'
```

Give everything an `id` of your own when it has one. What comes again under the same id is not counted twice, so a request can be sent again when you do not know whether it arrived.

[Send events from your server](server.md) has a small library for JavaScript that does this by itself. It also says which events are worth sending.

## When something goes wrong

An answer that is an error has `error`, a sentence that says what is wrong and mostly what would be right.

| Status | What it means |
| --- | --- |
| 400 | A setting or a field is wrong, or there is nothing under the id you asked for. When you sent a list and nothing of it could be stored, `errors` has a line for each entry that was wrong. |
| 401 | The key is missing, revoked, of the other kind, or only for something else. Or whoever made it [may not do this any more](people.md#change-or-remove-somebody). |
| 402 | A service answers this when a plan has ended or a month is full. |
| 404 | There is no report of that name. The answer lists all reports with their settings. |
| 413 | The body is too large. Send it in parts. |
| 429 | Too many requests. Wait for the seconds in the header `retry-after`. |
| 500 | Something broke in FrondSight. Try the same again later. Only this answer can come without `error`. |
| 503 | FrondSight is busy. Ask again after the seconds in `retry-after`. |

When a list arrives with a few wrong entries, the answer is 200. The others are stored, and `errors` says which ones were wrong.

## How often you may ask

A site answers 120 questions a minute. On a service, all sites of a workspace share them, also with [Claude](claude.md) and other assistants. How much each address takes at once stands on its page.

## Reports and addresses

In FrondSight, each of these has a page here, with its settings, every field and an example.
