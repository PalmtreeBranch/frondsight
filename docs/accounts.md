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

The list can be sorted by when somebody was last seen, by age, events or revenue, and by [how likely they are to pay](score.md). The search looks at the id, the properties and the channel, so "pro" finds everybody on that plan.

"Active days" counts the days of the last 30 on which an account did something. Three people who used your product on one day are one active day.

## One account

The page of an account puts everything about it in one place:

- **The way here:** the visits before the signup, with the channel and campaign of each, the leads, the signup and the first payment.
- **The timeline:** what it did, the newest first. Page views can be hidden.
- **Subscriptions and revenue:** what it pays a month, and all it has paid.
- **Funnels:** which ones it finished, and where it stands in the others.
- **Most used, and its people:** the events it has most often, and the ids of the users in it.

**Open in your app** leads to the same account in your own admin, once you have given the address.

## Leave one out

Your own team, demos and tests make numbers look better than they are. Open the account, and choose **Actions**, **Leave out of reports**. Its visits, events and payments no longer count anywhere, also not in the past. **Count in reports** takes it back.

When your database knows which ones they are, [one line there](database.md) leaves them out by themselves.

**Erase all data** in the same menu deletes an account with everything that is known about it. [Privacy](privacy.md) says what goes and what stays.
