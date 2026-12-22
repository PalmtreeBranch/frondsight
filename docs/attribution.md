# Where customers come from

Two pages answer this. **Sources** starts with visits: how many people a channel, campaign or link brought, how many of them signed up, how many paid, and how much. **Revenue** starts with payments and looks back at the visits before them.

## What it needs

1. [The script](tracking.md) on your website, which notes where each visit came from.
2. The account behind the visit. `identify` after sign-in is enough. If accounts are made on your server, [send the visit along](tracking.md#tie-a-signup-or-a-payment-to-its-visit).
3. The payments, from [Stripe](server.md#stripe), [your database](database.md) or an [event with an amount](server.md).

If your signup form already stores campaign tags in your own database, map those columns under `attribution`. Then accounts from before FrondSight have a source too.

## Channels

Every visit lands in one of these: Direct, Organic search, Paid search, Organic social, Paid social, AI assistants, Email, Referral, Partner or Other campaign.

Campaign tags count more than the referring site, because they say what you sent or paid for. Sign-in and payment pages that people pass through, such as Google sign-in, Stripe or BankID, are never the source of a visit. A visit ends after 30 minutes without activity. Clicking another campaign link starts a new one, so that click gets its credit.

For what only you know, such as a podcast you sponsor, add a rule under **Sources → Channel rules**: when the campaign source is `podcast-x`, count it as Podcast. Rules are tried from the top, and they sort earlier visits again too.

"Direct" means that the visitor's browser did not say. Links in emails, apps and PDFs often lose where they came from, so put tags on them. **Sources → Campaign links** builds such links. It keeps the ones you save, with what each of them brought.

## Which visit gets the credit

People rarely pay on their first visit. They read a post, come back through a search, and sign up from your newsletter. You choose who gets the credit:

| Way | Who gets it |
| --- | --- |
| First visit | The visit that introduced them. |
| Last visit | The last visit before they signed up or paid. |
| Last known source | The last visit that came from somewhere. Direct visits are skipped. |
| Equal shares | Every visit gets the same. |
| First and last most | 40% each to the first and the last. The ones between share the rest. |
| Recent visits most | A visit counts half as much for every week that passed after it. |

**Revenue** shows the same money under all six next to each other. A source that earns far more under First visit introduces people, and one that earns more under Last visit closes them. If a row hardly changes, you can trust it either way.

A renewal is credited to the visits that won the customer, not to the visit when somebody came back to use the product. For the same reason, direct visits after the signup are not counted as steps.

## What ads cost, and what came back

Add the cost under **Sources → Ad spend**. Drop in an export from Google Ads, Meta or a spreadsheet, or paste the rows. You see how they were understood before anything is saved. An amount for a whole month is spread over its days. Your own code can also [send it every day](server.md#ad-spend).

Sources and Revenue then show the cost per new paying customer and the return, for each channel, source and campaign. A cost finds its campaign by the name, so call it the same in the ad account and in `utm_campaign`. Capitals and spaces make no difference: "Spring Sale" and `spring-sale` are one campaign.

## Read the numbers right

- Without consent, a visitor is recognised for one day. Somebody who reads your blog on Monday and signs up on Thursday is two visitors, and only Thursday's visit is known. Ask for [consent](tracking.md#returning-visitors) if longer paths matter to you.
- Payments from accounts without a recorded visit stand in a row of their own. That is normal for customers from before the script was there.
- Payments that name no account count as later payments, and the page says how much that is.
- Only payments in the site's currency are added up. Others are listed below the table, not converted.
- Accounts that you leave out of reports, such as demos, are left out here as well.
