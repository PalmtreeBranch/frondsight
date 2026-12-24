# Accounts

Who uses your product, how much, and who has stopped. An account is whatever pays you: a company, a team, a shop, a person. If you call it something else, write that word under **Settings → Site**, and the page is called by it.

## Where they come from

An account is there as soon as one of these names it:

- the page, when it [says who is signed in](tracking.md#say-who-is-signed-in),
- your server, with [an event that has an account id](server.md),
- [your own database](database.md), which also knows those from before FrondSight.

Where people do not share accounts, a user id alone is enough: [each user is an account](server.md#accounts-and-users) then.

An account is an id of yours, and never a name. Two settings under **Settings → Site** make a list of ids easier to read. One shows a property beside each id, such as the plan. The other links every account to its page in your own admin.

## The list

| Tab | Who stands there |
| --- | --- |
| Active | Seen in the last 7 days. |
| Quiet | Seen in the last 30 days, but not in the last 7. |
| Gone | Not seen for 30 days or more. |
| Excluded | Left out of every report. |

The list can be sorted by when somebody was last seen, by age, events or revenue, and by [how likely they are to pay](score.md). The search looks at the id, the properties and the channel, so "pro" finds everybody on that plan. It also looks at the ids and properties of the users in an account, and says which one it found.

**Who pays** narrows the list and shows the dates that matter:

| Choice | Who stands there |
| --- | --- |
| Customers | Paid at some time, also when they have cancelled since. With the first payment, and how long it took from the first visit. |
| Subscribed | Pay for a subscription now, in the currency of the site. |
| On trial | Try a subscription and have not cancelled it. The next to end stands first. |
| Cancelled | Have ended or cancelled every subscription that they paid for. The last to cancel stands first. |

**New in a period** lists who signed up or paid for the first time in it. **Download** holds all of it as a file.

"Active days" counts the days of the last 30 on which an account did something. Three people who used your product on one day are one active day.

## One account

The page of an account puts everything about it in one place:

- **The last 26 weeks:** one square for each day, darker with more use, with the signup and the payments marked. Click a day to see only that one. On a keyboard the arrow keys go from day to day.
- **How long it took:** days and visits from the first visit to the signup and to the first payment. Without [consent](tracking.md#returning-visitors) the first visit that is known is the one on the day of the signup, so the real time is longer rather than shorter.
- **The way here:** the visits before the signup, with the channel and campaign of each, the leads, the signup and the first payment.
- **The timeline:** what it did, visit by visit, from the latest or from the first on. Page views can be hidden. What your server, a database or a payment provider told of while somebody was there stands in that visit. **Copy as text** gives the latest 2,000 steps as Markdown.
- **Subscriptions and revenue:** what it pays a month, and all it has paid.
- **Funnels:** which ones it finished, and where it stands in the others.
- **Most used, and its users:** the events it has most often, and the people in it, with what you send as [`userProps`](server.md#accounts-and-users). Click one to see only what that person did.

**Open in your app** leads to the same account in your own admin, once you have given the address. **Open in Stripe**, or in whatever else takes the payments, leads to [whoever paid](payments.md#see-who-paid), and so does each payment in the timeline.

## Leave one out

Your own team, demos and tests make numbers look better than they are. Open the account, and choose **Actions**, **Leave out of reports**. Its visits, events and payments no longer count anywhere, also not in the past. **Count in reports** takes it back.

When your database knows which ones they are, [one line there](database.md) leaves them out by themselves.

**Erase all data** in the same menu deletes an account with everything that is known about it. [Privacy](privacy.md) says what goes and what stays.
