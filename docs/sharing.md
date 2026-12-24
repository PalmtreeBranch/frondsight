# Share the numbers of a site

A link shows the overview of one site to people without an account, such as investors, partners or a client. They can choose the period and look at the chart. They cannot change anything, and the page leads nowhere else. Somebody who should see all reports of a site gets [an account for that site alone](people.md#all-sites-or-some-of-them).

**Settings, Sharing, "Make the link"** asks for:

- **A name.** Only your team sees it.
- **How long it works.** One week, 30 days, 90 days, a year, or until you end it.
- **Amounts of money.** Off at first. Without them the page leaves out revenue, recurring revenue and how many customers are new.
- **A password**, if you want one. Send it apart from the link. Whoever gave it is not asked again for 30 days, and a new link asks again.

## What people see

Visitors, visits, page views, bounce rate and visit time, with what came of the visits, such as leads and signups. Below the chart stand ten rows each for channels, pages, countries, devices and events.

What fewer than three visitors share is left out of these lists, because it could tell something about one of them. The page never shows single visits, accounts, users, properties, notes or who is on the site right now, and nothing closer than by the hour.

Paths of pages and names of events stand there as they are. If a path on your site says something that strangers should not read, do not share the site, or leave that path out of tracking first.

## Good to know

- The address is the secret. Whoever has it sees the page and can pass it on, so give each group a link of its own. Then you can end one without the others.
- **End** takes effect at once and for good. The page then says the same as one that never existed.
- The numbers are up to a minute old, and the same for everybody with the link.
- The list says how often a link was opened, and when that last happened. It does not say by whom.
- A link belongs to whoever made it. When they are removed, the question before that lists it, and you choose whether it goes on.
- Search engines are told not to list the page, and it cannot be shown inside another website. A widget can.
- When the trial or the plan of a hosted workspace ends, its links stop as well. They work again when it goes on.

## A figure on your own website

**Settings, Sharing, "On your website"** makes a widget: one line for your page that shows a figure there.

| Widget | What it shows |
|---|---|
| Who is here now | A dot, and how many people are on your site |
| The last 30 minutes | How many visitors came, with a bar for each minute |
| The last 7 days | Up to three figures out of visitors, page views and what came of them |
| The last 30 days | One figure, with a bar for each day |

Choose a size, a theme, and one of eight colours or your own. Then copy the line into the HTML of your page, where the figure should stand:

```html
<iframe src="https://stats.example.com/widget/…" title="Example: who is here now" width="256" height="47" style="border:0;max-width:100%;color-scheme:normal" loading="lazy"></iframe>
```

You can change `width`. Leave `height` as it is, or something is cut off.

- Everybody who opens your page can read the figure, also when it is small. Revenue and new customers are only there when you choose them.
- A widget is plain HTML in a frame of its own. It runs no script, loads nothing else, sets no cookie, and cannot read the page around it.
- The first two are up to two minutes old and renew themselves. The other two are up to ten minutes old.
- A page with a content security policy has to allow your FrondSight address in `frame-src`.
- **Remove** takes effect within a minute. An empty space is left until you take the line out of your page.
- For your privacy page: "The figure on this page comes from FrondSight. To send it, that server needs your IP address for a moment. It does not keep it, and it sets nothing on your device."
