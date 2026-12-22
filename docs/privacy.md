# Privacy

FrondSight is built to work with ids instead of people.

**Stored about a visit:** the page path, the host of the referring site, campaign tags, country, device type, browser and operating system, and a visitor id that lasts one day.

**Never stored:** IP addresses, full user agents, query strings, cookies, names or anything typed into a form. There is no session recording.

**The visitor id** is a hash of the address, the browser and the site, with a random salt that is made each day and deleted two days later. After that it cannot be worked out again.

**The country** comes from your proxy's header if there is one, such as Cloudflare's, and otherwise from the browser's time zone. No address is looked up anywhere.

**Personal data by mistake:** emails and phone numbers in ids, properties and paths are dropped, as are properties with names such as `email` and `message`. Ids and tokens in paths become `:id`. This is a safety net and not a guarantee, since a name in an ordinary text field looks like any other word. Do not send free text.

**Account and user ids are still personal data** under GDPR when you can connect them to a person. Mention this in your privacy policy, and decide on a legal basis. Whether you need consent depends on where you are and on what you send, so check with someone who knows your case.

## Delete someone

Open the account and choose **Erase**, or call this from your own deletion flow:

```bash
curl https://analytics.example.com/api/v1/erase -H "authorization: Bearer $FRONDSIGHT_WRITE_KEY" \
  -H "content-type: application/json" -d '{"accountId":"org_1"}'
```

If you also [read from your database](database.md), delete the row there first. Otherwise a later change to it brings the account back.
