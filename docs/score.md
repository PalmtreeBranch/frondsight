# Who is likely to pay

FrondSight can say which accounts are likely to become customers. It learns that from your own site: what earlier accounts did before they paid for the first time, against what those did that never paid.

Switch it on under **Settings, "Who is likely to pay"**. The first steps are there after a few minutes. From then on it learns anew every night, by the clock of your site.

## What you see

Each account that never paid stands at one of five steps: *Unlikely*, *Less likely*, *Possible*, *Likely*, *Very likely*. The list of accounts has a column for it and can be sorted by it. On the page of an account stand up to three signs that count most, such as "Invited two people, as 71 of 100 who paid did and 12 of 100 others."

Below the list stands how good the steps are: "Tried on accounts it had not seen: of 40 it called very likely 22 paid within 30 days, of 300 it called unlikely 6." If they were no better than chance, no account gets a step, and the page says so.

An [alert](alerts.md) can tell you when an account comes up to *Very likely*.

With ten customers who came at least a year ago, the page of an account also says what it could bring in its first year. That is what a customer brought on average, times the share that paid at this step.

The same step stands beside the visits of the account on Visits and on Live, for members only and never on a shared page. Live also adds up what those who are here could bring in a year.

## Visitors without an account

Of a visitor who has not signed in, only the visit is known. So nobody gets a step there. FrondSight looks at what came of earlier visits like this one, from the same channel and with as many pages: "Of 1,000 visits with the channel Email and 4 pages or more, 42 led to a customer within 30 days. Of all visits 9." When that is clearly more than usual, the visit says *Likelier than usual* or, from four times on, *Much likelier than usual*. Otherwise it says nothing.

It learns this every night from the visits of 90 days, up to 30 days ago, and needs 1,000 of them and ten customers who had no account when their visit began. A group of visits counts from 100 visits and three that led to a customer. Nothing is stored about the visitor: the word is worked out when somebody looks.

## What it goes by

- On how many days an account was there, and on how many of the last seven.
- How many people it has, and how much it did in its first week.
- Whether it looked at your prices.
- The steps of your first funnel. If you know what matters, put it there.
- The channel it came by.

For accounts, that is. Never the country, the device, or the properties that you send along, because nobody should be rated by where they live.

## What it needs

30 customers and 60 accounts that did not pay, all of whom FrondSight saw begin 31 to 400 days ago. Customers who paid on the day they began do not count, because there was nothing to go by yet. The page says how many there are.

## What to keep in mind

- It shows what goes together with paying, not why. Making people do a thing because buyers do it need not make them buy.
- Where people are your accounts, it rates single people. Say so on your privacy page, and leave out who objects: on the page of the account, "Leave out of reports".
- Do not refuse or decide anything about a person by it.
- Whoever pays loses the step at once. Switching it off deletes all steps.
- Your assistant reads the same as `likely` in `list_accounts` and `get_account`, with the signs and the amount, and as `chance` in `get_visits` and `get_live`.
