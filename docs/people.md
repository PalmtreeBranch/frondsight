# People and roles

Who may open which site, and what they may do there. Somebody who only wants to look at one overview needs no account. For them there is [a link](sharing.md).

## Three roles

| | Viewer | Editor | Admin |
| --- | --- | --- | --- |
| Read every report, with single visits, accounts and revenue | Yes | Yes | Yes |
| Connect Claude or another assistant, which reads for them | Yes | Yes | Yes |
| Write and delete notes, bring in what ads cost | | Yes | Yes |
| Change funnels, [segments](filters.md#segments), alerts, channel rules and the settings of a site | | Yes | Yes |
| Connect databases, payments, ad accounts, Search Console, a custom domain and the numbers of another tool | | Yes | Yes |
| Choose where messages go, make links and widgets | | Yes | Yes |
| Add a site | | Whoever is in for all sites | Yes |
| Make keys, for what they may do themselves | Yes | Yes | Yes |
| Change and end the keys of others | | | Yes |
| Download everything about a site, on a service | | | Yes |
| Erase a lead, an account, a person or a visitor | | | Yes |
| Delete a site, or take out visits, events and payments that should not count | | | Yes |
| Let somebody in, change what they may do, remove them | | | Yes |
| The plan of a service, and how long visits are kept | | | Yes |

Where somebody may not do something, the button is not there, or the page says that an admin has to do it. It names the owner, whom they can ask.

## All sites, or some of them

Everybody is in for all sites, also for those that come later, or only for the ones that an admin ticked. That suits a client who should see their own site and no other.

Whoever is in for some sites finds no trace of the rest: not in a list or a total, not in a message, and not with a key or an assistant of theirs. They do not see who else works there either, apart from the owner. A note tells only those who are in for all sites who wrote it. An editor also sees the addresses of whoever may open the same site, to choose who gets its messages. An admin is always in for all sites.

A site that is deleted leaves every list. Somebody who was in for that one alone sees nothing any more, until an admin gives them another.

## What a connection may show

What you connect to a site can often read more than that site. Whoever looks after one site does not get to the rest by it:

- **Search Console** gives the terms of the domains that the site had when it was connected. One that is added later is left out until whoever connected it takes it in. The other websites of their account are shown to nobody else.
- **Ad accounts at Meta** are chosen by whoever connected Meta, or by an editor or an admin who is in for all sites. Others see those that are read.
- **A payment account that sells for several sites** counts in full until somebody [chooses its products](payments.md#one-account-for-several-sites). Whoever connected it can do that, or an editor or an admin who is in for all sites. Others see the payments that count, and not what else is sold.
- **Databases of an install of your own** are connected by an editor or an admin who is in for all sites. Whoever is in for some works with those that are connected to these, and can pick any table in them.
- **Addresses in your own network**, for a feed, a shop, messages or the test of a custom domain, are entered by an admin on an install of your own, and by nobody on a service.

## The owner

One of the admins is the owner: whoever made the workspace, or the first account of an install. They may do what every admin may. The difference is that nobody can remove them or change their role. On an install of your own, no other admin can set a new password for them either.

Only the owner can hand this over, to another admin and with their own password: **Make owner**, in the menu beside a name. On a service all admins get a mail about it. The one before stays an admin, and can be removed from then on.

When the owner is gone:

- On an install of your own, `docker compose exec app node scripts/frondsight.ts owner you@example.com` makes you the owner.
- On a service, write to whoever runs it.

## Let somebody in

**On a service** this is on the page of your workspace, under **People**. Enter an address, choose the role and the sites, and send the invitation. It works for seven days, and only for that address. Whoever has an account signs in with it, because one account can be in several workspaces. Everybody else chooses a password first, or comes in [with Google](signing-in.md#with-google). **Settings → Sharing** of a site leads to the same form, with that site ticked.

An open invitation stands in the list of people. It can be sent again or taken back, and it counts as one of the 50 people that a workspace has room for.

**On an install of your own** this is under **Settings → Team**. Nobody gets a mail. You see a first password once and pass it on, and they change it under **Your account** after signing in.

## Change or remove somebody

Both count at once, also for somebody who is signed in at that moment.

What somebody made can go on without them: a key still opens, a link still shows, an address still gets messages. So the question before it lists all of that, with where it counts and when it was used last. What stays ticked ends. What you leave unticked goes on in your name, and a key does no more than it did before.

- **A key does what its maker may do at that moment.** When an admin becomes a viewer, a key of theirs that sent events is refused from then on. When somebody loses a site, their keys and connected apps lose it too. An old key whose maker nobody wrote down goes on as it was.
- **Notes, funnels and a custom domain** stay. They belong to the site.
- **Connections to payments, databases and ad accounts** stay as well. Whoever made one knows its key or password. To shut them out, make a new one there and connect again.
- **Alerts and summaries** stop coming to them, by mail and on their phone.
- **The connection to Search Console** ends when it stands on their Google account.
- **A channel in a chat** has members of its own. Look whether they can still read it.

On a service somebody who is removed keeps their account, because it can be in other workspaces. On an install of your own it is deleted.

Nobody can change or remove themselves, so there is always an admin.

## From a program

A program looks after viewers and editors with [a key](api.md#get-a-key) that has the right "Manage people". Only an admin can make one, it opens every site, and it stops working when that admin loses the role.

```bash
curl https://analytics.example.com/api/v1/changes/invite_person \
  -H "Authorization: Bearer $FRONDSIGHT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"email":"ben@example.com","role":"viewer","sites":["acme"]}'
```

| To do this | Ask |
| --- | --- |
| See who is in and who is invited, with the id of each | The report `list_people` |
| Invite somebody | `invite_person`, with `email`, `role` and `sites`. Without `sites` they are in for every site, also new ones. |
| Give somebody another role or other sites | `change_person`, with their `id`, and `role`, `sites` or both |
| Remove somebody | `remove_person`, with their `id` |
| Take an invitation back | `withdraw_invitation`, with its `id` |

- **Admins and the owner are left alone.** No key makes, changes or removes one, so it cannot be turned against whoever made it.
- **What somebody made ends with their place**, unless you send `"keep": true`. Then all of it goes on in the name of whoever made the key. With `"dry": true` nothing happens, and the answer names what would end.
- **A script can run twice.** Who is in already or invited already gets no second mail, and the answer is 409 with `taken`.
- **Assistants cannot do any of this**, and are not told who works with you. They read words that visitors made up, and one of those could ask for it.

On an install of your own nobody is invited by mail. Add people under **Settings → Team**. The rest works there as well.

## Leave

On a service anybody can go by themselves: **Your account**, **Workspaces**, **Leave**. Their keys end, because they know them. Links and addresses that others use go over to the owner. The admins get a mail that lists both.

When the owner leaves, the admin who has been there the longest becomes the owner. The only admin cannot leave. They make somebody else an admin first, or delete the workspace.

## Your own order of sites

Everybody has their own, and nobody else sees it. It is under **Your account**. Drag a site to its place. With the keyboard, the space bar takes it, the arrows move it, the space bar puts it down, and Escape puts it back. Every list of your sites follows. New sites come at the end.

FrondSight opens with the site that you looked at last.

The small picture beside a site is the one that a browser shows in its tab. Your FrondSight asks the website for it now and then, and at once for a new domain, and keeps a copy. A site without one has its first letter.
