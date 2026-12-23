# Funnels and alerts

A funnel is a list of things that should happen in order, such as visit, signup, first project, first payment. It shows how many get from each one to the next, and who does not.

## Make one

**Funnels** suggests a few, made from the events you already have. Take one of them as it is, change it, or start from nothing.

- **Whom to count:** accounts, people, website visitors, or visitors who become accounts. The last one goes from a page on your website all the way to a payment. Website visitors alone are known by their browser, so none of them reaches an event that your server or a payment provider sends.
- **Steps:** up to twelve events or pages. `/blog/*` is every page under it, and `/*` is any page. Each event can be narrowed by its properties, such as `plan is pro` or `amount is more than 100`.
- **Time to finish:** from an hour to a year. Whoever still has time left is counted as on the way, not as lost.
- **Order:** the steps in this order, or in any order.

The numbers change while you edit, before you save. After each step you see what usually comes next in your data.

## Read one

Select a step to see which accounts stopped there, when, and what they did instead. The list can be downloaded.

**What goes together with finishing** compares those who finished with those who stopped: what did the first group do early that the second did not? It takes at least ten of each. It shows what goes together, not what causes what, so treat it as a list of things to try.

You can also follow the funnel over time, and split it by channel or by anything you know about the account. With small numbers the page says so instead of drawing a conclusion.

## Alerts

There are two kinds:

- **Stuck:** something happened, and the next thing did not follow in time. "No first project within 3 days of signing up."
- **Quiet:** an account that was active has done nothing for some days.

**Tell me when this happens** on a funnel's step makes the first kind for you. Choose Slack or email under **Settings → Notifications**. A stuck account is reported once, and a quiet one each time it goes quiet again. Accounts that matched before you made the alert are listed on its page and not sent.

If a message does not get through, FrondSight tries again for a day. When a [connected database](database.md) has not been read for two hours, alerts wait, because the missing step may have happened without FrondSight knowing.

The weekly summary goes out on Mondays from 08:00 in your site's time zone: new and active accounts, visitors, leads and revenue with where most of them came from, what subscriptions bring in, your first funnels, and who is stuck right now.
