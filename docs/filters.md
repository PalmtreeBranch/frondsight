# Filters

Every report can be narrowed: to a channel, to a country, to people who saw a page or did something, or to what you know about their account. Press **Filter** above a report, or the key `F`. Choose what to go by, how to compare, and one or more values. The list shows which values there are, with their numbers.

What you chose stands above the report in words. Click it to change it. It goes along with the period when you open another report, and it stands in the address, so a link shows somebody else the same.

- Several values of one filter mean any of them. Several filters have to fit all at once.
- Ten filters are the most, with 50 values each.
- `/blog/*` is every page below `/blog`.
- What nobody knows can be chosen too, such as "Unknown country".
- In the lists of the overview, a click on a row filters by it, and a click on a second row adds that one.
- **Download as CSV** beside a table gives all of its rows, with the filters and the period that are set.

On top of the menu stand filters that are ready to use, such as "Customers", "From ads" and "On a phone". One press sets them, and another takes them away. Each is there only when your site has something for it.

## Segments

A segment is a set of filters with a name, such as "Customers in the Nordics". Set the filters, press **Save as segment** and give it a name. Everybody who can open the site then finds it in the menu, on every page.

- More filters on top of a segment narrow it further. A segment with Sweden and Norway, and "Country is Germany" on top, fits nobody.
- Press the name of a segment to see its filters. **Change** puts them into the bar, where you change them like any others and save them for everybody. **Use as filters** does that for you alone.
- **Manage segments** in the menu gives them other names, another order, or deletes them. A link to a segment that was deleted shows everybody, and says so.
- A segment holds no period. A site has room for 100 of them.

Whoever may only look can use segments. Making and changing them takes an admin or an editor.

A program does it with the write key of the site, the one that begins with `fs_write_`:

```bash
curl https://analytics.example.com/api/v1/changes/save_segment \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Nordics", "filters": {"country": ["SE", "NO"]}}'
```

With `segment`, the name or the id of one that is there, it changes that one. `/api/v1/changes/delete_segment` takes `segment` and deletes it. With `"dry": true` everything is checked and nothing is done.

## Periods

The button with the calendar chooses the period of a report, and the arrows beside it go to the one before and after.

- **Last 30 minutes** shows each minute and renews itself.
- **Last 3 months**, 6 and 12 months begin with the first day of a month and count the month that goes on.
- A star puts a period beside the button, up to five of them.
- **Compare with** holds a period against the one before it, or against the same days a year earlier. Below the choice stands which days those are.
- Drag across a chart to look at a part of it. A double click opens one month, one day or one hour. Up to three hours are drawn minute by minute. **Reset period** leads back.
- An address can name moments too: `?from=2026-12-01T09:00Z&to=2026-12-01T11:00Z`. The time needs its zone. What stands in `to` does not count any more.

Some things are not known by the minute. Bots are counted by the hour and searches at Google by the day, so there the report shows the whole hour or day and says so. What ads cost is known by the day too, and is left out when a period begins or ends within one.

## What a site remembers

You find a site as you left it: the period, the steps of the chart, what the period is compared with, the figure on the chart and what the lists count, the open tab and the order of each list and table. It is kept for you alone, for each site, and comes along to your other devices.

- A link counts for more. It always names its period, so whoever opens yours sees what you saw, and it changes nothing that is remembered for them.
- Filters are not remembered, nor are the last 30 minutes and days that you chose yourself. A forgotten filter would show too little without anybody noticing. Save them as a segment, and they are one press away.
- Choose the usual again, such as "Last 30 days", and it stays that way.

## What you can filter by

| | |
| --- | --- |
| Where from | Channel, service, referring site, campaign source, campaign medium, campaign, ad or link, search term. A service is a company behind all its addresses and tags, such as Google or ChatGPT. |
| Pages | Page seen, first page, last page, host. |
| Place | Country, region, city. |
| Device | Device, browser, system. |
| What they did | Event in the visit, reached on any day, number of visits. |
| Customers | Every property of your accounts, such as their plan. |

## What a filter asks

**A visit.** Where from, pages, place, device and "Event in the visit" ask about one visit. An event belongs to the visit in which it happened, also when your server or a payment provider told of it.

For money and new customers that is the visit that gets the [credit](attribution.md). For accounts, retention, recurring revenue and events from a server it is the visit that brought the account. For a funnel it is the visit of the first step.

**A person.** The other three hold for somebody whichever visit you look at, and mean the same in every report:

- "Reached on any day" is what somebody ever did, on this device or another one, on the website or in your product. Beside your own events it knows signed up, sent a lead, paid, renewed, refunded, and what subscriptions do. Whoever is signed in brings along what their account did.
- "Number of visits" counts all visits of somebody. It knows only people who signed in or [agreed to be recognised](tracking.md#returning-visitors). Everybody else is new every day, so their visits cannot be counted.
- A property of an account holds for everybody who belongs to it.

"Is not" keeps everybody else, and also those of whom nobody knows. So "Country is Sweden" and "Country is not Sweden" are everybody together. Only the number of visits and the properties of accounts leave out whoever has none.

## What a report cannot follow

A filter that a report cannot follow stands struck through, with the reason below, and the numbers are those without it.

| Report | It cannot follow |
| --- | --- |
| Accounts, retention, recurring revenue | Page seen, last page, event in the visit, city. An account keeps where it came from, its first page, country, region and device, and nothing else of its visit. |
| Visits, Live | Leaving out or searching a region or a city. |
| Search terms | Everything but the page, the country, the device and where somebody came from. Google tells no more. |
| Bots | All of them. Bots are not visitors. |

Of an account that nobody ever saw on the website, nobody knows the country or the source, and the same goes for what your server sends about it. A report says how many are left out for that reason.

Regions and cities are estimated from the network of a visitor, and a page that is narrowed to one says so. The country is almost always right, and on phones most cities are wrong.

Nobody is listed one by one while a filter leads to a place where few people live. The totals stay.

Whoever may not see customers cannot filter by them either: not by what an account is, and not by who signed up, sent a lead or paid.

Claude and your own code [use the same filters](claude.md#filters).
