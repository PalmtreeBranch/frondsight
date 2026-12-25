# The API

A program can ask for every report that you see in FrondSight, and send it what your server knows. Both work over HTTP, with JSON and a key.

In FrondSight, [each report and each address](#reports-and-addresses) has a page of its own below this chapter. Programs find the same at `https://analytics.example.com/api/v1/openapi.json` and need no key for it.

## Get a key

Everybody makes keys for themselves, under **Settings → API and assistants**. Give it a name, tick what it may do and which sites it opens, and say when it ends, if it should. These sets are ready:

| Set | What it can do |
| --- | --- |
| Read | Asks for reports: sums, single visits, customers and money. |
| Server | Sends events, leads, costs, notes and visits of bots, and erases a person. |
| Plugin | Sends events and visits of bots, and nothing else. For a plugin or a service of somebody else. |
| Costs only, Notes only, Bots only | Sends that one thing. |
| Everything | All that a key can do. |

**Choose yourself** ticks each right by itself. "Change settings" is for [sites](#sites-and-keys-from-a-program), [alerts](alerts.md#from-a-program), [segments](filters.md#segments), [funnels](funnels.md#from-outside) and the [names of events](events.md#from-a-program). "Share and connect" is for [shared pages and who gets the mails](sharing.md#from-a-program). "Manage people" is for [viewers and editors](people.md#from-a-program), and only an admin can give it. Keys from before it existed do not have it, also those with "Everything". **Change** gives it to them.

The key is shown once, so copy it into the settings of your program. It never belongs in a page, an app or a repository. A key that only reads one site begins with `fs_read_`, one that does more there with `fs_write_`, and one that opens several sites with `fs_token_`. Older keys go on as they did.

A key does no more than [whoever made it](people.md#change-or-remove-somebody) may do at that moment. So make it with the account of somebody who stays.

**Change** gives it other rights, sites or another end, and the secret stays. **Renew** gives it a new secret. The old one can go on for a day or a week, so that nothing stands still in between. **Revoke** ends it at once, together with the keys that were made with it. A change leaves those as they are. The list says when each was last used and how often.

### Several sites

A key that opens several sites wants to know which one you mean. Add `site` with its id or its domain to any address:

```bash
curl "https://analytics.example.com/api/v1/reports/get_overview?site=example.com" \
  -H "Authorization: Bearer $FRONDSIGHT_READ_KEY"
```

Without it the answer is 400, and `known` lists the sites that the key opens.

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

A setting that a report does not know is an error, and so is a value that makes no sense. The error says what would.

**The period.** `range` is `30m`, `24h`, `today`, `yesterday`, `7d`, `30d`, `90d`, `3m`, `6m`, `12m`, `week`, `month`, `year` or `all`. For any other period, give `from` and `to`, as days such as `2026-12-01` or as moments with their time zone such as `2026-12-01T09:00:00Z`. A last day counts whole, and a last moment is where the period is over. A day that does not exist, such as `2026-02-31`, is an error. Without either it is the last 30 days. A report with figures from before compares with the period right before, with `versus=year` with the same days a year earlier, and with `versus=none` with nothing. `per` cuts a series into `minute` (up to three hours), `hour` (up to two weeks), `day`, `week` or `month`.

**The time zone.** Days begin and end where your site is. For one question they can begin somewhere else, with `timezone=America/New_York`. `period` in the answer says which time zone it was.

### Filters

`filter.<name>` narrows a report about visitors, accounts or money, for example `filter.channel=Email`. Several filters have to fit all at once. Written twice, one takes either value. [What each of them asks](filters.md#what-a-filter-asks) is the same as on the pages. To find one quickly, set it in FrondSight and read it off the address.

- The names are `channel`, `service`, `referrer`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `entry`, `exit`, `host`, `country`, `region`, `city`, `device`, `browser`, `os`, `page`, `event`, `reached` and `visits`. A property of your accounts is `account:` with its name, as in `filter.account:plan=Pro`.
- `filter.channel.not` leaves a value out, `filter.page.has` looks for a part of the text and `filter.page.hasnt` for none of it. `filter.visits.least=2` is everybody who came at least twice, and `filter.visits.most` is the other way round.
- Capital letters do not matter in the names of channels, countries, devices, browsers and systems. A country is written `SE` or `Sweden`, a page `/pricing` or as its whole address, a region `SE:Stockholm` and a city `US:Illinois:Springfield`. A region or a city by its name alone is every place that is called that. `(none)` is what has no value, and `/blog/*` every page below `/blog`.
- `reached` takes the name of an event, or `signed_up`, `lead`, `paid`, `renewed`, `refunded`, `trial_started`, `trial_converted`, `subscription_started`, `subscription_resumed`, `subscription_upgraded`, `subscription_downgraded`, `subscription_canceled`, `subscription_ended` or `subscription_kept`.

`segment` takes the name or the id of a [segment](filters.md#segments), as in `segment=Nordics`. Filters beside it narrow further, and the answer says which segment it was.

A filter that is not there, that a report cannot follow, or that is written without `filter.` is refused with the reason.

### Fewer fields and more rows

`fields` keeps only the fields that you name in each row, and `limit` says how many rows come, up to 1,000. For `get_visits` it is up to 250.

```bash
curl "https://analytics.example.com/api/v1/reports/get_breakdown?by=page&limit=200&fields=value,visitors" \
  -H "Authorization: Bearer $FRONDSIGHT_READ_KEY"
```

`more` is `true` in an answer whose list was cut. A list of single things, such as visits, leads and messages that were sent, has `next` instead. Send it as `after` to go on where the answer ended, until it is `null`. Accounts have pages: `page=2` brings the next ones.

## Read an answer

- A key that may only read sums gets reports without customers, money and single visits. `leftOut` names the fields that are missing and the right that they need.
- Amounts are whole units of the `currency` in the answer, so 49 is 49 euros and not 49 cents.
- Shares go from 0 to 1. Where a name ends in `Percent`, they go to 100.
- Moments are written in UTC, such as `2026-12-01T09:30:00.000Z`. The days and hours of a series are those of your site, in its time zone, and have no `Z`.
- `null` means that nobody knows. 0 means that it was counted, and there was none.
- Long lists stop somewhere. [`more` and `next`](#fewer-fields-and-more-rows) say so.
- New fields can join an answer at any time. Read the ones you know and pass over the others.

Some fields say that a number is not what it seems. They are only there when they have something to say, or they are `true` then:

| Field | What it says |
| --- | --- |
| `gap` | From which days [a service](server.md#on-a-service) turned something away, because the month was full, for example. |
| `sorting` | Older visits are still being sorted by new channel rules. Ask again later. |
| `truncated` | The period held more than one question reads, so the figures are too low. Ask for a shorter one. |
| `small`, `thin` | Too few people to say anything in percent. Quote the counts. |
| `totals` | Days that were read from [totals by day](reports.md#long-periods-and-old-days). Visitors are counted by day there. |
| `daysLeftOut` | Days whose visits are deleted, when they have no totals or those cannot answer. Their visitors are missing, and `since` is the first day after them. |
| `notPlaced` | How many visitors in totals nobody can say of whether your filters fit: on a day with fewer than ten visitors the country and the device are not kept, and small pages and sources have no row of their own. The numbers can be off by that many. |
| `visitsSince` | The period begins before the first visit that is still kept. |
| `estimated` | A part is worked out from sums of whole months. |
| `waits` | This alert cannot be trusted right now, and why. |
| `nothingFits` | Nothing matches your filters, and which of them is in the way. So `Organic` in place of `Organic search` is not taken for a channel without visitors. |
| `notKnown` | Of how many accounts or events nobody knows what a filter asks, so that they are left out. |
| `filtersEstimated` | You filter by a region or a city, and those are worked out from the network of a visitor. |
| `notListed` | Single people are not listed, because a filter leads to a place where few people live. The list itself is `null` then. |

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

Payments that no provider tells of go to `/api/v1/payments`, see [From your own server](payments.md#from-your-own-server). `DELETE` at the same address [takes them out](payments.md#take-payments-out).

## Sites and keys from a program

These are for a program that sets up a site for each of its customers. `create_site` adds one and answers with its tag. It wants a key that opens every site and may change settings:

```bash
curl https://analytics.example.com/api/v1/changes/create_site \
  -H "Authorization: Bearer $FRONDSIGHT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Acme","domains":["example.com"],"timezone":"Europe/Stockholm","currency":"EUR"}'
```

A script can run twice: when a site of yours has the domain already, the answer is 409 with `taken`, and `known` has its id. With `"dry": true` everything is checked and nothing is done. That works for every change.

| To do this | Ask |
| --- | --- |
| See what a key may do | `whoami`, with any key |
| List your sites, each with its tag | `GET /api/v1/sites`, the same as `list_sites` |
| Rename a site, give it other domains, count it in another currency or switch on that others are converted | `change_site` |
| Delete a site | `delete_site`, with its name in `confirm` |
| Let the script load from a name of your own | `add_name` and `remove_name` |
| Connect a payment provider and look after it | [`connect_payments`](payments.md#from-a-program) and three more |
| Look after keys | `list_keys`, `create_key`, `change_key`, `renew_key` and `delete_key` |
| Look after the people of a workspace | [`list_people`, `invite_person`](people.md#from-a-program) and three more |
| Share a page with people without an account | [`make_share`](sharing.md#from-a-program) and three more |
| Choose who gets alerts and summaries | [`get_delivery` and `save_delivery`](alerts.md#from-a-program) |

A key makes no key that may do more than itself, opens other sites or lasts longer. It changes and renews only what was made with it, and it can end any key that does no more than itself. So when it leaks, revoke it, and nothing that it gave out opens any more.

`GET /api/v1/reports` and `GET /api/v1/changes` list everything there is, with the settings of each, `open` says whether your key may do it, and `scope` whether it is about one site or about the workspace, where no site is named. [The program for the terminal](terminal.md) makes its commands from these two lists.

## Raw rows every night

For a warehouse of your own, take the rows and not the reports. The key needs the right "Take raw rows", which only an admin can give.

| Address | One row for each |
| --- | --- |
| `/api/v1/export/visits` | Visit, with its source, its first and last page, and where it came from. |
| `/api/v1/export/events` | Page view and event, with its properties. |
| `/api/v1/export/payments` | Payment and refund. |
| `/api/v1/export/leads` | Lead, with what became of it. |
| `/api/v1/export/accounts` | Account, with its properties and its first source. |
| `/api/v1/export/subscriptions` | Subscription, with what it brings in a month. |

`from` and `to` are days, both included. Accounts and subscriptions always come whole and take neither. The answer has one JSON object in a line, at most 5,000 of them. When there are more, the header `x-after` says where to go on: send it as `after`. It is missing on the last page.

The file that tells Google Ads or Microsoft Advertising which clicks on ads became customers has an address of its own, [`/api/v1/export/conversions`](ads.md#which-clicks-became-customers).

Save this as `rows.mjs` and run it every night with `node rows.mjs`:

```js
import { appendFile, writeFile } from "node:fs/promises";

const week = 7 * 24 * 60 * 60 * 1000;
const from = new Date(Date.now() - week).toISOString().slice(0, 10);
const headers = {
  Authorization: `Bearer ${process.env.FRONDSIGHT_ROWS_KEY}`,
};
const byDay = ["visits", "events", "payments", "leads"];
for (const table of [...byDay, "accounts", "subscriptions"]) {
  await writeFile(`${table}.jsonl`, "");
  let after;
  while (after !== null) {
    const url = new URL(
      `https://analytics.example.com/api/v1/export/${table}`,
    );
    if (byDay.includes(table)) url.searchParams.set("from", from);
    if (after) url.searchParams.set("after", after);
    const response = await fetch(url, { headers });
    if ([429, 503].includes(response.status)) {
      const seconds = Number(response.headers.get("retry-after") ?? 10);
      await new Promise(done => setTimeout(done, seconds * 1000));
      continue;
    }
    const text = await response.text();
    if (!response.ok) throw new Error(text);
    await appendFile(`${table}.jsonl`, text);
    after = response.headers.get("x-after");
  }
}
```

It takes the last seven days again every night, because a visit goes on and an event can arrive late. In your warehouse, replace the rows that have the same `id`. Take everything once more, without `from`, after you connected a payment provider or a database, because those fill in what was before.

One request at a time runs for a workspace, beside the files that somebody downloads. Rows never say where on the map a visitor was, which ad was clicked, or a town or region where fewer than 100,000 people live. Erase somebody in FrondSight, and [erase them in your copy too](privacy.md).

## When something goes wrong

An answer that is an error has `error`, a sentence that says what is wrong and mostly what would be right. `code` says the same in one word, for a program. `field` names the setting that was wrong, and `known` lists what could stand there.

```json
{
  "error": "There is no setting called \"limitt\". Did you mean \"limit\"?",
  "code": "unknown_argument", "field": "limitt"
}
```

Nothing is guessed. A setting that is misspelt, empty, written twice or of the wrong kind is refused, because the numbers would be right for another question than yours. Addresses that you [send data](#send-data) to are kinder: fields they do not know are passed over.

| Status | What it means |
| --- | --- |
| 400 | A setting or a field is wrong: `unknown_argument`, `twice`, `missing`, `wrong_value`, `not_json`. Or the key opens several sites and none was named: `which_site`. Or the question takes longer than a report may, so ask for a shorter period: `too_slow`. When you sent a list and nothing of it could be stored, `errors` has a line for each entry that was wrong. |
| 401 | There is no key, or it opens nothing: it was revoked, it has ended, or whoever made it is gone. `no_key`. |
| 402 | A service answers this when a plan has ended or a month is full. `locked`. |
| 403 | The key is good, but not for this: `no_right`, and `error` says which right it needs. Or whoever made it [may not do this any more](people.md#change-or-remove-somebody). `full`: there are as many as there can be. `switched_off`: the site does not keep what you ask for, or nobody has opened it to programs. |
| 404 | There is no report of that name, `unknown_name`. The key opens no such site, `unknown_site`. Or there is nothing under the id, the name or the address that you gave, `not_found`. The answer lists what there is. |
| 409 | Something else has that name or address already. `taken`. |
| 413 | The body is too large. Send it in parts. `too_large`. |
| 429 | Too many requests, `too_many`, or questions that took too long together, `too_much_work`. Wait for the seconds in the header `retry-after`. |
| 500 | Something broke in FrondSight. Try the same again later. `our_fault`. |
| 503 | FrondSight is busy. Ask again after the seconds in `retry-after`. `busy`. |

When a list arrives with a few wrong entries, the answer is 200. The others are stored, and `errors` says which ones were wrong.

## How often you may ask

An own install answers 120 questions a minute for each key. On a service it is 60 for each key, and 120 for all keys of a workspace together, with [Claude](claude.md) and other assistants among them. The questions of a workspace may also keep the database busy for 20 seconds in a minute. Most take a few hundredths of one.

Every answer of a report or a change says where you stand, for whichever of these limits is nearer:

| Header | What it says |
| --- | --- |
| `ratelimit-limit` | How many requests you have in a minute. |
| `ratelimit-remaining` | How many of them are left. |
| `ratelimit-reset` | In how many seconds all of them are back. |
| `retry-after` | Only with 429 and 503: how many seconds to wait. |

Requests come back one by one and not all at once, so a program that asks once a second never meets a limit. Addresses that take data have limits of their own, which stand on their pages.

## Reports and addresses

In FrondSight, each of these has a page here, with its settings, every field and an example.
