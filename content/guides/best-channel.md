---
title: Which channel brings customers who pay?
description: Divide what the customers of a channel paid by the visitors it sent. What you need for that, how to do it, and what no tool can tell you.
day: 2026-12-24
order: 1
---
Divide what the customers from a channel paid by the number of visitors it sent. Where that figure is highest your next hour is well spent, and in most lists of visitors that channel stands far down.

For this, every payment has to find the visit that led to it. That is where counting usually breaks off: up to the signup there is a browser, afterwards there is a customer, and nothing ties the two together.

## What you need

- [The script](/docs/tracking) on your website. It notes where each visit came from.
- One line after the sign-in that says [who is signed in](/docs/tracking#say-who-is-signed-in). It ties the visits to the account. Where nobody signs in, as in most shops, [the checkout can take the visit along](/docs/selling).
- Your payments, from [Stripe](/docs/server#stripe), from [another provider](/docs/payments) or from [your own server](/docs/server).
- [Tags](/docs/tracking#campaign-tags) on every link that you put into a newsletter, a podcast or an app. Such programs do not say where a click came from, so without tags it counts as direct.

## Step by step

1. Open [Sources](app:/sources?by=channel&range=90d) with the last 90 days. People pay weeks after their first visit, so last week says nothing yet about the visitors of last week.
2. Sort by [Per visitor](app:/sources?by=channel&range=90d&sort=each). That is what the customers from a channel paid, divided by its visitors. Turn on [Without renewals](app:/sources?by=channel&range=90d&sort=each&renewals=without) to count only their first payments, so that a channel with many old customers gets no head start.
3. Look inside the channels that stand on top: [by service](app:/sources?by=service&range=90d), such as Google or ChatGPT, or [by campaign](app:/sources?by=utm_campaign&range=90d).
4. Give the credit to [the last visit](app:/sources?by=channel&credit=last&range=90d) in place of the first. Channels that shrink introduce people and leave the closing to others. Channels that grow do the opposite.
5. Read the line above the table. When it says "We know the visit behind 41 of 46 new accounts", five are missing from everything below it. **Why not all?** says what helps, and that comes before you move any money.

## How to read it

The demo is a made-up company with a subscription. About ten times as many people come directly as through its emails, and still each visitor from an email is worth more than any other. A list of visitors would have hidden that channel near the bottom.

Its ads on social networks bring more leads than any other channel and hardly ever a customer. Whoever counts leads puts more money into them. Whoever counts payments stops.

Then look at how many customers stand behind a figure. Three are few, and the fourth can turn the order round. Signups are more numerous and come sooner. If both columns say the same, act on it. If they do not, wait a month.

## What it cannot tell you

Somebody who heard of you from a friend and typed your address counts as direct. No tool sees the friend. Ask one question at the signup, "How did you hear of us?", with an empty field, and read the answers beside this table.

Which of several visits deserves the credit is an agreement and not a measurement. A channel that stays near the top whichever way you choose is one you can rely on. [All the ways, and what each is good for](/docs/attribution#which-visit-gets-the-credit).
