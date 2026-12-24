# Messages

FrondSight writes when an alert finds something, and with a summary of each week, month or morning. [Alerts and summaries](alerts.md) says what they are about. This page says where they can go. Choose the places of a site under **Settings → Notifications**. An alert can also have places of its own.

| Where | What you need |
| --- | --- |
| Mail | On a hosted service, the people of your workspace. On a server of your own any address, once `SMTP_URL` and `MAIL_FROM` are set. |
| Slack | An Incoming Webhook of the channel. |
| Discord | Channel settings, Integrations, Webhooks, Copy Webhook URL. |
| Microsoft Teams | The workflow "Post to a channel when a webhook request is received", and the address it shows. |
| Your own program | An address over https that takes JSON. |
| Phone or browser | A page served over https, and the switch on that device. |

An address for a chat or a program gets a test when you add it, and messages once that test has arrived. What does not arrive is tried again for a day, with longer and longer pauses. On a hosted service a workspace sends up to 2,000 messages a day to such addresses, tries included, and a tenth of that during a trial. What goes beyond it waits, and is tried again as well.

When nothing has arrived for five days, or the other side says that the address is gone, it is switched off, and the other places of the site hear of it. When there is no other place, the admins get a mail. The list under **Settings → Notifications** says why. Put it right, send a test, and turn it on again.

## Phones and browsers

Everybody switches this on for themselves, on the device that should get the messages: under **Your account** on a hosted service, under **Settings → Team** on a server of your own. On an iPhone or iPad, add FrondSight to the Home Screen first and open it from there.

A device gets the alerts of every site that sends you its alerts by mail, those that somebody sends to your phone, and your numbers of every morning if you choose so. A message says what happened, with the plan and the amount, but not to which account, because others can see the screen. With **Say less** it only says that there is something new.

## Your own program

Your address gets a `POST` with JSON:

```json
{
  "type": "alert.payment",
  "timestamp": "2026-12-23T14:05:12.000Z",
  "data": {
    "rule": { "id": "0b0f…", "name": "Every payment" },
    "event": "invoice_paid",
    "at": "2026-12-23T14:04:58.000Z",
    "account": "acct_1024",
    "amount": 49,
    "currency": "EUR",
    "plan": "growth",
    "payer": { "provider": "Stripe", "what": "customer", "id": "cus_QWERTY12345678", "page": "https://dashboard.stripe.com/customers/cus_QWERTY12345678" },
    "source": "google",
    "channel": "Paid search",
    "campaign": "spring-sale",
    "country": "SE",
    "device": "Desktop",
    "first_visit": "2026-12-02T09:12:40.000Z",
    "link": "https://analytics.example.com/shop/accounts/acct_1024",
    "site": { "id": "shop", "name": "Shop" },
    "message": { "subject": "New customer: EUR 49 from acct_1024", "text": "…", "lines": [], "url": "https://…" }
  }
}
```

`site` and `message` are always there. `message` holds the words that a chat gets. What is not known is left out.

`payer` is who paid, the way your payment provider knows them, because no names are stored here. `what` is `customer`, or `order` or `payment` where nobody can name a customer. `page` is their page over there. Dodo Payments and Creem have none that can be linked to, so look for `id` there.

| `type` | When it comes | What else is in `data` |
| --- | --- | --- |
| `alert.event` | Something happened that an alert is about. | `rule`, `event`, `at`, `account`, `user`, `amount`, `currency`, `plan`, `payer`, `source`, `channel`, `medium`, `campaign`, `content`, `term`, `country`, `device`, `browser`, `os`, `page`, `first_visit`, `properties`, `link` |
| `alert.payment` | Somebody paid. When money went back, `amount` is below zero. | The same. |
| `alert.trial` | A trial or a subscription changed. `amount` is what it brings in a month. | The same, and `until`, the day on which it ends. |
| `alert.traffic` | Many more visitors than usual, or none. | `rule`, `event` (`jump` or `silence`), `usual`, and `visitors`, `source`, `from_source`, `page` or `since` |
| `alert.accounts` | Accounts are stuck, went quiet or are likely to pay. | `alerts`, each with `id`, `name`, `kind` and `accounts`, which have `id` and `since` |
| `alert.broken` | Something stopped working. | `rule`, `event`, `lines` |
| `alert.held` | An alert had more than 20 messages in an hour. | `rule`, and `count`, how many more there were |
| `alert.counted` | What visitors did who are not signed in, once an hour, on a site where single visits are switched off. | `rule`, `count` |
| `summary.week`, `summary.month` | The summary of a site. | `period`, `currency`, `figures` (each with `now` and `before`), `best`, `recurring`, `advice`, `link` |
| `account.erased` | An account was erased, so you can erase it too. Tick it under **Change** first. | `account` |
| `message` | Something needs you although no alert is about it, such as a connection that ended. | |
| `hook.test` | Somebody pressed **Send a test** under **Settings → Notifications**. | |

A message that stands for several has `count`. What **Send a test** in the form of an alert and **Send last week's summary now** send has `"test": true`.

New types and fields can be added, so let your program ignore the ones it does not know. Answer with a status from 200 to 299 within ten seconds, and do the work after that. The same message can come twice. It then has the same `webhook-id`.

### Check that it comes from FrondSight

Every message is signed by the rules of [Standard Webhooks](https://www.standardwebhooks.com). You get the secret once, when you add the address. Libraries for most languages check it for you. With Node:

```js
import { Webhook } from "standardwebhooks";

const message = new Webhook(process.env.FRONDSIGHT_WEBHOOK_SECRET).verify(rawBody, request.headers);
```

Where the headers are a `Headers` object, as in Next.js, give it `Object.fromEntries(request.headers)`.

With Python:

```python
from standardwebhooks.webhooks import Webhook

message = Webhook(os.environ["FRONDSIGHT_WEBHOOK_SECRET"]).verify(raw_body, request.headers)
```

The body has to be the text as it came, before anything reads it as JSON.

Lost the secret, or somebody else has seen it? **Change → New secret** makes another one. For a day every message is signed with both, so you can change it over without a gap.
