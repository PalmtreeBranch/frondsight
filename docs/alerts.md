# Alerts and summaries

An alert writes to you when something happens on your site: somebody signs up, somebody pays, an account gets stuck, or the traffic jumps. A summary brings the numbers of a week or a month, and one of every morning if you like.

They come by mail, in Slack, Discord or Teams, on your phone, or to a program of yours. [Messages](messages.md) says how to set each of them up.

## Make an alert

Open **Alerts → New alert**. Say when it comes, what it says and where it goes. Beside it stands the message with the latest thing that really happened, and how often it would have come in the last 30 days. **Send a test** sends it once to the places you chose.

| When | What it looks at |
| --- | --- |
| Something happens | An event such as `signup_completed`, or a page such as `/pricing` or `/blog/*`. Every time, or once for each account. |
| Somebody pays | Every payment, only the first one of each customer, or refunds. From a certain amount on, if you like. |
| A trial or a subscription | A trial begins, ends in three days or becomes a customer, or somebody cancels. |
| Traffic jumps or stops | At least 50 visitors in an hour, and three times as many as usual on that weekday at that time. Or nobody for two hours in which at least ten always come. |
| Stuck on a step | An account did the first thing, and the next one did not follow in the time you give it. |
| Gone quiet | An account that was active has done nothing for some days. |
| An account is likely to pay | An account comes up to *Very likely*, the highest step. Offered when [this is switched on](score.md). |
| Fake visits arrive in a rush | Something sends made-up visits to the site, and the [spam protection](tracking.md#fake-visits-in-a-rush) went on by itself. |
| Something stopped working | A connection, a source of ad costs, a web address for messages or [a name of your own](own-domain.md) needs you. |

The first three can have up to five more conditions: the country is Sweden, the plan contains "pro", or a property of the event is at least 10. An amount in a currency that nobody knows a rate for cannot be held against yours, so it is always told.

Below a message about a payment stands **Open in Stripe**, or the name of whoever else took it. It leads to the customer over there, because FrondSight knows no names. Dodo Payments, Creem and guests of a shop have no page that can be linked to, so the number to look for stands there instead.

There are shorter ways too: **Tell me when this happens** stands on the page of each event and beside each step of a funnel, and fills the form in for you.

### When it comes

- What your website or your server sends arrives in a message within a minute.
- Payments and trials from Stripe and other providers are read every five minutes while an alert waits for them. On a hosted service, those from Paddle are read every 30 minutes.
- A message about something that happened more than 15 minutes ago says when it was. What is older than a day sends none, so a long history can be read or imported without a flood. A payment that a bank took back after a dispute sends none either when that took longer than a day, because it counts on the day on which the dispute began.
- A stuck account is reported once, and a quiet one each time it goes quiet again. Accounts that matched before you made the alert stand on its page and are not sent.
- Who is likely to pay is worked out at night. All accounts that came up in one night stand in one message, each with what speaks for it. An account is reported once.
- When a [connected database](database.md) has not been read for two hours, alerts about stuck and quiet accounts wait, because the missing step may have happened without FrondSight knowing. Trials that stand in that database wait too, and the message then says how long they really have left.

### Never a flood

The first message goes at once. Whatever follows within a minute becomes one message that says how many more there were. After 20 messages of one alert in an hour the rest is counted, and that number comes in one message when the hour is over. On a hosted service the alerts of a site send up to 200 messages a day, and those of a workspace up to 500 mails, where each person counts. The rest is counted there too, and comes in one message when the day is over. Alerts about the traffic, and those that say that something stopped working, never wait for that.

## Words of your own

Choose **Your own words** in the form and write a subject and a text. **Insert a field** puts in what is known about each message:

| Field | What it puts in |
| --- | --- |
| `{{event}}` | What happened. |
| `{{account}}` | The id of the account, or the name you show for it. FrondSight knows no names or mail addresses of people. |
| `{{amount}}`, `{{plan}}` | What was paid, with its currency, and for which plan. |
| `{{source}}`, `{{channel}}`, `{{medium}}`, `{{campaign}}`, `{{content}}`, `{{term}}` | Where the visit came from, by its link or the site it came from. |
| `{{country}}`, `{{region}}`, `{{city}}` | Where the visitor was. |
| `{{device}}`, `{{browser}}`, `{{os}}` | What it was opened with. |
| `{{page}}`, `{{first_visit}}` | The page it happened on, and the day of the first visit. |
| `{{time}}`, `{{site}}`, `{{link}}` | When it happened, the name of your site, and the address of the page behind the message. |
| `{{property:name}}` | A property of the event, by its name. |

What is not known is said in words, such as "an unknown country". A misspelt field is named before you save. When single visits are switched off for a site, a message about somebody who is not signed in only says what happened.

## Where it goes

An alert goes to all places that stand under **Settings → Notifications**, or to places of its own: single people, channels, phones or programs. Somebody who can no longer open the site gets nothing more about it.

## What was sent

**Alerts → Sent** lists every message of the last 90 days: what it said, where it went, whether it arrived, and why not. The words are kept for 30 days. **Send again** gives it one more try, and the list can be downloaded.

## Summaries

Switch them on under **Settings → Notifications**.

**Each week**, on Monday from 08:00 in the time zone of the site, and **each month**, on the first: the figures of the overview beside those of the week or month before, the best channels, pages and countries, recurring revenue, your first funnels, who is stuck, your notes, and one thing that is worth a look. When nothing has come in for four weeks, one last message says so. They come again by themselves with the next visit or event.

**Every morning**, for yourself: choose the hour, up to 20 sites, and mail or phone, under **Your account**. It holds the numbers of the last whole day beside the same weekday a week before.

## Stop them

Every mail of an alert or a summary ends with a link that stops them for that one address, without signing in. Everybody can also switch off what they get for themselves, in the same place as the mornings.

## From a program

A program changes alerts with [a key](api.md#get-a-key) that may change settings:

```bash
curl https://analytics.example.com/api/v1/changes/save_alert \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Large payments",
    "kind": "payment",
    "conditions": {"from": 500},
    "text": "{{account}} paid {{amount}}."
  }'
```

```json
{
  "id": "0b0f…",
  "added": true,
  "name": "Large payments",
  "rule": "Every payment from EUR 500",
  "enabled": true,
  "open": "https://analytics.example.com/shop/alerts/0b0f…"
}
```

The same name again changes that alert and adds no second one, and what you leave out stays as it was. With `"dry": true` everything is checked and nothing is done.

| Address | What it takes |
| --- | --- |
| `/api/v1/changes/save_alert` | `name`, `kind`, `conditions`, `subject`, `text`, `where`, `enabled`. With an `id` you can give the alert another name. |
| `/api/v1/changes/switch_alert` | `id` or `name`, and `on`. |
| `/api/v1/changes/delete_alert` | `id` or `name`. |
| `/api/v1/changes/save_weekly` | `week` and `month`, each `true` or `false`: whether the summaries come. |
| `/api/v1/changes/save_delivery` | `to`, a list of addresses that get the alerts and summaries of the site by mail. It takes the place of the list before. The key needs the right "Share and connect". On a service these are people who can open the site. |

The report `get_delivery` says who gets them, who else could, and whether the summaries come.

`where` is a list of people who can open the site, by their address, such as `["anna@example.com"]`. Without it an alert goes to all places of the site. Channels and web addresses are chosen in the app.

`conditions` depend on `kind`:

| `kind` | `conditions` |
| --- | --- |
| `event` | `{"event": {"event": "signup_completed"}}` or `{"event": {"page": "/pricing"}}`, and `"once": true` for once for each account |
| `payment` | `{"which": "all"}`, `"first"` or `"refund"`, and `"from": 100` |
| `trial` | `{"what": "begins"}`, `"ends"`, `"won"` or `"canceled"` |
| `traffic` | `{"jump": true, "stop": true}` |
| `stuck` | `{"after": "created", "until": {"event": "project_created"}, "hours": 72}`, where `after` can be an event or a page as well |
| `quiet` | `{"event": "any", "days": 14}`, or one event in place of `"any"` |
| `likely`, `shield`, `broken` | none |

The first three also take `only`, a list of up to five such as `{"field": "country", "op": "is", "value": "SE"}`. `field` is `country`, `source`, `device`, `page`, `plan`, `amount` or `property:` with a name behind it. `op` is `is`, `is_not`, `contains` or `at_least`.

What there is, and what was sent, comes with a key that may read customers and money:

```bash
curl -G https://analytics.example.com/api/v1/reports/get_sent_messages \
  -H "Authorization: Bearer $FRONDSIGHT_READ_KEY" \
  -d result=failed \
  -d from=2026-12-01
```

[Claude and other assistants](claude.md) can list your alerts and write one for you: "Tell me when somebody from Sweden pays more than 500." They cannot save it. You get an address where everything is filled in, and it begins when you press **Save alert**.
