# Changes

Update with `git pull` and `docker compose up -d --build`. The tables change by themselves when the app starts.

Make a [backup](docs/hosting.md#back-up) first. After an update from 0.2, that version still takes in visits and shows reports, but it can add no site and connect no app. To go back for good, restore the backup under the older version.

## Next

- **Your numbers in the terminal.** [`frondsight sources`](docs/terminal.md) and every other report as a command, with funnels as bars, filters, CSV and JSON, and most changes too. It is one file that your own install hands out at `/frondsight.cjs`, and you sign in with the browser or a key.
- **Numbers stay when visits go.** A day whose visits are too old leaves its totals behind: visitors, page views, and its sources, pages, countries, devices and events, without anybody in them. So this year can still be compared with the one three years ago. Settings, Site, "How long data is kept" has a switch for it, and a button that deletes them. A site that already deleted visits after a time of its own choice keeps nothing until you switch it on.
- **A year without waiting.** The finished days of large sites are added up in the background, and a period of more than 92 days reads those. With three million page views and events in a year, the figures take a tenth of a second and no longer one and a half, and the list of pages a quarter of a second and no longer five.
- **Days that nobody can know are no zeros.** Where only totals are left and a filter asks for more than those can say, the page names the days, and the chart has a gap. The same goes for days whose visits were deleted without totals. Days with fewer than ten visitors keep no country and no device, so a filter by one says how many visitors nobody can place. By API, `totals`, `daysLeftOut`, `notPlaced` and `visitsSince` say the same.
- **Visits are deleted by whole days.** Until now a day could be cut at noon.
- **Keys and connected apps do what you tick for them.** Everybody makes keys under Settings, API and assistants: with rights, for one site, some or all, and with an end if you like. A key can be changed, renewed while the old secret goes on for a day or a week, and taken over from somebody who left. Claude and others can write notes and change settings when you allow it. What is connected now goes on as it did, and only reads.
- **A key that is good for something else gets 403 and no longer 401.** `code` and `error` say which right is missing. A program that opens several sites says which one with `?site=`.
- **The API guesses nothing.** A setting that is misspelt, empty, written twice or of the wrong kind is refused with a sentence, a word for programs and what was probably meant. Until now it was passed over. A wrong address is answered in the same way. Every answer says how many requests are left, and a key has 60 a minute on a service.
- **Reports by API say what was cut.** `limit` goes up to 1,000, `fields` keeps the fields that you want, `after` goes on in a list, and `timezone` lets the days begin somewhere else for one question.
- **Sites by API.** A key can add a site and get its tag, change it, delete it, give it a name of your own, and look after other keys. `whoami` says what a key may do, `/api/v1/sites` lists the sites, and new reports have ad costs, search terms, saved links, exclusions and the plan.
- **People, shared pages and mails by API.** A key can [list, invite, change and remove](docs/people.md#from-a-program) viewers and editors, [make and end shared pages](docs/sharing.md#from-a-program), and choose who gets alerts and summaries. Assistants can do none of it.
- **Sources says "No earlier data" where there is none.** On a young site, "Last 12 months" was held against a year without visits, and everything looked like growth. `get_sources` now gives `totalsBefore`, or says that there is nothing to compare with.
- **An account shows the pages from before somebody signed in.** They counted in its visit, and the timeline left them out.
- **Assistants connect without registering on a service.** An app can be known by an https address, where a document says what it is called and where it may be answered, as the current MCP specification asks for. Those that register go on as before.
- **Raw rows for a warehouse of your own.** A key with the right "Take raw rows" gets visits, events, payments, leads, accounts and subscriptions as lines of JSON, page by page. [The API](docs/api.md#raw-rows-every-night) has a script for every night.
- **Counted differently from now on.** Without consent, an account gets the source of the first visit of its day from the same browser and network. Until now it got the visit in which somebody signed in, so the ad of the morning went without credit for the signup of the afternoon. Accounts that have a source keep it. [Read the numbers right](docs/attribution.md#read-the-numbers-right) says when this can be wrong.
- **Counted differently from now on, too.** Where people do not share accounts, a user id alone is enough: each user is an account. So a site that only ever named users gets its accounts, their source and their payments. Those from before come in by themselves within minutes, on the day on which they signed up, and those who come back are not counted as new. A site that already had accounts goes on as before, but for one thing: what a user did before your server named their account belongs to that account now, so some that had no source get one. [Accounts and users](docs/server.md#accounts-and-users) has the rules, and **Settings → Site** the choice.
- **And so are visits of people who sign in.** `reset` ends the visit of whoever was signed in, and what follows is a new one. Colleagues who work side by side, behind one address and with the same browser, keep one visit each. Until now every change between them began another. A page and the `identify` right after it are always one visit. On a busy server the second could be faster, and then the page counted as the visit of a stranger.
- **Whoever agrees to be recognised takes along the visit they are in, and no other.** Until now, in an app that loads only once, they also took over the visits of others behind the same address, with the ads that brought those.
- **Banners have a channel of their own.** Visits with the medium `display` or `banner`, and with `cpm` when the source is no search engine, stand under Display from now on. From a social network they stay Paid social. Until now they were among Paid search and Other campaign. Visits from before keep their channel. If you bring in what such ads cost, name Display there too.
- **A link to a host of your own does not lead away.** `outbound_link_clicked` counts only what goes to hosts that are not on the list of the site. It also says which page the link led to, unless somebody is signed in.
- **Two things stop counting.** A page in a frame on another host, such as the preview of a website builder, counts only with `data-frames="true"` on the script tag. And `data-frondsight-event` on a form counts when the form is sent, and no longer at every click in it.
- **Links with `?via=anna` are links of partners.** Without a medium, their visits stand in the channel Partner from now on. `?source=` names a source as well, after `utm_source`, `ref` and `via`.
- **A tagged link inside your own site begins no new visit**, also where your site keeps its referrer to itself. Until now such a banner took the credit from the ad that brought the visitor.
- **Assistants that open a page for somebody are no visitors.** Some name themselves in a way that was not recognised, among them Perplexity-User, Claude-User and Google-InspectionTool. They count under Bots only, as the others do. Apps on Android, which were taken for bots, count now.
- **A year in an address stays.** The script wrote `/2026/12/24/care-for-ropes` as `/:id/12/24/care-for-ropes`, as if the year were the number of an order. From now on the page stands under its own address, as in the visits of bots.
- **Links with a code in them stand without it.** The link for a new password that many sites send, such as `/reset/c5f3ab-9b1deb4d…`, is kept as `/reset/:id` from now on, so nobody who reads the pages of a site can open it. Until now a code was cut out only when it stood alone between two slashes. Words beside a code stay: `/product/blue-rope-507f1f77…` becomes `/product/blue-rope-:id`.
- **The first page of an app with addresses such as `/app#/orders` counts once.** Its router adds `#/` to `/app` by itself, and until now that counted as a second view.
- **Revenue says what the money was for.** New payments, renewals, upgrades and refunds stand apart: as figures, in the bars, over time and in the list of the latest payments, on the overview as on Revenue. Without a word from the provider the first payment of a customer is new, and later ones are other payments. So `firstPayments` and `laterPayments` in the API go by the word of the provider: the first payment of a second subscription is a first one now. [How it is told](docs/revenue.md#new-renewals-and-refunds).
- **Without renewals** is a switch on the overview, Sources, Revenue and funnels. It counts new payments alone, in revenue, in what a visitor is worth and in the return on ads, and it stays as you left it.
- **Conversion and the worth of a visitor count from the first visit of all, wherever they stand**: on the overview, Revenue and Buyers, in the reports by API and in the mails about a week or a month. What was sold before the script was on the site has no visitors beside it, so it stays out of both, and beside them stands since when they count.
- **Revenue** shows how many payments there were, the conversion and what a visitor was worth above its chart, and both of its charts can be compared with the period before. Recurring revenue says what a customer from each source or plan is worth, once there are ten of them and five have left.
- `get_payments` lists single payments with what each was for. `get_revenue` and `get_recurring` give their figures over time as well, by day, week or month, and `renewals: false` leaves renewals out of every report about money.
- **Live** shows signups, payments, or everything but pages by themselves, so that they do not go under on a busy site. Payments and what your server sends stay in the list when you filter or follow one visitor.
- The globe on **Live** has a face for each visitor, with what they are doing. Choose a face to follow them, or a country to filter by it.
- **Links for people without an account** show what you tick: the overview with the same cards as your own, the services and campaigns that people came from, Live with its map and globe, amounts for each source, page and country, and filters. Links from before go on as they were, now with whole lists in place of ten rows. An amount stays out where it would tell what one or two customers paid, and a narrowed page has none at all.
- **A link can be changed**, also one that has ended, and keeps its address. A link without a password brings a picture along when somebody posts it in a chat.
- **A shared link** can also show what buyers have in common, as sums.
- **Widgets** for your own website can show two figures below each other, such as visitors and revenue, the last 7, 30 or 90 days or 12 months, and the name of the site.
- **All sites** shows what your sites have together: visitors, people there now, and revenue as one sum for each currency.
- **Live** says how many visits somebody has made, and `get_live` too. Its new setting `log` chooses which events it lists.
- A service has guides, one question each: which channel brings customers who pay, where people stop, why they leave, and what a launch brought. Beside them stand comparisons with DataFast, Plausible, PostHog and Umami, each line with its source and the day somebody looked. They begin with who should stay with the other one.
- A service can show everybody a demo without an account, at `/demo`: every report of a made-up company, up to this minute. `DEMO=on` opens it, and the front page leads there.
- FrondSight can run as a service for many customers, on one server: with backups that go to another place, updates that lose no page view, and commands for whoever runs it. [Running it as a service](docs/service.md) is the runbook.
- Every report follows the same filters now, and they go along with the period from page to page. They can leave out, look for a part of a word, and take several values from a list with numbers. New are service, host, region, city, what somebody ever reached, such as paid, how many visits they had, and every property of your accounts. What a report cannot follow is struck through with the reason, and when nothing fits, the page names the filter in the way. [Filters](docs/filters.md) says what each one asks.
- Filters can be saved as a segment with a name, for everybody who can open the site. On top of the menu stand filters that are ready to use, such as "Customers" and "From ads".
- You find a site as you left it: the period, the figure on the chart, the open tab and the order of each table are remembered for you, and a link always names its period. The tables about sources, leads and revenue can be sorted by each of their numbers.
- Sources also splits by service, host, region, city and whole link, which is the first page with its campaign tags. New columns say what share of the visitors paid and how many payments there were, and a click on a number of new accounts or customers lists them. The page says behind how many of them a visit is known, why not behind all, and what helps.
- Every file to download holds what its page shows, with the same filters. Retention has one too.
- Below "Compare with" stands which days a period is held against. Going through periods is quick: the heading follows every press at once, and several presses in a row load one page. What nobody waits for any more is stopped, in the database too. A report with too much to look through says so, and what helps.
- Whoever signed in counts as one visitor in a period, however many days they came. So on a site with a login the number of visitors is lower than before, and the same on every page.
- The filters `event` and `reached` also find what your server or a payment provider told. Claude and your own code can narrow every report about visitors, accounts and money, and a report refuses a filter that it cannot follow in place of leaving it out.
- More periods: the last 30 minutes minute by minute, the last 24 hours, this week, month and year, the last 3 and 6 months, everything there is, and the same time a year before. Arrows go to the period before and after, a double click on a chart opens one day or one hour, and a star puts a period beside the button.
- Each site has one main figure, such as revenue or an event of your own. Every list of the overview says what its rows brought: leads, signups, customers and revenue.
- Alerts can be about much more: any event or page, a payment, the first one of a customer or a refund, a trial that begins, ends or becomes a customer, somebody who cancels, an account that is likely to pay, and traffic that jumps or stops. With conditions, words of your own, a look at the message before you save, and a list of all that was sent. [Alerts and summaries](docs/alerts.md) says how.
- Alerts and summaries also go to channels in Slack, Discord and Teams, to programs of your own, and as messages to your phone or browser. [Messages](docs/messages.md) says how.
- The summary of a week was written anew, with tables and one thing that is worth a look. There is one of each month too, and one of every morning for whoever wants it. Everybody can stop what they do not want.
- A program can read and change alerts, and an assistant can write one for you to save. An alert about payments has them read every five minutes.
- The page Bots is new: which assistants, search engines and other bots read your site, which pages, and what they looked for in vain. Your own server tells it, by one file or one setting at Cloudflare. A purpose, a company or a single bot can be left out, or only hidden on the page. [Visits of bots](docs/bots.md) has the steps.
- The page `/bots` lists every bot that FrondSight knows, with a search that also takes a whole user agent out of a log. For each one it says who sends it, how to make sure that it is the real one, and which lines keep it out.
- Payments and subscriptions can come from Polar, Paddle, Dodo Payments, Creem, WooCommerce and Shopify too, beside Stripe. [Payment providers](docs/payments.md) has the steps. They were tried against made-up servers only, so compare the totals.
- Notes stand on the chart of the overview: what you write down, releases and commits from GitHub and GitLab, new entries of a feed, posts on Hacker News and Bluesky that link to you, and the first visitors from another site. A note says what the 48 hours after it brought. [Notes](docs/notes.md) says how. GitHub, GitLab, Hacker News and Bluesky were tried against made-up servers only.
- What ads cost comes in by itself: from Google Ads and Microsoft Advertising with a script for your ad account, and from Meta with a token of yours. The files of seven ad platforms are recognised by their columns. Costs and visits that call one campaign by two names can be joined, and the page says so when costs stop coming. None of it has been tried with a real ad account yet.
- Search terms from Google Search Console stand under Sources: clicks, times shown, click rate and position, held against the period before, with an estimate of what each term earned. Connect by signing in with Google or with the key of a service account. It has not been tried with a real Google account yet.
- Settings has a tab "Exclusions": pages, hosts, IP addresses and countries that are not counted.
- Widgets for your own website: who is there now, the last 30 minutes, 7 days or 30 days, as one line to copy. They run no script and set no cookie.
- `data-frondsight-seen="pricing_seen"` on any part of a page counts an event when somebody has scrolled to it. You can say how much of it has to be in sight, and for how long.
- The script is smaller, although it does more: 3 kB for nearly every page. What only some pages need is in a second file, `/f-more.js`, which the first one fetches by itself. If your own server hands out a copy of `/f.js`, put that file next to it.
- A visitor who agreed to be recognised can be one person on several of your domains, before anybody signs in. List them under **Settings → Tracking**, and copy the code again. That page also says when visitors who agreed may count twice, because your site has hosts that are not on the list. [One visitor on several domains](docs/tracking.md#one-visitor-on-several-domains) has the rest.
- The script tag says `async` now, so the code of your page no longer waits for FrondSight when it does not answer. With the tag from before, it could begin only when the script was there or the browser had given up. Only what waits for the window's `load` event still does, as for every script. That tag still counts. For the new one, copy the code again under **Settings → Tracking**.
- For banners that load the script only after a yes, `data-consent="given"` on the tag says so. An id from before is removed when the browser sends Global Privacy Control.
- Visitors can leave themselves out with a button of yours: `frondsight("ignore")` and `frondsight("count")`.
- Sites that come from DataFast can keep their code. One more line, `/f-moved.js`, counts what their pages say to that script here as well. [How it works](docs/tracking.md#pages-that-were-written-for-datafast).
- `data-debug="true"` says in the browser console what became of each message, and `data-hash="all"` counts addresses such as `/#pricing` as pages.
- FrondSight can say how likely each account is to pay, learned from what your own customers did before they paid. It says how good that is, and gives no figure when it is no better than chance. Switch it on in Settings.
- A page "Visits" lists single visits under made-up names, and shows each from its first page on: what was opened and for how long, what was done, and what came of it. It can be switched off for a site.
- Your server hears more: `identify` answers which account, user and visit it was about, and whether the account is new. An event can name a visit and nothing else. `user_id` and `account_id` are read like `userId` and `accountId`.
- A property can hold 255 characters, and the name of a company. Before it was 200, and `company_name` was left out like the name of a person.
- An IP address cannot be an id, however short it is, and IPv6 addresses are left out of properties and paths too. Until now only IPv4 addresses with eight digits or more were recognised. A server that calls its users by their address gets an error that says to send an id of its own.
- **Settings → Tracking** says what arrived and was not stored, with how often: domains that are not on the list, properties that can name a person, ids that are an email address, and visits that your server named and nobody knows. The answer to the script says it too, in the header `x-frondsight-why`. An event whose name starts with `$` is turned away.
- Whoever agreed to be recognised can be erased, by the id in their browser: `visitorId` at `/api/v1/erase`. [How](docs/privacy.md#a-visitor-who-agreed). Whoever sends Global Privacy Control is counted by the day, also when an id comes along.
- Apps on phones can send their screens and events, up to 100 at once and up to 48 hours later, when a phone had no network. [In an app on a phone](docs/tracking.md#in-an-app-on-a-phone) says how.
- Seventeen more guides for putting the script on a site, among them Wix, Squarespace, Ghost, Notion, Laravel, Rails and the builders that work by chat.
- Adding a site takes the address of its website and nothing else. The name, the time zone and the currency are guessed, stand below the field and can be changed there. When there is a site with that domain already, the page says so before it makes a second one.
- The time zone of a site is found by its country, by a large city in it and by the name of today, such as Kyiv or Kolkata, where browsers go on saying Kiev and Calcutta. The line below the field says what time it is there.
- When no visit has come for a minute, **Settings → Tracking** lists what usually keeps it away, in the order in which it is worth looking, with your own domains in it. A text to copy lets a coding assistant look for it in your project.
- Sites with a content security policy find what to add to it, for Next.js, Vercel, Netlify, Nginx, Apache, WordPress and a tag in the page. [Content security policy](docs/policy.md)
- A page that stays open in the evening turns dark together with your computer, unless you have chosen a theme.
- Connecting the same assistant for a second site no longer ends its connection to the first one.
- A page with all sites, each with its visitors, revenue and a small chart.
- Three roles instead of two: a viewer reads, an editor runs sites, and an admin also looks after people, keys and the plan, and can delete a site or what was counted there. Everybody is in for all sites or only for some. One admin is the owner, whom nobody can remove: the first account of an install, or whoever made the workspace. Admins stay admins and viewers stay viewers. [People and roles](docs/people.md) says who may do what.
- Removing somebody asks what becomes of the keys, links and addresses that they made. A key does no more than its maker may do at that moment. Keys from before go on as they were.
- Sign in with a link or six digits by mail, or with Google, and the password can go. **Your account** has all three on every install now, and a button that signs out every device. Whoever uses FrondSight stays signed in: the 30 days begin anew with every day. [Signing in](docs/signing-in.md) says how. No real Google account has been tried yet.
- Whoever has lost their password comes in with a link by mail and chooses a new one, also on an install of their own that can send mail.
- Everybody can put their sites in an order of their own and find them by name, and the picture of each website stands beside it. FrondSight opens with the site that you looked at last.
- A site that sells in several currencies can have all of them counted in its own, by the last rate that the European Central Bank had published before the day. A refund takes the rate of its payment.
- The script can come from a name of your own, such as `stats.example.com`, so blockers that stop other domains no longer hide your visitors. It takes one DNS record and works with every site builder. **Settings → Custom domain** shows the record, waits for it and gets the certificate. An install of your own sets `OWN_DOMAIN_TARGET` for that. [Visits through your own domain](docs/own-domain.md) says how.
- Where no DNS record can be made, a site can pass the script and the visits on by itself. There is a text for each of twenty kinds of server, among them Laravel, Django, Flask, FastAPI, Rails and Firebase, and a button that tests whether visits arrive. The texts that you copied earlier go on working.
- The front page of a service asks for the website right away. It names every website builder and payment provider that FrondSight works with, says what else is in it, and answers what people ask before they sign up. Whoever runs the service can add a live example (`EXAMPLE_LINK`), a page that says whether it works (`STATUS_URL`) and a few words of their own (`OPERATOR_LETTER`). [The public pages](docs/service.md#the-public-pages) says how.
- Within a day after the update everything is read once more from Stripe and every other connected provider, and earlier revenue can change: a first payment after a trial counts as new, an upgrade in the middle of a month does not, and disputes that you lost are taken off.
- The overview of a site can be shared by a link, for people without an account. It shows sums and never single people, and amounts of money only when you tick that. It can have a password and a last day, and it ends at once when you say so.
- Your history can come along from DataFast, Plausible, Google Analytics, Umami or a table of your own, and can be taken back. [Bringing your history](docs/history.md) says how, and what sums of a day cannot tell. DataFast and Google Analytics were tried against made-up servers only.
- Regions and cities stand beside the countries, and every report can be narrowed to them, once the file for places is there: `PLACES=dbip` fetches it. [Regions and cities](docs/hosting.md#regions-and-cities) has the rest, and **Settings → Server** says whether it works.
- The page Live is new: who is there right now, on a map or a globe, what they do, and the last eight hours. It also fills a screen on the wall.
- On Vercel and other hosts that put the app to sleep between two requests, a page no longer hangs after a pause on a connection that is gone, and an instance that falls asleep while it starts holds up no other one. [Hosting](docs/hosting.md#on-vercel-or-another-serverless-host) has the steps.
- A connection pooler is recognised by its address, and also where the database of Supabase switches a setting off that FrondSight looked at before.
- Saving channel rules or bringing in costs no longer holds up visits on a site with a long history. The history is sorted in small steps, and goes on after a restart.
- Reports of a site with a long history are faster when they are filtered by page or event.
- Journeys are drawn on small phones too, also with five or six steps.
- A chart by the hour shows the night in which the clocks change as it was, with 25 hours or with 23.
- An alert no longer comes twice for the same account when old events were deleted in between.
- One payment that comes from your own server or database and from Stripe or another provider no longer goes unnoticed. Settings, Payments says how many count twice, and one click counts them once. [Counted twice?](docs/attribution.md#counted-twice) says how.
- Whoever pays is a customer, also without an account in your product, and the visit behind the payment is found in more ways: by a mark in the metadata of a checkout, a payment or a subscription, and by the number of the checkout that a buyer comes back from. Whoever buys twice in one visit is one customer, also as a guest. A checkout that names an account and a user ties the two together, as a message from your server does.
- With `data-payments` on the script tag, more than links takes the visit along to Stripe, Polar and Paddle: Stripe's buy button and pricing table, buttons that open a window over your page, and forms. `frondsight("pay", link)` does the same for a button that opens the payment page by script. [How a payment finds its visit](docs/payments.md#how-a-payment-finds-its-visit) lists every way.
- Every payment provider has its row in one place, **Settings → Payments**: how it is doing, what to do about it, and a button that reads everything again. The row also says how many purchases have no known visit, and why.
- Where one account at Stripe, Polar or Paddle takes the money of several sites, each of them can count only some of its products. What you untick leaves, and comes back when you tick it again. The list is for whoever gave the key, and for editors and admins who are in for all sites.
- A program can connect a payment provider, disconnect it, have everything read again and count payments once that come twice. [From a program](docs/payments.md#from-a-program) says how.
- One click leads from an account, a visit, Live, Revenue and a message about a payment to the customer at your provider.
- Payments are asked for every minute while somebody looks at Live, and the page says until when they are known. A webhook of Stripe without a key also counts payments from a form of your own, and the settings name the events that it misses.
- A key of another account asks first whether the payments of the former one stay or go.
- An assistant can ask with `get_payment_connections` how every payment provider is doing.
- An order in WooCommerce or Shopify that was paid through your own Stripe account counts once when both are connected. Until now it counted twice.
- A trial counts as won when its first payment is here, and no longer because the provider calls the subscription active. Until now somebody who left with the trial, or whose card was empty, could look like a new customer in funnels, alerts and recurring revenue.
- Erasing an account or a person takes along every page of their visits. Pages that did not say who was signed in stayed there without a name.
- Whoever was erased stays away with their payments too. Those of a buyer without a number at the provider could come back without a name when it was read again.
- A table of yours can name its subscriptions and customers by their ids at any payment provider, and not only at Stripe. A subscription at Paddle, Dodo Payments or Creem that also stood in your table counted twice, and is put right after the update.
- Events says which payment provider an event came from, also when that is not Stripe, and splits payments by product before the number of the customer.
- The documentation can be read in the browser, under `/docs`: by everybody on a service, and on an install of your own by whoever is signed in. It has a search, the lines to copy carry your own address and the id of your site, and every report and address of the API has a page with all its fields and a form that asks for your own numbers. An assistant gets each page as Markdown, and beside [Claude](docs/claude.md) there are steps for ChatGPT, Codex and Cursor. [All chapters](docs/README.md).
- Help is new in the menu. It says what the open page is for, leads to its chapter, searches the docs, shows what is new, and begins the mail to whoever runs FrondSight for you.
- A report that is asked for a day that does not exist, such as 2026-02-31, says so. Until now it took 3 March for it.
- A server for running FrondSight as a service gets ready by itself from one file, and `./service.sh setup` asks for the rest and tries each answer at once. Until you let strangers in, the public pages say that the service is being set up. `./service.sh ready` says what is still missing. [Running it as a service](docs/service.md#the-first-start) has the steps.
- **Events have names, notes and colours of your own**, which stand wherever the event does, and you can hide those that are in the way. The page Events draws up to eight of them in one chart and says what share of your visitors and accounts did each. The page of an event shows all its properties at once and has a menu for what comes next. [Events](docs/events.md) has the rest, also for programs.
- **Funnels say what each step brought in**, and open at every step: who stopped there, who came that far, where they came from and the visit of each. A step can match a page in five ways and on one host, stand for every payment, or ask for something that did *not* happen. Funnels can be put in order and switched off, and a program can save and change them. A funnel of visitors that ends in a payment, or in anything else that no browser sends, now says why it shows nobody. [How](docs/funnels.md)
- **Trial went on to pay** can be chosen wherever Paid and Renewed can: as a step of a funnel, as a goal, in a filter and in an alert. Alerts about Paid, Renewed and Refunded now hear of what a payment provider tells, and not only of an event of yours that is called the same.
- **A page about buyers.** It shows where the people who pay come from, what they did before, when they pay, how long they take, who comes back and who may be next. Assistants and programs ask `get_buyers`. See [What makes people pay](docs/buyers.md).
- **An account from its first visit to today.** Its page shows half a year day by day, how long it took to sign up and to pay, and everything it did visit by visit, for everybody or for one of its users. All of it can be copied as text. Accounts can be narrowed to customers, subscribers, trials and those who cancelled, and found by their users.
- **Find a visit, an account, a user or a browser by its id** under Visits. With one event in the filter, the list says when it happened and how long that took. From an event and from a funnel you get to the visits behind them.
- **The way to something.** Journeys can end at a page or an event and show the steps before it, in the app and with `end` in `get_journeys`.
- **How likely somebody is to pay stands beside their visit too,** on Visits and Live, with what they could bring. Visitors without an account get a word only where enough earlier visits like theirs were followed.
- On a service, the page of the plan says what fills the month: which site, which kind of event and which event of yours, on a chart that climbs to the plan and shows where the month leads. The mails about a month that fills up name what took most of it, and the one before a trial ends says what FrondSight saw and which size holds that.
- A launch is no longer cut off in the middle. Once a year, when a month goes beyond three times the plan, the visits to your sites are counted up to ten times the plan without a click.
- For whoever runs a service: plans are called by the events that they hold. Sizes of 2, 5 and 10 million events a month have a price, and are sold after `deploy/hosted/try-size.sh` has tried them under full load on a server of its own. [Selling a larger size](docs/service.md#selling-a-larger-size) says how.
- **Fake visits in a rush are left out.** When thousands of visits begin at once, from one place, and nobody stays, FrondSight counts only those who really look at the page. It goes on and off by itself, and **Settings → Exclusions** turns it on or off by hand. An alert can say when it goes on.
- **Visits can be removed** under **Settings → Exclusions**, by period, source, country, page and host, and one event can be deleted between two days on its own page. Both are counted first, and an admin confirms them with a name.
- Pages under **Exclusions** are compared as the reports show them, so `/orders/:id` leaves out the pages of all orders.
- Programs have `leave_out`, `remove_visits`, `delete_events` and `list_exclusions`.
- **Payments from any provider, sent by your server.** `/api/v1/payments` takes payments, refunds and trials, also without an account or a visit, and what was written for DataFast works there as it is. `/api/v1/subscriptions` takes how a subscription stands now, for recurring revenue. [From your own server](docs/payments.md#from-your-own-server) has examples.
- **A payment can be taken out of the numbers,** such as a test: one on Revenue or on the page of its account or visit, or many under **Settings → Payments**. What your server sent is deleted. What a provider tells of stops counting, also when everything is read again, and can count again, one by one or all at once. Programs have `DELETE /api/v1/payments` and `delete_payments`.
- **`/api/v1/events` refuses `refunded: true` with an amount above zero.** Until now it counted as income. Send the amount below zero, or the refund to `/api/v1/payments`.
- **A renewal that your server sends brings no new customer,** also when it is the first payment that FrondSight hears of. Until now it counted as one, and its amount as a first payment.
- **One currency for every sum.** A new site converts payments in other currencies by the rates of the European Central Bank. Where a site does not, Overview, Sources, Revenue and All sites say how much is missing, with the button that converts it. Before the currency of a site changes, a question says what is counted anew.
- **Conversion and Per visitor stand side by side** at the end of the second row, whatever the chart draws, and count from the first visit on. Pages per visitor is new in the first row. Rest on a figure to read what it means, click a day to keep all of its numbers open, and find ten rows in each list, a thousand in the full one.
- One key chooses the period: **T** for today, **W** for 7 days, and more under **?**. A round arrow reads the numbers again. The theme can go back to following your system.
- **What made a day unusual.** A day with far more or far fewer visitors than usual gets a mark on the overview, and its box says which source, page or country made it so. Any point of the chart opens the notes of its days.
- **Search terms on a visit.** With Search Console connected, a visit from Google shows what people typed most often who came to the same page. It never claims to know what this person typed.
- **Bots compared.** Tick companies, single bots or pages on the page Bots, and each gets a line of its own.
- **More about bots for programs.** `get_bots` has the fetches over time and works for one page, `get_bot_pages` lists up to 1,000 pages and goes on, `save_bots` changes what is counted, and `get_plan` says how much of the month's room for bots is taken.
- **The return on ad spend stands among the first figures.** It is written as `1.42x`, with its change against the period before, on the overview, on Sources and on Revenue, and it is in `get_overview`. It holds against each other only days of which both are known: costs from before your first visit are left out, and what a channel earned before its first cost. The page then says how much that is.
- **Tell your ad account who became a customer.** Under Sources, Ad spend, an admin can switch on that the click ids of Google and Microsoft are kept for visitors who agreed. From them comes a file for Google Ads or Microsoft Advertising, on the page and at `/api/v1/export/conversions`. [What ads cost](docs/ads.md#which-clicks-became-customers) has the steps.
- **Count only some campaigns of Meta.** Whoever chooses the ad accounts can tick the campaigns too, for an account that runs ads for several products. Without that, all of them count as before.

## 0.2.0, 22 December 2026

**Where customers come from**

- A Sources page: visitors, signups, new customers, revenue, ad spend and return, by channel, campaign, referrer, first page, country or device. A click narrows it down.
- Revenue is traced to the visits before it, in six ways that stand next to each other. The usual way to a first payment, how long it takes and how many visits.
- A builder for campaign links, ad spend from a file, by hand or over the API, and your own channel rules.
- Visits can be tied to a signup on your server or to a Stripe payment, without a sign-in in the browser.
- Ads are recognised by the mark their platform puts on the link. That also works on iPhones, where Google leaves out the mark that was looked for before. Such clicks counted as free search, and ads on TikTok, LinkedIn, X, Reddit and Snapchat as unpaid visits.
- An ad that names its campaign only by a number gets the name from the ad account, along with the costs, or from you. A line to paste into Google Ads, Microsoft Advertising, Meta, LinkedIn and TikTok makes every ad say where it belongs.
- Links tagged with `paid_search`, `cpa`, `banner` or a site such as `facebook.com` landed in the wrong channel. New visits are sorted right, and earlier ones keep the channel they were given.
- Campaign tags are written in one way: lower case, with a dash for a space. Names stored before are changed too.

**Stripe**

- One key that can only read is enough. Every payment, refund and subscription since your first day comes in, also the payments through a form of your own, and every 30 minutes what is new. The webhook is still there for who wants to know at once.
- A payment finds its account by any id in Stripe's metadata that FrondSight knows, and earlier payments follow when you add one later.
- A payment or a renewal no longer counts as activity. A customer who only pays is quiet, and the alert says so.

**Recurring revenue**

- What subscriptions bring in a month, and what changed: new, came back, upgraded, downgraded and lost, with how many stay and what a customer is worth. By plan, by source, or by anything you know about the account.
- Subscriptions can also be read from a table in your own database, for customers you invoice yourself or who pay through another service. The price is in the row, in a table of plans, or written down on the page. One that is in Stripe too counts once.
- What comes next: trials that end, subscriptions that will end, and late payments.
- Sources shows what the new customers of each channel and campaign are worth a month. The weekly message, the page of an account, the downloads and Claude have it too.

**Leads**

- One attribute on a form, a phone number or a button counts who asks for something: `data-frondsight-lead="Demo request"`. Around a calendar or form from Calendly, Cal.com, HubSpot, Typeform or Tally it counts when a time is booked or the form is sent. A builder writes the tag and shows the first lead as it arrives.
- A Leads page: which campaigns bring them, how many sign up and how many pay, how long that takes, and what one costs in ads.
- A table with requests in your own database becomes leads too, with what became of each and which account it is now.
- A lead is followed to the customer by its visit, by a message from your server with the id of the request, or by hand for somebody who called. An account without a source takes the one of its lead.
- Leads are on Sources, the overview, the page of an account, in the weekly message, the downloads and for Claude.

**Funnels**

- Suggestions made from your own events, and live numbers while you edit.
- Who stopped at each step, what they did instead, what goes together with finishing, the trend, and a split by channel or by what you know about the account.
- Funnels from an anonymous visit to a paying account, in order or in any order. An alert in one click from a step.

**Set up**

- A database is connected by picking tables on a screen, with a preview of real rows. Writing the mapping by hand still works.
- A database that was disconnected and is connected again carries on where it was. Its events used to count twice.
- Rows whose `updated_at` is empty until somebody changes them are read as well. They were left out without a word. If you connected such a database before, its card says how many. Open **Manage → Change what is read** and save it once.
- A list on the first page leads through the setup. Code to paste for eleven kinds of websites, and a prompt for coding assistants.
- **Settings → Server** looks up what usually goes wrong with an installation.
- With `DOMAIN` in `.env`, `PUBLIC_URL` is no longer needed.
- With `PUBLIC_URL`, forms work behind a proxy that changes the host. Without it, they say what to change.

**Also new**

- An Events page.
- Visitors with an ad blocker are counted when FrondSight runs on another domain than the site. The script sent its messages in a way that the common block lists stop without a word. It now sends them without cookies, too.
- Where an address is itself a key, such as a booking link, a page can [say what to count](docs/tracking.md#addresses-that-hold-a-secret) in its place. Then only the domain is read from the address bar.
- With ids that are numbers, `identify` sends one message instead of one for every call.
- Claude and other MCP programs can sign in instead of using a key, and read more reports.
- Visits and events can be deleted after a time you choose.
- Behind Cloudflare, visitors are told apart without a setting. The bundled Caddy answers on IPv4 only, because Docker hides who comes over IPv6 and all of them counted as one visitor.
- Stripe now suggests a payload format that holds no amounts. The steps name the right one, and when the other arrives, both Stripe and the settings page say so.
- Amounts in Ugandan shillings are no longer a hundred times too high, and a partial refund counts once even when Stripe leaves out the total before it.
- A changed setting, such as a domain that was let in or a new Stripe secret, reaches the tracking endpoint at once. It took up to ten seconds.
- Behind a connection pooler, such as the ones of Supabase and Neon, a slow query stops at the same limit as anywhere else, and long reports are no longer slowed down by Postgres compiling them.
- Reports stay under three seconds with two million events.

**Security**

- One crafted request could keep the server busy for minutes. Everything that searches text from outside now has a limit.
- Visitors could choose the address they were counted under. Only the addresses added by your own proxies are believed now.
- Databases that use a certificate of their own were refused, and others were read without encryption and without a word about it. Both are fixed, and an open connection is pointed out.
- What was erased cannot come back from a synced database or an open tab.
- Properties with Swedish names for personal data, such as `telefonnummer`, and texts over 200 characters are left out before anything is stored.

If you ran 0.1.0 on a public address, update.

## 0.1.0, 22 December 2026

The first version: website and product analytics, funnels, retention, journeys, accounts, revenue from Stripe, reading from your own Postgres, alerts, a weekly summary and reports for Claude.
