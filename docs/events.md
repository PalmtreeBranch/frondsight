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

One event can arrive from several places. The tabs above the list show those from one of them.

An app on a phone tells your server what happened, and the server sends the event. There is no kit for iOS, Android, React Native or Flutter.

Pick names that say what has happened, in the past tense and with underscores: `report_exported`, `team_member_invited`. Reports write them as words, "Report exported".

## The list

For every event it says how often it came in, how that has changed, how many accounts and visitors did it, and when it was last seen.

**Not in this period** has those that came in earlier and not once since. If one of them should still be coming, something broke on that day.

## One event

A click on an event shows it over time, as times, accounts, visitors or the money it brought. From there you can see what people do next, make a funnel that begins with it, or [be told](alerts.md) each time it happens.

**In more detail** splits it by one of its properties. `report_exported` with a `format` shows how many were PDF and how many CSV. For a property that is a number, such as an amount or a duration, it says what half of them stay below, the average, the smallest, the largest and the sum.

**Latest** shows the newest ones with their properties. Look there after a change to your code: the event stands in the list some seconds after it was sent.

## Which ones are worth sending

Five to ten are enough. Take the moments in which somebody gets something out of your product: the first project, the first real result, the first colleague invited, the payment. Clicks on buttons say little, and what cannot be read at a glance is not read at all.

What must never be in an event is a name, an address or anything a person has written. FrondSight drops [values that look personal](privacy.md), but the best filter is not to send them.
