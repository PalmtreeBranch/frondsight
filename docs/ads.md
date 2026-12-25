# What ads cost

**Sources → Ad spend** brings in what you pay for ads. It then stands beside what the ads brought: the visits, the new customers, the revenue and the return. Costs come in by themselves, from a file, by hand, or from a program of yours. The same day and campaign again replaces the amount, so nothing counts twice when you bring it in once more.

| Where | How |
| --- | --- |
| Google Ads | A script in your ad account sends the costs every day |
| Microsoft Advertising | The same |
| Meta (Facebook and Instagram) | FrondSight reads them every night, with a token that you make |
| LinkedIn, TikTok, Reddit, X and others | A file, or your own program |

None of the three has been tried with a real ad account yet. They were built after the pages of Google, Microsoft and Meta and tried against stand-ins. Compare the totals after the first night, and [write to us](https://github.com/PalmtreeBranch/frondsight/issues) if they differ.

## The line for your ads

A cost and a visit meet when both have the same campaign. For that, the addresses of your ads need tags. **Sources → Campaign links** has the line for each platform, ready to be copied, and says where it goes. Without it, visits from ads on Facebook and Instagram count as Organic social.

When your costs and your visits call the same thing by two names, the page offers to join them. Nothing is joined before you say so, and it can be undone.

## Google Ads and Microsoft Advertising

1. Click **Set up**, and **Make the script**. It has a key in it that can send costs for this site and do nothing else.
2. Follow the steps on the page. You paste the script into your ad account, let it run once, and set it to run daily.

It sends the last 30 days each time, because both correct their numbers for some days. For older days, put the first one into `FIRST_DAY`, run the script once, and empty it again. For a manager account, write the accounts into `ACCOUNTS`. For an account in another currency than your site, either let the site [count other currencies as well](payments.md#several-currencies), or say in `RATES` what one unit is worth.

The key is shown only once. If you lose the script, make a new one, and delete the old key under **Settings → API and assistants**.

## Meta

Meta gives costs to a token that you make yourself, in an app of your own. That needs no review by Meta, because the app reads nothing but your account. The page lists the steps. The token is stored encrypted, and it can only read.

A token can often see more than one ad account. Whoever connected it chooses which of them are read, or an editor or an admin who is in for all sites. Others see only those that are read.

All campaigns of these accounts count, also new ones. To count only some, for example when an account runs ads for several products, choose **Only those that I tick** under **Campaigns** and tick them, once the first costs are here. What the others cost is then taken away on earlier days as well, and so is what belongs to no campaign. A new campaign counts once you tick it. Choose **All campaigns** again, and FrondSight reads everything once more.

It does not read how many people an ad reached. Meta counts them for each day, and somebody who saw it on two days would count twice in a week. Nor does it read what Meta says an ad earned, because Sources shows that from your own payments.

FrondSight reads in the night after each day, and the last 28 days again, with what each campaign cost, how often it was shown, and how often it was clicked. When the campaigns add up to less than the whole account, the rest stands as a cost without a campaign, and the page says how much it is.

Not every business has system users at Meta. If yours has none, bring in a file.

## A file

Choose the file that you downloaded at the platform. FrondSight knows the exports of Google, Microsoft, Meta, LinkedIn, TikTok, Reddit and X by their columns, and shows what it understood before anything is saved. For a table of your own, one row for each day with `date`, `source`, `campaign` and `amount` is best.

An amount in another currency than that of your site is only saved when the site [counts other currencies as well](payments.md#several-currencies). Otherwise change it first.

## From a program of yours

```bash
curl https://analytics.example.com/api/v1/spend \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" -H "Content-Type: application/json" \
  -d '{"rows":[{"date":"2026-12-01","source":"google","campaign":"spring-launch","amount":250,"clicks":120,"impressions":4100}]}'
```

Up to 1,000 rows at a time. The answer says how many are saved, and which ones were wrong and why. `notes` holds what else is worth knowing, such as a channel that none of your latest visits has. `amount: 0` takes away what was there. `campaignId` is the number of the campaign in the ad account, and `campaign` then gives a name to visits that know only the number. If your program found nothing to send, let it say `{"source": "google", "rows": []}`, and FrondSight knows that it still runs.

## Which clicks became customers

Google Ads and Microsoft Advertising show an ad to more people like those who bought, when they know which clicks became customers. FrondSight makes the file for that. It sends nothing to them: you upload the file yourself.

1. Under **Sources → Ad spend**, an admin clicks **Switch on** beside **Keep the click ids of ads for visitors who agreed**.
2. Add [`data-click-ids="true"`](tracking.md#script-settings) to the tag on your site.
3. Let your banner ask for ads as well, not only for statistics, and [say when somebody agrees](tracking.md#returning-visitors). From everybody else no id is sent.
4. In the ad account, make a conversion for a signup and one for a purchase, both of the kind that comes from a file.
5. Click **Make the file**, choose the days, and give the two names exactly as they stand in the ad account. The page then lists where to upload it.

The file has one row for each new account and one for the first payment of each customer, with the last click on an ad in the 90 days before. A payment has its amount, in the currency it was paid in. A first payment that was paid back is left out. Clicks that Google names only by `gbraid` or `wbraid`, which come from apps, do not fit into this file, and the page says how many there were. Choose the days after those of your last file, so that nothing goes up twice.

An id is deleted 90 days after its visit, and all of them at once when you switch it off.

A program takes the same file with a key that has the right "Take raw rows":

```bash
curl -G https://analytics.example.com/api/v1/export/conversions \
  -H "Authorization: Bearer $FRONDSIGHT_EXPORT_KEY" \
  -d platform=google -d from=2026-12-01 -d to=2026-12-07 -d signup=Signup -d purchase=Purchase -o conversions.csv
```

`platform` is `google` or `microsoft`. Without days you get the last 30. An empty name leaves that kind out. `consent=true` writes into the file for Google that everybody in it agreed to ads made for them. The header `x-conversions` says how many rows there are, and `x-notes` what else is worth knowing. We have not tried either file with a real account yet.

## When costs stop

A script runs as the person who set it up, and stops when they leave. When a program that sent costs on three days or more is silent for three days, the page says so, and the people who get alerts receive one message.
