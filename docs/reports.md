# Periods, filters and lists

What works the same way on every page with numbers.

## The overview

The boxes at the top are the figures of the period, in two rows: visits, and [what came of them](figures.md#what-came-of-visits). Click a box in the first row to draw it as the line. Click one in the second row to see it as bars below the line and as a column in every list. How things stand now, such as active accounts and recurring revenue, is at the end of the page.

Two rates stand at the end of the second row: **Conversion**, how many out of a hundred visitors did it, and **Per visitor**, what each was worth. Both are always there, and each can be drawn as the line. They count from the first visit on, so sales from before the script was on the site do not make them look better than they are. The box then says since when.

Rest on a point of the chart to read its numbers, and click it to keep them open: every figure of that day with the one before beside it, a button to look at that day alone, and one to write a note.

**Count an event** adds something of yours to the second row, such as `demo_booked`. **Settings → Site** says which figure the overview begins with.

Marks above the line are [notes](notes.md). **Add a note** makes one, for example on the day your prices changed. An exclamation mark is a [day unlike others](notes.md#days-unlike-others), and pointing at it says which source made it so.

## Periods

Choose one at the top right, from the last 30 minutes and the last 24 hours to the last 12 months and all time, or two dates of your own. The arrows beside it go one period back and forward. "This week" begins on Monday, and all days are days in the time zone of the site.

- **Last 30 minutes** shows each minute and renews itself.
- **Last 3 months**, 6 and 12 months begin with the first day of a month and count the month that goes on.
- A star puts a period beside the button, up to five of them.
- Drag across a chart to look at a part of it. A click opens the numbers of one month, one day or one hour, and **Only this day** leads there. So does a double click. **Reset period** leads back.
- One key is enough on every page of a site: **T** today, **Y** yesterday, **W** 7 days, **M** 30 days, **Q** 90 days, **A** all time, **N** the last 30 minutes. **C** compares, **F** filters, **L** opens Live and **?** shows the whole list, where you can also switch them off.
- The round arrow reads the numbers again and leaves everything else as it is. A page that was open for a while says how old its numbers are, and reads them anew when you come back to it.
- An address can name moments too: `?from=2026-12-01T09:00Z&to=2026-12-01T11:00Z`. The time needs its zone. What stands in `to` does not count any more.

**Compare with** in the same menu holds everything against the period before, the same days a year ago, or nothing. Below the choice stands which days those are. A period that still goes on is held against as much of the earlier one. At noon on the 10th, this month is compared with the first nine and a half days of last month.

The line can have a point for each minute, hour, day, week or month, as far as that makes sense for the length of the period. Minutes go up to three hours. **Compare** draws the earlier period behind it.

Some things are not known by the minute. Bots are counted by the hour and searches at Google by the day, so there the report shows the whole hour or day and says so. What ads cost is known by the day too, and is left out when a period begins or ends within one.

### Long periods and old days

A site with more than 250,000 page views and events in 30 days gets its finished days added up in the background. A period of more than 92 days reads those totals, so a year is there at once. Visitors are counted by day then, and somebody who comes on three days counts three times, also in rates: where people come back often, the share of visitors who sign up or pay looks lower over a year than over a month. The page says so below the figures. It takes a few days until all days of a new large site are added up.

Days whose visits are [too old](privacy.md#keep-less) have only totals. In the chart a line marks where they end. Totals can say:

- Visitors, visits, page views, bounce rate and visit time of a day.
- Its channels, sources, campaigns, pages, countries, devices, browsers, systems and events, one of them at a time. A filter for a country works, and one for a country and a device at once does not. Days with fewer than ten visitors do not know the country, device, browser and system, and the page says how many visitors that leaves out.
- Nothing about hours, regions, cities, hosts or a single visit.

Where totals cannot answer, or a site keeps none, the page names the days that are missing, and the chart has a gap there and no zero. When such days lie in the time before, its visits are not compared. Funnels, journeys, visits, retention, sources, events and buyers are made of single visits and events, so they begin with the first ones that are still kept.

## Filters

Click a row in a list, and the whole page shows only the visits that fit: those from one country, from one campaign, or those that saw one page. Click it again to take that back, or a second row to add that one. **Filter** has everything that you can narrow a page by, also what no list shows, such as the ad, the number of visits or the plan of an account. [Filters](filters.md) says what each of them asks.

Several filters work together. "Germany" and "Mobile" are visits from phones in Germany.

The filters and the period stand in the address of the page. Bookmark it, or send it to somebody on your team, and they see the same. A filter in the address can also say more than a click:

| In the address | Shows visits |
| --- | --- |
| `country=DE` | from Germany |
| `country=DE&country=AT` | from Germany or Austria |
| `channel.not=Email` | from everywhere but email |
| `page.has=/blog` | that saw a page with `/blog` in its address |
| `page.hasnt=/docs` | that saw no such page |

[The API](api.md#filters) takes the same ones, and has a list of all names.

## Lists

A card shows the first ten rows. Rest on one to see its share of the visitors and both of its rates. **Show all** opens the full list, with a field to find something in it. The two headings above the numbers sort a card by visitors or by what those visitors brought.

**Places** can be a list or a map. It is called **Countries** where [regions and cities](hosting.md#regions-and-cities) are not switched on.

## Downloads

**Download as CSV** stands wherever there is a table. The file has the same period and filters as the page, and all rows, also those that the page leaves out for room. An admin can take along everything about a site at once: the page of your workspace, **Data**, makes one zip file of it.

## Several sites

**All sites** in the menu at the top left has a card for each site you may see, with its visitors, its revenue and who is there right now. Above them stands what they have together: visitors, where somebody who was on two of your sites counts twice, and revenue as one sum for each currency. Where two of them [count the same account](payments.md#one-account-for-several-sites) at a payment provider, its payments are in that sum twice, and the page names those sites.
