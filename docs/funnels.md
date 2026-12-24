# Funnels

A funnel is a list of things that should happen in order, such as visit, signup, first project, first payment. It shows how many get from each one to the next, and who does not.

## Make one

**Funnels** suggests a few, made from the events you already have. Take one of them as it is, change it, or start from nothing.

- **Whom to count:** accounts, people, website visitors, or visitors who become accounts. The last one goes from a page on your website all the way to a payment.
- **Steps:** up to twelve events, payments or pages. [Pages](#pages-in-a-step) can be matched in five ways. Each event can be narrowed by its properties, such as `plan is pro` or `amount is more than 100`.
- **Time to finish:** from an hour to a year. Whoever still has time left is counted as on the way, not as lost.
- **Order:** the steps in this order, or in any order.

The numbers change while you edit, before you save. After each step you see what usually comes next in your data.

### Pages in a step

**Other pages like this…** below a page opens three fields.

| Its address | Finds |
| --- | --- |
| is `/pricing` | This page. `/pricing` and `/pricing/` are one page. |
| is not `/pricing` | Any other page. |
| contains `checkout` | `/checkout`, `/en/checkout/address`. |
| begins with `/docs` | `/docs`, `/docs/start`, and also `/docs-old`. |
| ends with `/thanks` | `/thanks`, `/order/thanks`. |

If your website has several hosts, the third field says on which of them the page should be. Leave it at **Any host**, and all of them count.

In the list of pages, `/blog/*` is every page under `/blog` and that page itself, and `/*` is any page.

### Payments

**Paid**, **Renewed** and **Refunded** stand for every payment of that kind, whichever company sent it. **Trial went on to pay** is a subscription that began to cost something once its trial was over.

Payments usually arrive from a payment provider and belong to an account, so somebody without an account cannot be seen to pay. A funnel of website visitors says so beside the step. **Follow visitors into the account they create** changes the funnel so that the payment is found.

### Something that should not happen

From the second step on, **Did not** counts those who did *not* do something: "Signed up", then "Did not invite anybody", then "Paid". Whoever does it before the next step is out. As the last step, it is reached when the time to finish is over, and until then people count as on the way. It works only while the order of the steps matters.

## Read one

Select a step to see who stopped there, when, and what they did instead. **Reached** shows everybody who came that far, and who of them went on. Below that you see where they came from: their channel, their country and the first page of their visit. Each list can be downloaded.

Visitors without an account have no name. Of them the list links to the visit in which they reached the step, if the site shows [single visits](visits.md).

**Revenue** beside a step is what those who reached it paid from then on, until their time to finish was over. Refunds are taken off. Above the funnel you see what that makes for each one who began. Without any payment in that time, both are left out.

Who reached which step is kept for five minutes when it took a second or longer to work out, so opening another step or a file is quick.

**What goes together with finishing** compares those who finished with those who stopped: what did the first group do early that the second did not? It takes at least ten of each. It shows what goes together, not what causes what, so treat it as a list of things to try.

You can also follow the funnel over time, and split it by channel or by anything you know about the account. With small numbers the page says so instead of drawing a conclusion.

## Order, and switching off

The first funnel in the list is the **main funnel**. The weekly message compares it with the week before, and its steps help to say [who is likely to pay](score.md). **Order** changes the order, with the mouse or the arrow keys.

**Switch off**, in the menu of a funnel, takes one that you do not need now out of the list, the pages of accounts and the weekly message. It keeps its steps and its place, and stands below the others until you switch it on.

## From outside

Claude and your own code can run a funnel, saved or not. With a [key that may change settings](api.md#get-a-key), your code also looks after the list, with four changes: `save_funnel`, `switch_funnel`, `order_funnels` and `delete_funnel`.

```bash
curl https://analytics.example.com/api/v1/changes/save_funnel \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{ "name": "Pricing to payment", "counts": "mixed", "steps": [{ "page": "/pricing" }, { "event": "signup_completed" }, { "event": "paid" }] }'
```

With `"id"` it changes a funnel that is there. With `"dry": true` it only says what it would save. Each step has an `event` or a `page`, and may say more:

| Field | What it does |
| --- | --- |
| `match` | How the page is compared: `is` this one, which is also what counts without it, `not` this one, `has` this text in it, or `ends` with it. |
| `host` | Only on this host, such as `app.example.com`. |
| `label` | What the step is called. |
| `filters` | What the event has to come with, as a list: `[{ "key": "plan", "op": "is", "value": "pro" }]`. `op` is `is`, `is_not`, `contains`, `gt`, `lt`, `exists` or `not_exists`. |
| `absent` | With `true` it is something that [should not happen](#something-that-should-not-happen). |

## Alerts

**Tell me when this happens** beside a step makes an alert about the accounts that stop there: they did the step before, and not this one within the time you give them. "No first project within 3 days of signing up." You see the message before you switch it on.

An alert can also tell you that somebody signed up or paid, that an account went quiet, or that the traffic jumps. [Alerts and summaries](alerts.md) has all of it.
