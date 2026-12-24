# Bringing your history

What another tool counted before you came here can stand in your reports, up to the day before FrondSight counted its first visit. Open Settings, then "Bring your history", and choose the tool.

Before anything is stored, the page shows which days it found, how much is in them, the largest sources and pages, and what stays out and why. You can move the first and the last day. Everything can be taken back later, and nothing else changes when you do.

## DataFast

Do this before you cancel. DataFast deletes your data 30 days after you cancel, and 7 days after a trial.

1. In DataFast, open Account settings, then API.
2. Make a token with `websites:read` and `analytics:read`.
3. Paste it on the page and choose the website.

DataFast has no export, so FrondSight asks for each day and each list, at the speed that DataFast allows: 60 questions a minute. Some years with many pages can take an hour. You can close the page, and whoever gets the alerts of the site hears when it is done. The token is stored encrypted while the numbers are read, and deleted afterwards.

This was built from the documents of DataFast and has not been tried with a real account yet. Compare the totals of a month.

## Plausible

1. Open the gear next to your website, then "Imports & exports".
2. Press "Prepare download". It can take 20 minutes, and Plausible writes to you when it is there.
3. Choose the zip on the page, as it is.

The export from the dashboard is another one. Its lists have no days, so it cannot be used, and the page says so.

## Google Analytics

FrondSight reads Google Analytics 4 with a key of your own, a service account.

1. In Google Cloud, make a project and switch on the Google Analytics Data API and the Google Analytics Admin API.
2. Under Service accounts make one. Then choose Keys, "Add key", and take JSON.
3. In Google Analytics, open Admin, then "Property access management", and add the address of the service account as a Viewer.
4. Paste the whole file on the page, and choose the property.

Google hides groups that are too small, has no list of last pages, and calls a visit bounced when it was shorter than ten seconds and had one page. So the numbers differ from the ones here. This has not been tried with a real property yet.

## Umami

For Umami with Postgres on a server of your own. The page gives you a file, `umami-to-csv.sql`, and the command that runs it. It only reads, and writes one table with the sums of each day. Choose that table on the page.

## Any other tool

A table with a row for each day is enough. The page has a template to download.

| Column | What stands in it |
| --- | --- |
| `date` | The day, as 2025-01-31. |
| `list` | What the row is about: `total`, `source`, `page`, `entry_page`, `exit_page`, `country`, `device`, `browser`, `operating_system`, `host` or `event`. Without this column every row is the total of a day. |
| `value` | Which page, country or browser it was. For a source it is the site that the visit came from. |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` | The campaign tags of a source. |
| `visitors`, `visits`, `pageviews`, `bounces` | How many there were on that day. |
| `visit_duration` | The seconds of all visits of the row together. |
| `events` | How often an event happened. |

Only `date` and `visitors` have to be there. The file can be CSV or TSV, and hold many years.

## What sums can tell, and what not

- Visitors, visits, page views, bounce rate and visit time are there for every day, and so is each list that the old tool had.
- Somebody who came on two days counts twice, because nobody knows that it was the same person. Your own visits count such a person once in a period, so a month from before looks a little larger.
- A report can be narrowed by one thing at a time, such as a country. Two at once, a page or an event leave the days from another tool out.
- Journeys, funnels, retention and accounts need to know who did what, so they begin with FrondSight. The share of visitors that signed up is worked out from your own visits alone.
- Days are taken as the old tool counted them, also when it was set to another time zone.
- Regions and cities do not come along.

## What is sent and kept

A file is read by your browser. Only the sums of each day are sent, each text goes through the same filter as an event, and neither the file nor its name is kept. Names, emails and addresses of people are not read from any tool.

As a service there is room for 1,000,000 rows in a workspace, and for 200,000 during the trial. When it is not enough, the newest days come in first. On a server of your own there is no limit.
