# Live

Who is on the site at this moment, where they are and what they do. It updates every five seconds.

A page that is only being read sends nothing. So a visitor counts as there for five minutes after the last thing they did.

## The map

Each dot is a place, and a larger one is several people. The dot pulses when somebody there does something. On the map, the arrow keys go from place to place. **Globe** shows the same on a ball, which you turn with the mouse, a finger or the arrow keys. It turns by itself, and waits while you point at it. The lists below have every figure as well.

On the globe everybody has a face, and below it stands what they are doing: "Signed up", "Paid EUR 29" or another event when that is the last thing they did, and otherwise the page they are on. Places close to each other share one group, and come apart when you go nearer. Choose a face to follow that visitor, or a country to see only the people there. Where [single visits](visits.md) are switched off, there are only dots.

A visitor stands in the middle of their city or their region when more than 100,000 people live there, and otherwise in the middle of their country. Without [regions and cities](hosting.md#regions-and-cities) only the country is known.

## Who is here

One row for each visitor: the page they are on, where they came from, and how long they have been there. The names and faces are made up, because FrondSight does not know who anybody is. The same visitor keeps their name, and gets a new one the next day unless they [agreed to be recognised](tracking.md#returning-visitors). Whoever is signed in stands there with their account.

Choose somebody to see everything they did in this visit, and to follow along. Beside it stands how many visits they have made, as far as they were recognised.

## Latest events

The latest 40 events of the last 24 hours, from your website, your servers, a database and your payment company. On a busy site a signup is soon pushed out by the pages that others open, so **Signups** and **Payments** show these alone, and **Events** everything but pages. An event that you [hid](events.md#hide-one) is not listed.

With a [filter](filters.md) you see what these visitors did. What a server or the payment company told counts as well, by where the account came from. On a site with very many visits a filter looks at the latest of them only, and below the list stands how far back that is.

## Look at one part

Choose a page, a source, a country, a device or a browser, and everything on the page is about these visitors only. The choice stands in the address, so a link shows somebody else the same.

## The last eight hours

The strip below the map has one bar for every quarter of an hour. Choose one, drag along the strip, or press play to watch the day again. It shows how many people were there and where, and not who.

## A screen on the wall

**Full screen** is made for a screen that everybody in the room can read. It shows how many are there, what today has brought, and what happens as it happens: "Somebody from Sweden signed up". It never shows accounts, pages or made-up names. **Sound** plays a short tone for a signup and another for a payment that is not a renewal, and **Amounts** adds what was paid. Both are off until you switch them on, on that screen.

## Payments

What people pay comes from Stripe or another [payment provider](payments.md), which is asked for the newest ones once a minute while somebody looks at this page, and every 30 minutes otherwise. Above the latest events stands until when the payments are known: "Payments as of 14:02". With a webhook a payment is there within seconds.

## From outside

`get_live` and `get_live_history` give [Claude](claude.md) and your own code the same figures, with the same [filters](filters.md).
