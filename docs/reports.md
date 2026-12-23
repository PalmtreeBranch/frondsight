# Periods, filters and lists

What works the same way on every page with numbers.

## The overview

The boxes at the top say how things stand. Below them are the figures of the period, in two rows: visits, and [what came of them](figures.md#what-came-of-visits). Click a box in the first row to draw it as the line. Click one in the second row to see it as bars below the line and as a column in every list.

**Count an event** adds something of yours to the second row, such as `demo_booked`. **Settings → Site** says which figure the overview begins with.

Marks above the line are [notes](notes.md). **Add a note** makes one, for example on the day your prices changed.

## Periods

Choose one at the top right, from today and the last 24 hours to the last 12 months and all time, or two dates of your own. The arrows beside it go one period back and forward. "This week" begins on Monday, and all days are days in the time zone of the site.

**Compare with** in the same menu holds everything against the period before, the same days a year ago, or nothing. A period that still goes on is held against as much of the earlier one. At noon on the 10th, this month is compared with the first nine and a half days of last month.

The line can have a point for each hour, day, week or month, as far as that makes sense for the length of the period. **Compare** draws the earlier period behind it.

## Filters

Click a row in a list, and the whole page shows only the visits that fit: those from one country, from one campaign, or those that saw one page. Click it again to take that back. **Filter** has everything that you can narrow a page by, also what no list shows, such as the ad or the search term.

Several filters work together. "Germany" and "Mobile" are visits from phones in Germany.

The filters and the period stand in the address of the page. Bookmark it, or send it to somebody on your team, and they see the same. A filter in the address can also say more than a click:

| In the address | Shows visits |
| --- | --- |
| `country=DE` | from Germany |
| `country=DE&country=AT` | from Germany or Austria |
| `channel.not=Email` | from everywhere but email |
| `page.has=/blog` | that saw a page with `/blog` in its address |
| `page.hasnt=/docs` | that saw no such page |

The names are `channel`, `referrer`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `entry`, `exit`, `page`, `event`, `country`, `region`, `city`, `device`, `browser` and `os`. [The API](api.md#ask-for-a-report) takes the same ones.

## Lists

A card shows the first five rows. **Show all** opens the full list, with a field to find something in it. The two headings above the numbers sort a card by visitors or by what those visitors brought.

**Places** can be a list or a map. It is called **Countries** where [regions and cities](hosting.md#regions-and-cities) are not switched on.

## Downloads

**Download as CSV** stands wherever there is a table. The file has the same period and filters as the page, and all rows, also those that the page leaves out for room. An admin can take along everything about a site at once: the page of your workspace, **Data**, makes one zip file of it.

## Several sites

**All sites** in the menu at the top left has a card for each site you may see, with its visitors, its revenue and who is there right now.
