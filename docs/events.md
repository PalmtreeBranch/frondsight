# Events

An event is something that somebody did: a signup, a file that was opened, a payment. They come [from your website](tracking.md#events), [your server](server.md), [your database](database.md) or a payment company. Page views are not among them.

## The page Events

The chart draws one line for each event. It begins with the five most common ones, and the boxes in front of the names below choose others, up to eight at a time. The choice stands in the address, so a link shows the same lines.

The list says for each event how often it came, how that compares with the period before, and how many visitors and accounts did it. Below those two stands their share:

- Of the visitors: of everybody who visited in the period, with the same filters.
- Of the accounts: of those that did anything in the period.

There is no share where fewer than 30 are there to compare with, because one person more or less would change it too much. An event that comes only from a payment company has no share of accounts either: a renewal says nothing about who was active.

A click on the head of a column sorts by it.

## Name, note and colour

`demo_booked` reads as "Demo booked" by itself. **Actions → Rename** on the page of an event gives it a name that suits you better, a note for the others and the colour of its line. An editor or an admin can do that. The name then stands in every list, chart, menu, funnel and alert, and in the messages that alerts send. On a page or a widget that you [share](sharing.md), people read it too. The note stays inside.

Your code goes on sending `demo_booked`, and nothing that uses the event has to change. If two events get the same name, both show their real one, so that nobody mixes them up. A site has room for names of 500 events.

## Hide one

**Actions → Hide** takes an event out of lists, menus, charts and suggestions. It is still counted, and funnels, alerts and filters that use it go on. **Show hidden** below the list brings it back.

## The page of an event

Besides how often it came and who did it, the page shows:

- **What it came with.** Every property with its five most common values, from the latest 20,000 events of the period.
- **Split by** one thing, such as a property, the channel or the country, with up to 1,000 values.
- **Visits** in which it happened, for events that belong to a visit.
- **Actions**: everybody who did it, the overview narrowed to those, what came after, a new funnel that begins with it, and the event as the main figure of the overview.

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
