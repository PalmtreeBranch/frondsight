# What people type at Google

Google tells a website that somebody came from its search, and not what they typed. Google Search Console knows the terms, as sums. When you connect it, **Sources, Search terms** shows them: clicks, times shown, click rate and position, each held against the period before, by term, page, country and device.

FrondSight may only read. It asks Google when somebody opens the page, and keeps the answers for a day at most. Everybody who may see the site sees the terms. They are not on shared pages and not in downloads. Programs and assistants get them only when whoever connected it switches that on, beside the connection.

This was tried with a made-up Google only, not with a real account yet.

## Connect

An editor or an admin does this under **Sources, Search terms**.

**By signing in.** Choose **Connect Search Console**, pick the Google account that has your property, and agree. The property that fits the domains of your site is taken. If none fits, choose one from the list. The connection stands on the account of whoever made it, so it ends when that person can no longer open the site.

**With a key.** This works on every install, and does not depend on a person:

1. In Google Cloud, open a project, and switch on the **Google Search Console API** under APIs and services.
2. Under **IAM and admin, Service accounts**, make an account. It needs no role.
3. Open it, then **Keys, Add key, Create new key, JSON**, and paste the whole file into FrondSight.
4. FrondSight shows the address of the account. In Search Console, open your property, then **Settings, Users and permissions, Add user**. Paste the address and choose **Restricted**. When Google does not find the address yet, wait a few hours.

**Only what belongs to the site is shown.** An account at Google can often read other websites too, and a property can hold more than one. FrondSight shows the terms of the domains that your site had when it was connected. The terms of a domain that is added later are left out, and the page says so, until whoever connected it presses **Take it in**.

## What each term earned

At pages stand our own numbers: what visitors from Google's search brought who arrived there. At terms stands an estimate, because Google tells nobody who typed what. What a page brought is shared out over the terms that led to it, by their clicks.

An example: a page brought 700 euros, and in the same days it got four clicks for one term, one for a second and two for a third. They get 400, 100 and 200 euros. What no term can be named for stands in the last row, so the column adds up to what Google brought.

## On a single visit

Google does not say what one person typed. On a visit from Google's search, FrondSight shows up to three terms that brought the most people to the same page over the last 28 days, each with ten clicks or more. They go by the page alone. The day, the country and the device of the visit play no part, because with these a guess about many would become a statement about one. When there are too few clicks, nothing stands there.

You see them on the page of the visit and nowhere else: they are not in *Copy as text*, in the API, in files or on shared pages.

## Why the numbers differ from yours

- Google counts clicks, and FrondSight counts visits and visitors.
- Google's days begin at midnight in California.
- Google counts two to three days late. The page says until when the numbers reach.
- Google leaves out terms that few people typed. They are in the last row.
- Google keeps 16 months.
- Google cannot filter by browser, channel or most other things. The page says which filters do not count.

## For whoever runs FrondSight: signing in with Google

People can sign in once this install has a client at Google. Without one, the key above works.

This is another client than the one for [signing in to FrondSight with Google](signing-in.md#for-whoever-runs-frondsight-signing-in-with-google), and a project of its own at Google.

1. In Google Cloud, make a project for this, and switch on the **Google Search Console API**.
2. Under **Google Auth Platform**, fill in the name and an address for questions. Choose **External** if people outside your organisation will connect.
3. Under **Data access**, add the scope `https://www.googleapis.com/auth/webmasters.readonly`.
4. Under **Clients**, make one of the type **Web application**. As the address to return to, enter `https://<your address>/api/google/search/callback`. The page Search terms shows it, ready to copy.
5. Put the id and the secret into `.env` as `GOOGLE_SEARCH_CLIENT_ID` and `GOOGLE_SEARCH_CLIENT_SECRET`, and start FrondSight again.

`PUBLIC_URL` has to be set, with https and a real name. While Google has not checked your app, a permission ends after seven days if the app is in testing, and people see a warning otherwise. For a service with customers, ask Google to check it.
