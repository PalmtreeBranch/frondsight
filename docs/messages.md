# Messages

FrondSight writes when an alert finds something, and once a week with a summary. You choose where that goes under **Settings > Notifications**.

| Where | What you need |
| --- | --- |
| Mail | An address. On a server of your own, set `SMTP_URL` and `MAIL_FROM` first. |
| Slack | An Incoming Webhook. The first one goes in the field at the top, further channels in the list below it. |
| Discord | Channel settings, Integrations, Webhooks, Copy Webhook URL. |
| Microsoft Teams | The workflow "Post to a channel when a webhook request is received", and the address it shows. |
| Your own program | An address over https that takes JSON. |
| Phone or browser | A page served over https, and the switch on that device. |

Slack, Discord, Teams and your own programs get nothing before a test has arrived there. What does not arrive is tried again for a day, with longer and longer pauses. When nothing has arrived for five days, the address is switched off and you are told.

## Phones and browsers

Everybody switches this on for themselves, on the device that should get the messages: under **Your account** on a hosted service, under **Settings > Team** on a server of your own. On an iPhone or iPad, add FrondSight to the Home Screen first and open it from there.

A device gets the alerts of every site that sends you its alerts by mail. A message says which alert it is and how many accounts it found. It names none of them, because others can see the screen. With **Say less** it only says that there is something new.

## Your own program

Your address gets a `POST` with JSON:

```json
{
  "type": "alert.accounts",
  "timestamp": "2026-12-23T08:00:00.000Z",
  "data": {
    "alerts": [
      { "id": "0b0f…", "name": "Went quiet", "kind": "quiet", "accounts": [{ "id": "acme", "since": "2026-12-16T09:30:00.000Z" }] }
    ],
    "site": { "id": "shop", "name": "Shop" },
    "message": { "subject": "Went quiet: 1 account", "text": "…", "lines": [{ "text": "…", "url": "https://…" }] }
  }
}
```

| `type` | When it comes |
| --- | --- |
| `alert.accounts` | An alert found accounts that are stuck or went quiet. `alerts` names each alert with its accounts. |
| `summary.week` | On Monday morning, when the summary is on. |
| `message` | Something stopped working and needs you, such as a connection. |
| `hook.test` | Somebody pressed **Send a test**. |

New types can be added, so let your program ignore the ones it does not know. Answer with a status from 200 to 299 within ten seconds, and do the work after that. The same message can come twice. It then has the same `webhook-id`.

### Check that it comes from FrondSight

Every message is signed by the rules of [Standard Webhooks](https://www.standardwebhooks.com). You get the secret once, when you add the address. Libraries for most languages check it for you:

```js
import { Webhook } from "standardwebhooks";

const message = new Webhook(process.env.FRONDSIGHT_WEBHOOK_SECRET).verify(rawBody, request.headers);
```

`rawBody` has to be the text as it came, before anything reads it as JSON.

Lost the secret, or somebody else has seen it? **New secret** makes another one. For a day every message is signed with both, so you can change it over without a gap.
