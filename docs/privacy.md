# Privacy

This page is about an install that you run yourself. Where somebody else runs FrondSight for you, the pages `/privacy` and `/dpa` of that service count.

FrondSight works with ids instead of people.

**Stored about a visit:** the page path, the host of the referring site, campaign tags, which ad platform marked the link, country, region and city, device type, browser and operating system, and a visitor id that lasts one day.

**Stored about a lead:** what kind it is, when, on which page, and the details and status that you name yourself.

**Never stored:** IP addresses, full user agents, query strings, cookies, names, or anything typed into a form. There is no session recording.

**The visitor id** is a hash of the address, the browser and the site, with a random salt that is made each day and deleted two days later. After that it cannot be worked out again. Only somebody who [agrees to it](tracking.md#returning-visitors) gets an id that lasts, and a browser that sends Global Privacy Control never does.

**The country** comes from a header of your proxy or host, such as Cloudflare's or Vercel's, and otherwise from the browser's time zone.

**The region and the city** are only known when you [switch them on](hosting.md#regions-and-cities). With `PLACES=dbip` the visitor's address is looked up in a file on your own server while the visit is counted. The places are kept, and the address is not. Where visits are shown one by one, a city or a region is only named when more than 100,000 people live there. Totals show every place, so with filters a member can narrow them down to a small town and a short time. That can describe one person.

The file is [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) by DB-IP, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). FrondSight writes each region and city in one spelling, and leaves out districts.

**Personal data by mistake:** emails and phone numbers in ids, properties and paths are dropped, as are properties with names such as `email` and `message`, and texts over 200 characters. Ids and tokens in paths become `:id`. That is a safety net and not a guarantee, since a name in an ordinary text field looks like any other word. Do not send free text.

**From Stripe and other payment providers:** amounts, currencies, plan names, dates, and the ids of the customer, the payment and your account. Of the number of a checkout that a buyer comes back from, a hash is kept for three days, to find the visit behind the payment.

**To your payment provider:** a payment link or a checkout can carry a random key of the visit in which it was opened. It says nothing to them.

**From your database:** the columns you pick, and no others.

**Nothing leaves your server** except the alerts and summaries you switch on, and the answers you ask Claude for. FrondSight does not call home. With `PLACES=dbip` it fetches one file a month from db-ip.com, and that request says nothing about your visitors. When you let it look for [mentions](notes.md) on Hacker News or Bluesky, your domain and the words you chose are sent to their search every hour, and a feed that you follow is asked like any other page.

Account and user ids are still personal data under GDPR when you can connect them to a person. Mention this in your privacy policy and decide on a legal basis. Whether you need consent depends on where you are and on what you send, so check with someone who knows your case.

## Keep less

**Settings → Site → Keep visits and events** deletes them after the time you choose. Payments, accounts and leads stay, so revenue adds up over the years. A lead keeps where its visit came from and the page it began on, and nothing else about that visit. Say so in your privacy policy.

## Delete someone

Open the account and choose **Erase all data** under **Actions**, or call [the erase address](server.md#erase) from your own deletion flow. The account, its people, their visits, events, leads and payments are removed for good.

A hash of each erased id is kept, and one of the number of each payment, so that a row your database still has, a payment provider that is read again, or a tab that is still open cannot bring the account back. Nothing else is kept. If you erased the wrong one and want it to count again, remove the hashes, which lifts the block for everybody erased on that site:

```sql
delete from frondsight.erased where site_id = 'your-site-id';
```

What was deleted stays deleted, except for what your own database still has. To read that again from the start, disconnect the database under **Settings → Database** and connect it once more.
