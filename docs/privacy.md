# Privacy

This page is about an install that you run yourself. Where somebody else runs FrondSight for you, the privacy notice of that service counts, `/privacy`, and its data processing agreement, `/dpa`.

FrondSight works with ids instead of people.

**Stored about a visit:** the page path, the host of your own site, the host of the referring site, campaign tags, which ad platform marked the link, country, region and city, device type, browser and operating system, and a visitor id that lasts one day.

**Stored about a lead:** what kind it is, when, on which page, and the details and status that you name yourself.

**Stored about an event:** its name, when, on which page, and the properties that you send. Where you let the script [count more by itself](tracking.md#script-settings), a click that leads to another site says which host and which page of it. While somebody is signed in it says only the host, because inside a product such a link can be the way into a room or a chat.

**Never stored:** IP addresses, full user agents, query strings, cookies, names, or anything typed into a form. There is no session recording. The list of what you leave out can hold addresses that you typed yourself.

**The visitor id** is a hash of the address, the browser and the site, with a random salt that is made each day and deleted two days later. After that it cannot be worked out again. Only somebody who [agrees to it](tracking.md#returning-visitors) gets an id that lasts, and a browser that sends Global Privacy Control never does. The server heeds that signal too, whatever id comes along.

**On the visitor's device** nothing is stored until they say so themselves. After a yes, the storage of the browser holds a random id under `frondsight_id`. Whoever [asks not to be counted](tracking.md#leave-your-own-visits-out) has `frondsight_ignore` there. Neither is a cookie, so the browser sends them to nobody by itself.

**Between your own domains** the id of a visitor who agreed goes along when you [name the domains](tracking.md#one-visitor-on-several-domains), and never without that. It stands behind the `#` of the address, which browsers send to no server, and the next page takes it out before anything is counted.

**The id of a click on an ad**, which ad platforms put into the address, stays in the browser. FrondSight hears which platform it was. Google's and Microsoft's are sent only where the tag has [`data-click-ids`](tracking.md#script-settings) and the visitor agreed, and kept only while an admin has [switched that on](ads.md#which-clicks-became-customers), for 90 days.

**The country** comes from a header of your proxy or host, such as Cloudflare's or Vercel's, and otherwise from the browser's time zone.

**The region and the city** are only known when you [switch them on](hosting.md#regions-and-cities). With `PLACES=dbip` the visitor's address is looked up in a file on your own server while the visit is counted. The places are kept, and the address is not. Where visits are shown one by one, a city or a region is only named when more than 100,000 people live there. Totals show every place, so with filters a member can narrow them down to a small town and a short time. That can describe one person.

The file is [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) by DB-IP, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). FrondSight writes each region and city in one spelling, and leaves out districts.

**Personal data by mistake:** emails and phone numbers in ids, properties and paths are dropped, as are properties with names such as `email` and `message`, and texts over 255 characters. An IP address is dropped when it stands alone. One with fewer than eight digits, such as `1.2.3.4`, can be a version, so it is only refused as an id. Ids and tokens in paths become `:id`. That is a safety net and not a guarantee, since a name in an ordinary text field looks like any other word. Do not send free text.

**How likely somebody is to pay** is only worked out where you [switch it on](score.md). An account gets a step out of what it did. For a visitor without an account nothing is kept: the page compares the channel and the number of pages of the visit with sums of earlier visits, when one of you looks at it. It never goes by the country or the device, and a shared page never shows it.

**From Stripe and other payment providers:** amounts, currencies, plan names, dates, and the ids of the customer, the payment and your account. Of the number of a checkout that a buyer comes back from, a hash is kept for three days, to find the visit behind the payment.

**To your payment provider:** a payment link, a button or a checkout can carry a random key of the visit in which it was opened. It says nothing to them. Where somebody is signed in, it can be your own id of their account instead.

**From your database:** the columns you pick, and no others.

**About you and your team:** the email address, the password as a hash, the order of the sites, and what each of you looked at last on a site, such as the period and the order of a table, so that you find it again.

**Nothing leaves your server** except the alerts and summaries you switch on, and the answers you ask Claude for. FrondSight does not call home. It fetches the small picture that stands beside a site from that site's own website, now and then. It fetches files that you switch on: places from db-ip.com with `PLACES=dbip`, the rates of the European Central Bank once a site is paid in another currency than its own, and with `BOT_LISTS=on` the lists that makers of bots publish. Those requests say nothing about your visitors. When you let it look for [mentions](notes.md) on Hacker News or Bluesky, your domain and the words you chose are sent to their search every hour, and a feed that you follow is asked like any other page.

Account and user ids are still personal data under GDPR when you can connect them to a person. Mention this in your privacy policy and decide on a legal basis. Whether you need consent depends on where you are and on what you send, so check with someone who knows your case.

## Keep less

Under **Settings → Site → How long data is kept** you choose when visits and events are deleted. They go a day at a time, by the time zone of the site.

**Totals by day** stay after that, unless you switch them off there: how many visitors and visits a day had, and its largest pages, sources, countries, devices and events. There is no visitor, account or person in them. On a day with fewer than ten visitors, country, device, browser and system are not kept. So the overview still shows a year whose visits are long gone. Totals know one thing at a time and no hours, so a filter for a country and a device at once finds only visits. Funnels, visits and retention look at visits alone.

Choose less than 24 months, and the switch turns itself off, because then you probably want nothing to stay. You can turn it on again before you save. Totals that are there already can be deleted in the same place.

Payments, accounts and leads stay, so revenue adds up over the years. A lead keeps where its visit came from and the page it began on, and nothing else about that visit. An account keeps the same of the visit that brought it, and its country, region, device, browser, system and host. Say so in your privacy policy.

## Delete someone

Open the account and choose **Erase all data** under **Actions**, or call [the erase address](server.md#erase) from your own deletion flow. The account, its people, their visits, events, leads and payments are removed for good.

A hash of each erased id is kept, and one of the number of each payment, so that a row your database still has, a payment provider that is read again, or a tab that is still open cannot bring the account back. Nothing else is kept.

A payment alone [can be taken out as well](payments.md#take-payments-out). Then the hash of its number stays too, so that no refund is taken off for it and no provider brings it back.

### A visitor who agreed

Whoever [agreed to be recognised](tracking.md#returning-visitors) has an id in their browser, and can have everything erased that was seen under it. Only their browser knows the id, so a page of yours reads it, your server sends it on, and then the page takes the yes back:

```js
const id = localStorage.getItem("frondsight_id");
if (id) {
  await fetch("/forget-me", { method: "POST", body: id }); // your server calls /api/v1/erase with {"visitorId": id}
  frondsight("consent", false);
}
```

Their visits go, with all that their browser sent and what your server said about a visit alone. What your server or a payment provider said about an account or a person stays, without its tie to the visit: these have ids of their own to be erased by. An account keeps where it came from. A browser that still has the id afterwards counts as a stranger, by the day. If you know visitors [on several domains](tracking.md#one-visitor-on-several-domains), do this on each of them, because each keeps an id by itself.

Everybody else has no id that lasts. Their visits cannot be found, and after two days nobody can say any more whose they were.

### What was erased by mistake

What was deleted stays deleted, except for what your own database still has. If you erased the wrong one and want it to count again, remove the hashes, which lifts the block for everybody erased on that site:

```sql
delete from frondsight.erased where site_id = 'your-site-id';
```

To read the rows of your database again from the start, disconnect it under **Settings → Database** and connect it once more.
