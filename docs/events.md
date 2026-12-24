# Events

Everything that happened besides page views: signups, exports, invitations, payments, whatever you send. **Events** lists what has arrived, so it is also the first place to look when you have just built something in.

What another tool calls a goal or a conversion is an event here. Choose one with **Count an event** on the overview, and every channel, page and country says how many did it.

## Where they come from

| Sent from | How |
| --- | --- |
| The browser | [One line of code or an attribute](tracking.md#events). |
| Your server | [Two lines of code](server.md), and no ad blocker can stop them. |
| Your database | [A table that you map](database.md), with its past. |
| Payment providers | By themselves, once [connected](payments.md). |
| An app on a phone | [The same messages](tracking.md#in-an-app-on-a-phone) that a page sends, or through your server. |

One event can arrive from several places. The tabs above the list show those from one of them.

Pick names that say what has happened, in the past tense and with underscores: `report_exported`, `team_member_invited`. Reports write them as words, "Report exported", and you can [give each a name of your own](#name-note-and-colour).

## The list

The chart draws one line for each event. It begins with the five most common ones, and the boxes in front of the names below choose others, up to eight at a time. The choice stands in the address, so a link shows the same lines.

For every event the list says how often it came in, how that has changed, how many visitors and accounts did it, and when it was last seen. Below the numbers of people stands their share:

- Of the visitors: of everybody who visited in the period, with the same filters.
- Of the accounts: of those that did anything in the period.

There is no share where fewer than 30 are there to compare with, because one person more or less would change it too much. An event that comes only from a payment company has no share of accounts either: a renewal says nothing about who was active.

A click on the head of a column sorts by it.

**Not in this period** has those that came in earlier and not once since. If one of them should still be coming, something broke on that day.

## One event

A click on an event shows it over time, as times, accounts, visitors or the money it brought. **Actions** leads to everybody who did it, to the overview with only those, to what people do before and after and to a funnel that begins with it, and makes it the main figure of the overview. You can also [be told](alerts.md) each time it happens.

**What it came with** has every property with its five most common values, from the latest 20,000 events of the period. The ids of a payment and of its customer are left out, because nearly every payment has its own. **Latest** shows them.

**In more detail** splits it by one of its properties, or by something else such as the channel or the country, with up to 1,000 values. `report_exported` with a `format` shows how many were PDF and how many CSV. For a property that is a number, such as an amount or a duration, it says what half of them stay below, the average, the smallest, the largest and the sum.

**Visits** lists the latest visits in which it happened, when that was, and how long after the start of the visit.

**Latest** shows the newest ones with their properties. Look there after a change to your code: the event stands in the list some seconds after it was sent.

## Name, note and colour

`demo_booked` reads as "Demo booked" by itself. **Actions → Rename** on the page of an event gives it a name that suits you better, a note for the others and the colour of its line. An editor or an admin can do that. The name then stands in every list, chart, menu, funnel and alert, and in the messages that alerts send. On a page or a widget that you [share](sharing.md), people read it too. The note stays inside.

Your code goes on sending `demo_booked`, and nothing that uses the event has to change. If two events get the same name, both show their real one, so that nobody mixes them up. A site has room for names of 500 events.

## Hide one

**Actions → Hide** takes an event out of lists, menus, charts and suggestions, out of the latest events on [Live](live.md) and out of what you [share](sharing.md). It is still counted, and funnels, alerts and filters that use it go on. **Show hidden** below the list brings it back.

## Delete one

**Actions → Delete** on the page of an event takes it out for good, between two days that you choose. It is for events that were only a test. An admin can do that, after writing the name of the event. Visits and accounts stay.

Page views go [together with their visits](tracking.md#remove-visits-that-were-counted). Payments, subscriptions and leads cannot be deleted here, and neither can what comes from your database or your payment provider, because it would come back.

## Which ones are worth sending

Five to ten are enough. Take the moments in which somebody gets something out of your product: the first project, the first real result, the first colleague invited, the payment. Clicks on buttons say little, and what cannot be read at a glance is not read at all.

What must never be in an event is a name, an address or anything a person has written. FrondSight drops [values that look personal](privacy.md), but the best filter is not to send them.

## From a program

Claude and your own code read events with [`list_events` and `get_event`](claude.md). The write key of the site, the one that begins with `fs_write_`, also names and hides them:

```bash
curl https://analytics.example.com/api/v1/changes/name_event \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "event": "demo_booked", "title": "Booked a demo", "note": "Sent when the form on /demo is saved", "color": "teal" }'
```

| Address | Takes |
| --- | --- |
| `/api/v1/changes/name_event` | `event`, and what changes: `title`, `note`, `color`. An empty text takes it away. The colour is one of `blue`, `orange`, `teal`, `yellow`, `pink`, `green`, `purple` and `red`. |
| `/api/v1/changes/hide_event` | `event`. With `"hidden": false` it comes back. |

With `"dry": true` everything is checked and nothing is done.
