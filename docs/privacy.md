# Privacy

This page is about an install that you run yourself. Where somebody else runs FrondSight for you, the pages `/privacy` and `/dpa` of that service count.

FrondSight works with ids instead of people.

**Stored about a visit:** the page path, the host of the referring site, campaign tags, which ad platform marked the link, country, device type, browser and operating system, and a visitor id that lasts one day.

**Stored about a lead:** what kind it is, when, on which page, and the details and status that you name yourself.

**Never stored:** IP addresses, full user agents, query strings, cookies, names, or anything typed into a form. There is no session recording.

**The visitor id** is a hash of the address, the browser and the site, with a random salt that is made each day and deleted two days later. After that it cannot be worked out again. Only somebody who [agrees to it](tracking.md#returning-visitors) gets an id that lasts, and a browser that sends Global Privacy Control never does.

**The country** comes from a header of your proxy or host, such as Cloudflare's or Vercel's, and otherwise from the browser's time zone. No address is looked up anywhere.

**Personal data by mistake:** emails and phone numbers in ids, properties and paths are dropped, as are properties with names such as `email` and `message`, and texts over 200 characters. Ids and tokens in paths become `:id`. That is a safety net and not a guarantee, since a name in an ordinary text field looks like any other word. Do not send free text.

**From Stripe:** amounts, currencies, plan names, dates, and the ids of the customer, the payment and your account. A payment link can carry the visit it was clicked in.

**From your database:** the columns you pick, and no others.

**Nothing leaves your server** except the alerts and summaries you switch on, and the answers you ask Claude for. FrondSight does not call home.

Account and user ids are still personal data under GDPR when you can connect them to a person. Mention this in your privacy policy and decide on a legal basis. Whether you need consent depends on where you are and on what you send, so check with someone who knows your case.

## Keep less

**Settings → Site → Keep visits and events** deletes them after the time you choose. Payments, accounts and leads stay, so revenue adds up over the years. A lead keeps where its visit came from and the page it began on, and nothing else about that visit. Say so in your privacy policy.

## Delete someone

Open the account and choose **Erase all data** under **Actions**, or call [the erase address](server.md#erase) from your own deletion flow. The account, its people, their visits, events, leads and payments are removed for good.

A hash of each erased id is kept, so that a row your database still has, or a tab that is still open, cannot bring the account back. Nothing else is kept. If you erased the wrong one and want it to count again, remove the hashes, which lifts the block for everybody erased on that site:

```sql
delete from frondsight.erased where site_id = 'your-site-id';
```

What was deleted stays deleted, except for what your own database still has. To read that again from the start, disconnect the database under **Settings → Database** and connect it once more.
