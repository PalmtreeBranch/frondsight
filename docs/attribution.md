# Where customers come from

Four pages answer this. The **Overview** is the short answer: under the visitors of each day stands what they brought, and so it does next to every channel, page, country and device, all of it credited to the first visit. A click on a figure changes which one that is, such as revenue, new customers, leads, or an event of yours under **Goal**. **Settings → Site** says which one it begins with. **Sources** starts with visits: how many people a channel, campaign or link brought, how many of them signed up, how many paid, and how much. **Leads** starts with those who [asked for something](#leads) and shows what became of them. **Revenue** starts with payments and looks back at the visits before them. Its second tab does the same for what [subscriptions](#recurring-revenue) bring in every month.

## What it needs

1. [The script](tracking.md) on your website, which notes where each visit came from.
2. The account behind the visit. `identify` after sign-in is enough. If accounts are made on your server, [send the visit along](tracking.md#tie-a-signup-or-a-payment-to-its-visit).
3. The payments, from [your payment provider](payments.md), [your database](database.md) or an [event with an amount](server.md).

If your signup form already stores campaign tags in your own database, map those columns under `attribution`. Then accounts from before FrondSight have a source too.

## Channels

Every visit lands in one of these: Direct, Organic search, Paid search, Organic social, Paid social, Display, AI assistants, Email, Referral, Partner or Other campaign.

Campaign tags count more than the referring site, because they say what you sent or paid for. Sign-in and payment pages that people pass through, such as Google sign-in, Stripe or BankID, are never the source of a visit. A visit ends after 30 minutes without activity. Clicking another campaign link starts a new one, so that click gets its credit. A link inside your own site does not, [whatever tags it has](tracking.md#campaign-tags).

Ads count as paid without any tags. Google, Microsoft, TikTok, LinkedIn, X, Reddit, Snapchat and Yandex put a mark of their own on the links in their ads, and FrondSight reads which mark it is. Where an ad account is set to leave the mark out, only a tag helps. Google's ads on YouTube and on other websites carry the same mark as the ones in its search, so all of them count as Paid search. Facebook, Instagram and Pinterest mark ordinary posts as well. An ad there needs a tag that says it is one.

Display holds banners: links with the medium `display` or `banner`, and with `cpm` when the source is no search engine. When a social network showed them, they are Paid social.

Partner holds the links that others spread for you: those with the medium `partner` or `affiliate`, and those that say only [`?via=anna`](tracking.md#campaign-tags).

For what only you know, such as a podcast you sponsor, add a rule under **Sources → Channel rules**: when the campaign source is `podcast-x`, count it as Podcast. Rules are tried from the top, and they sort earlier visits again too.

"Direct" means that the visitor's browser did not say. Links in emails, apps and PDFs often lose where they came from, so put tags on them. **Sources → Campaign links** builds such links. It keeps the ones you save, with what each of them brought. Under X, LinkedIn and Reddit stands "Link for your next post", which opens the builder with the tags for that place.

## Read Sources

**Split by** chooses what the rows are:

| | |
| --- | --- |
| Channel | The ones above, and yours. |
| Service | The company behind it, such as X, Google or ChatGPT. It is one row, whichever address or tag a visit came with, and nobody counts twice. |
| Referring site, campaign source, medium, campaign, ad or link, search term | What a visit said about itself. |
| Whole link | The first page together with its campaign tags, so you see which of your links brought customers. The rest of an address is not kept. |
| Saved link | The links that you made under Campaign links. |
| First page, host, country, region, city, device, browser, system | Where the visit began, and with what. |

- A click on a name narrows the page to it, also on Leads and Revenue. From there you can split again, for example a service by its addresses.
- A click on a number under New accounts or New paying lists who that is, such as all customers of one partner. The list can be downloaded.
- Tick up to five rows, and a chart above the table shows them over time, in the column that the table is sorted by. For a share it shows the number behind it, such as new paying for "Paid".
- Every column sorts. When a share sorts, rows with fewer than 30 visitors come after the others, because one signup among three visitors says little.
- "Signed up" and "Paid" are shares of the visitors. They stay empty where more people signed up than came in the period, because then visits from before had a part in it.

**How complete it is** stands above the list: "We know the visit behind 41 of 46 new accounts." **Why not all?** says how many came directly and how many were never seen, and what helps. Each of those numbers opens its accounts. With a [connected database](database.md) the 46 are all accounts that you have there, also those that never met the script.

## Which campaign an ad belongs to

Google puts the number of the campaign on every ad, and TikTok its name on new ones. The others stay silent until you ask. Choose the kind of ad under **Sources → Campaign links**, and you get one line to paste into the ad account:

| Ads on | Where the line goes |
| --- | --- |
| Google | Admin, Account settings, Tracking template, Final URL suffix. Once for the whole account. The campaign is known without it. The line adds the ad and the keyword. |
| Microsoft | Final URL suffix, for the account or a campaign. |
| Facebook, Instagram | Tracking, URL parameters, in each ad. |
| LinkedIn | URL tracking parameters, for the account or a campaign. |
| TikTok | Nowhere, unless Auto-attach is switched off. Then in the address of the ad. |

The platform fills in the campaign at every click. Meta keeps the name that a campaign had when the ad was first published, also when you rename it later.

A campaign that is only known by its number is listed by that number. It gets the name it has in the ad account as soon as you bring in what it cost, with the column Campaign ID. You can also give it a name yourself, on the same page under Campaigns from ads. Visits and customers from before get the name too.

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

Costs of Google, Microsoft and Meta can come [by themselves](ads.md). Otherwise add them under **Sources → Ad spend**. Choose where it is from, and the page says which export to make there. Then choose the file, or paste rows from a spreadsheet. You see how they were understood before anything is saved. An amount for a whole month is spread over its days. Your own code can also [send it every day](server.md#ad-spend).

The same file can come in as often as you like. The same days and campaign replace what was there, so a file with the last thirty days every Monday works well. Costs that are saved for those days in another way, such as one sum for the month, are pointed out before both count.

Sources and Revenue then show the cost per new paying customer and the return, for each channel, source and campaign. Money and customers from before the first day with a cost of their channel stay out of both, because nobody knows what those ads cost. So bring in older costs too when you look at a long period. With the column Campaign ID in the export, a cost finds its campaign by the number, whatever it is called and however often it is renamed. Without it the name has to do, so call the campaign the same in the ad account and in `utm_campaign`. Capitals and spaces make no difference: "Spring Sale" and `spring-sale` are one campaign.

## Leads

Where somebody asks for a demo or picks up the phone before they sign up, visits and payments leave out the step in between. **Leads** shows it: who asked, from which campaign, how many signed up and how many pay, how long that took, and what one lead costs in ads. [Count them on the page](tracking.md#leads), [from your server](server.md#leads), or read them from [a table in your database](database.md#leads).

A lead turns into a customer once it is known which account it became, and that account pays. There are three ways to know it:

1. **The visit.** Whoever asks and signs up before leaving is one person, as long as the page [says who is signed in](tracking.md#say-who-is-signed-in).
2. **Your server.** It sends the id of the request once more, with the account. That works after weeks and on another computer. A [table with your requests](database.md#leads) does the same, if one of its columns says which account it became.
3. **You.** Somebody who calls and signs up next week leaves nothing that connects the two. Find the call under **Latest leads**, open **Manage**, and say which account it became. A test can be removed there.

How it is counted:

- Every lead counts one, shared over the visits before it in the way you choose. If its visit is not known, it takes the source your server sent along, and otherwise the source of its account.
- An account without a source takes the one of its lead. That is how a customer who called about an ad counts for that ad on the other pages too.
- An account with several leads is one customer, and the leads share it.
- Whoever already paid before asking counts as a lead, and not as a customer that the lead brought. The page says how many there were.
- What became of leads is counted up to today, also for a period that has passed. A lead from March that pays in May counts in March, so the last few weeks always look worse than they will in the end.
- A lead is also an event called `lead`, with its kind as a property. Funnels can start with it.

## Recurring revenue

**Revenue → Recurring revenue** adds up what every subscription is worth a month. It needs one of your [payment providers](payments.md), the [table where you keep your subscriptions](database.md#subscriptions), or both. Your server can also [send them](payments.md#subscriptions). A yearly plan counts for a twelfth of its price. Between the start and the end of a period, every change has a name:

| | |
| --- | --- |
| New | Pays for a subscription for the first time. |
| Came back | Had left, and pays again. |
| Upgraded, downgraded | Pays more or less than the day before, whatever the reason: another plan, more seats, a discount that ended. |
| Lost | Pays nothing any more. |

This is counted per account and not per subscription, so somebody who cancels one plan and takes another has not left.

Split it by plan, by what you know about the account, such as who sold it, or by where the customer came from. For a source, the credit goes to the visits that won the customer, the same as for payments. That shows which campaigns bring customers who stay. **Sources** has the short version: what the new customers of each source are worth a month.

- An account becomes a customer with its first payment, or on the day a subscription starts to cost something, whichever is earlier.
- Trials and free plans count as nothing until somebody pays. The trials that end next, the subscriptions that will end and the payments that are late stand under **What comes next**.
- A payment provider calls a subscription active before the first payment after the trial went through. FrondSight waits for that payment. When nothing is said about it for a day, the subscription counts all the same.
- A customer who is late with a payment still counts, until the subscription ends. Somebody whose first payment after a trial failed is no customer yet.
- "Lost per month" compares those who left with those who could have, so a short period and a long one give numbers of the same kind. It stays empty where only a few pay.
- "Value of an account" is what one pays on average before leaving, at the pace of the period: what it pays a month, divided by the share that leaves in one. For a source or a plan it needs ten customers in the row and five who left. Below that the page says "Too few to tell".
- If you make subscriptions for tests or take back mistakes, the page asks whether to leave out those that ended within two weeks. **Settings → Site** has other limits.

## Counted twice?

One payment can reach FrondSight in two ways: from your own server or database, and from Stripe or another provider that is connected. Then both count, and revenue is too high.

FrondSight looks for this once a day, through the last 90 days. Two payments are one when the number of the payment is the same, when the same account paid the same amount within a day, or when the same amounts come at the same moments far more often than chance would have it. **Settings → Payments** then says how many there are, shows the newest side by side, and by how much revenue is too high. Nothing changes by itself. You say what it is:

- **Count only Stripe's from now on.** What your server sends and your database holds still arrives, with everything but its amount. Tick the box to take the amounts off the payments that are here already. A payment that Stripe does not know, such as a bank transfer, is not counted from then on either. The page says how many of those there are.
- **They are different payments.** Both go on counting, and these are not brought up again.

**Count both again** puts every amount back as it was. It is simpler not to send an amount in the first place: leave `revenue` out of [what your server sends](server.md) as soon as a provider is connected.

## Read the numbers right

- Without consent, a visitor is recognised for one day. Somebody who reads your blog on Monday and signs up on Thursday is two visitors, and only Thursday's visit is known. Ask for [consent](tracking.md#returning-visitors) if longer paths matter to you.
- Within that day, an account gets the source of the first visit from the same browser and network. Two people with the same browser behind one address can be taken for one, so one may get the credit of the other. The page of the account says so. Once two of them signed in on the same day, each account keeps the visit in which that happened. A day begins and ends at midnight UTC.
- A yes takes along the visit in which it is given, and none before it. An ad of the morning gets no credit for the signup of the afternoon when the yes came in between.
- After a yes, a browser keeps the id for each host by itself. Where the website and the app have hosts of their own, [name both](tracking.md#one-visitor-on-several-domains), or the ad that brought somebody to the one gets no credit for the signup on the other.
- What was done by people without a recorded visit stands in a row of its own, "No known visit". That is normal for customers from before the script was there. The question mark beside it says what else can be behind it.
- Whoever pays is a customer, also without an account in your product: under the number that your payment provider gave them. Payments without any customer count as [other payments](revenue.md#new-renewals-and-refunds), unless the provider says what they were for, and the page says how much that is.
- Payments in another currency are [converted](payments.md#several-currencies). Where they are not, the page says how much is missing.
- Accounts that you leave out of reports, such as demos, are left out here as well.
