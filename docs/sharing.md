# Share the numbers of a site

A link shows the numbers of one site to people without an account, such as investors, partners or a client. You tick what they see. They cannot change anything, and the page leads nowhere else. Somebody who should see all reports of a site gets [an account for that site alone](people.md#all-sites-or-some-of-them).

**Settings, Sharing, "Make the link"** asks for:

- **A name.** Only your team sees it.
- **How long it works.** One week, 30 days, 90 days, a year, or until you end it.
- **What it shows.** At first the overview, and nothing else from the table below.
- **A password**, if you want one. Send it apart from the link. Whoever gave it is not asked again for 30 days, and a new link asks again.

**Change** beside a link opens the same choices again. The address stays, so nobody has to be sent another one. A new password asks everybody anew.

## What people see

| Tick | What the page has then |
|---|---|
| The overview | The chart with visitors, visits, page views, bounce rate and visit time, what came of the visits, such as leads and signups, and the cards of your own overview: channels, pages, countries on a map, devices and events. They choose the period |
| Services and campaigns | In the first card also the services, such as Google or Hacker News, and your campaigns. Without the tick there are only channels, such as Organic search |
| Live | How many people are there now, the last 30 minutes, and where they are, on a map or a globe, also as a full screen for a wall. It updates every half a minute. With the overview it also has the sums of today |
| Amounts of money and paying customers | Revenue, recurring revenue and new customers, in all and for each source, page and country |
| What buyers have in common | A page of its own with the sums of [Buyers](buyers.md): where buyers came from, what they did before they paid, on which days and at which hours they pay, how long they take, and who comes back. Never who they are, and not who is likely to pay next |
| They may filter | A click on a row narrows the page to it, by anything that stands in the lists. A narrowed page has no amounts |

The overview and Live can each be shared alone. The others belong to the overview, and what buyers have in common belongs to the amounts.

The page is made of sums. It never shows single visits, accounts, users, properties, search terms or notes, and nothing closer than by the hour. On top of that it keeps back what could tell something about one person:

- What fewer than three visitors share is left out of the lists.
- What brought fewer than 30 visitors or three customers does not stand among the sources of buyers, and neither does what fewer than three of them did.
- Where fewer than three customers paid, a row says neither how many they were nor how much. If the total less all the other rows would then be the bill of one or two, the smallest of those rows has no amount either.
- With a filter it says nothing about money, and it shows nothing at all unless ten visitors fit on at least one day of the period. Otherwise somebody could ask for one phone in one small town and follow it. Of each list one row can be chosen at a time.
- No list has events that say that somebody paid, such as `invoice_paid`, nor events that you [hid](events.md#hide-one).
- On the map of Live a dot is the middle of a large city, or else of the region or country. It says nothing about who that is, what they look at or where they came from.

This keeps single people and single bills out of sight, and does not make them impossible to work out. The amounts for all together stand there for every day, so on a day on which only one customer paid, that is their bill. Whoever puts many periods, lists and filters side by side can subtract. So tick amounts only where people may know what a single customer pays, and filters only for people whom you trust that far.

Paths of pages and names of campaigns stand there as they are, and events by the name that your team gave them. If one of them says something that strangers should not read, do not share the site, or leave it out of tracking first. An event you can also hide.

## The picture in a chat

When somebody posts a link without a password in Slack, WhatsApp or on X, that program shows a picture of it: the name of the site, its visitors in the last 30 days with their line, and a globe with the countries they came from. Revenue is in it only when you ticked amounts. A link that shows Live alone has a picture without numbers.

The picture is drawn at most once a day. Such programs keep a copy of their own, also after you ended the link. Behind a password there is no picture, and nobody who has not given it learns the name of the site.

## Good to know

- The address is the secret. Whoever has it sees the page and can pass it on, so give each group a link of its own. Then you can end one without the others.
- **End** takes effect at once and for good. The page then says the same as one that never existed.
- The numbers are up to a minute old, and the same for everybody with the link. When very many open it at once and all want something else, the page asks some of them to come back in a minute, so that your own reports stay fast.
- The list says how often a link was opened, and when that last happened. It does not say by whom. Changing the period or a filter does not count, and neither does a program that fetches the picture.
- A link belongs to whoever made it. When they are removed, the question before that lists it, and you choose whether it goes on.
- Search engines are told not to list the page, and it cannot be shown inside another website. A widget can.
- When the trial or the plan of a hosted workspace ends, its links stop as well. They work again when it goes on.

## From a program

A program makes and changes these pages with [a key](api.md#get-a-key) that has the right "Share and connect":

```bash
curl "https://analytics.example.com/api/v1/changes/make_share?site=acme" \
  -H "Authorization: Bearer $FRONDSIGHT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Investors","shows":["web","sources"],"days":90}'
```

The answer has the `address` to pass on.

| To do this | Ask |
| --- | --- |
| See the pages there are, and how often each was opened | The report `list_shares` |
| Make one | `make_share`, with `name` and `shows`. `days` is 7, 30, 90, 365, or `null` for no end. Without it, it is 30. `password` is up to you. |
| Change one | `change_share`, with its `id` and what should be different. `"password": null` takes the password away. |
| End one | `end_share`, with its `id` |

`shows` takes the words `web` for the overview, `sources` for services and campaigns, `live`, `money` for amounts, `buyers` for what buyers have in common, and `filter` so that people may filter. `sources`, `money` and `filter` need `web`, and `buyers` needs `money`.

A page whose name is taken is not made a second time, so a script can run again. A password can be set and never read. Assistants can do none of this, because a page shows your numbers to strangers.

## A figure on your own website

**Settings, Sharing, "On your website"** makes a widget: one line for your page that shows a figure there.

| Widget | What it shows |
|---|---|
| Who is here now | A dot, and how many people are on your site |
| The last 30 minutes | How many visitors came, with a bar for each minute |
| A list | Up to three figures out of visitors, page views and what came of them |
| A chart | One figure with a bar for each day, or two of them below each other, such as visitors and revenue |

A list and a chart cover the last 7, 30 or 90 days or the last 12 months, with the name of your site if you like. Over 90 days a bar stands for a week, and over 12 months for a month.

Choose a size, a theme, and one of eight colours or your own. Then copy the line into the HTML of your page, where the figure should stand:

```html
<iframe src="https://stats.example.com/widget/…" title="Example: who is here now" width="256" height="47" style="border:0;max-width:100%;color-scheme:normal" loading="lazy"></iframe>
```

You can change `width`. Leave `height` as it is, or something is cut off.

- Everybody who opens your page can read the figure, also when it is small. Revenue and new customers are only there when you choose them.
- A widget is plain HTML in a frame of its own. It runs no script, loads nothing else, sets no cookie, and cannot read the page around it.
- The first two are up to two minutes old and renew themselves. The other two are up to ten minutes old, and over 90 days or 12 months about an hour.
- A page with a content security policy has to allow your FrondSight address in `frame-src`.
- **Remove** takes effect within a minute. An empty space is left until you take the line out of your page.
- For your privacy page: "The figure on this page comes from FrondSight. To send it, that server needs your IP address for a moment. It does not keep it, and it sets nothing on your device."
