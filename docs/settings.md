# Settings

**Settings** stands at the end of the menu and belongs to one site. An admin or an editor changes what stands there. A viewer sees the script, how the payments are doing and the way to connect Claude. [Who may do what](people.md#three-roles).

Three fields are worth a look on the first day: the time zone, the currency and the signup event. Every report depends on them. The time zone is found by a city or by the country, and the line below it says what time it is there.

## Site

**Add a site** stands in the list that opens at the name of a site, at the top of the menu. A new site asks for the address of your website and nothing else. Its name, the time zone, the currency and your word for a customer are guessed. They stand below the field, where **Change** opens them, and all of them can be changed later. For an app without a website, open them and leave the domains empty.

| Field | What it does |
| --- | --- |
| Name | Stands in the menu, in messages and on pages that you share. Rename a site whenever you like. Its id stays, so the script on your website goes on as before. |
| Domains | Where visits may come from, each with everything below it: `example.com` lets `app.example.com` in as well. Visits from elsewhere are ignored. Leave it empty to accept any. |
| Time zone | When a day begins. Past days are cut anew as well. |
| Currency | In what every amount is added up. Payments in another one are converted into it, unless you switch off **Count other currencies as well** ([how it converts](payments.md#several-currencies)). |
| What is a customer called? | Company, team, shop, member. The menu and the reports use your word. |
| Do several people share one account? | Found out by itself, until you choose. Where nobody shares one, [each user is an account](server.md#accounts-and-users). |
| Signup event | The event that you send when somebody signs up. It gives an account its first day and ties it to the visit before. Change it before the first signups arrive, because it holds for those that come after. |
| Property shown with the id, and the link to a customer | Make [a list of accounts](accounts.md) easier to read. |
| Main figure of the overview | What visitors are held against: revenue, signups, leads or an event of yours. Everybody can choose another one while they look. |
| Keep visits and events | Older ones are deleted. Payments, leads and accounts stay. |
| A subscription that ends soon after it began | A test that ended the same day looks like a customer who left. This leaves it out. |

Below the form you switch [the score](score.md) and [single visits](visits.md) on or off, bring [the history of another tool](history.md) along, and delete the site.

## The other tabs

| Tab | What you do there |
| --- | --- |
| Tracking | Copy the script, read [the guide for your platform](install.md), and make keys that can only send. |
| Custom domain | Let the script come from [a name of your own](own-domain.md), so that fewer blockers stop it. |
| Database | Connect [your own Postgres](database.md). |
| Payments | Connect [Stripe](server.md#stripe) or [another provider](payments.md), and choose [which products count](payments.md#one-account-for-several-sites) when several sites share an account. |
| Exclusions | Leave out [your office, your test pages or a country](tracking.md#leave-your-own-visits-out), hold back [fake visits](tracking.md#fake-visits-in-a-rush), and [remove visits](tracking.md#remove-visits-that-were-counted) that were counted already. |
| Bots | Let your server tell [which bots read your pages](bots.md), and [leave out or hide](bots.md#what-is-counted) the ones that do not matter to you. |
| Sharing | Make [a link for people without an account](sharing.md), or a figure for your own website. |
| Claude | Connect [an assistant](claude.md), and make keys that can only [ask for reports](api.md). |
| Notifications | Say where [alerts and summaries](alerts.md) go, and [set up the places](messages.md). |

## Team

On an install of your own, this tab lists everybody who may sign in. An admin invites somebody by entering an address, and gets a password to pass on, which is shown once. They see all sites, or only those that the admin ticked. [People and roles](people.md) has the rest.

On a service there is no such tab, because people belong to [the workspace](#workspace) there. How you sign in, and which phones and browsers get your messages, stands on [your account](#your-account).

## Server

On an install of your own, this tab looks up what usually goes wrong when FrondSight is put online. It checks the address, https, whether visitors can be told apart, mail, the database and the version. Open it after every change to the proxy in front.

[Hosting](hosting.md) has the rest.

## Workspace

On a service your sites belong to a workspace, which has a page of its own in the menu. [Three roles](people.md#three-roles) say what somebody may do there: a viewer only reads, an editor changes settings, and an admin does the rest.

### Plan and invoices

**Workspace → Plan** shows how long a trial runs, how many events came in this month, and how many the plan holds. An admin chooses, changes or cancels the plan there. **Invoices and payment** opens the page at Stripe with the card and every invoice.

A cancelled plan runs to the end of the time that is paid. The page **Pricing** says what counts as an event, what happens in a month with more of them than the plan holds, and how long your data is kept when you leave.

### People and invitations

Under **Workspace → People** an admin invites a colleague, changes what somebody may do, or removes them. The invitation comes by mail and works for seven days. [People and roles](people.md#let-somebody-in) says what goes on without them when they leave.

### Your data

**Workspace → Data** is for taking everything along as files, erasing one customer or person, and deleting a site or the whole workspace. It also keeps the agreement that you accepted.

## Your account

Under **Your account** you say [how you sign in](signing-in.md), put your sites in an order, stop the mails of a site, choose the numbers of every morning, and have this phone or browser get messages.

On a service your account belongs to no workspace, so you can be in several. There you also change your email address, leave a workspace, and disconnect an app that reads in your name. Deleting the account takes your address and your place in every workspace away at once. The data of your sites stays with the others there. If nobody else is an admin, make somebody one first, or delete the workspace.

**Dark theme** stands in the menu behind your address, on every install. It counts for the browser you choose it in. Before you choose, the pages look as your system does.

## Help

**Help** at the end of the menu says what the open page is for, and searches these pages. When that is not enough, it begins a mail to whoever runs the service. The page you came from and your site stand in it already.

A server without an address for such mails leads to an issue at GitHub instead. Everybody can read that one, so it names neither your site nor your workspace.
