# Notes: what happened on which day

Three months later nobody remembers why the line went up. A note does. It stands on the chart of the overview at its day: a new price, a release, a post that took off. Click a mark to read what happened, and what it brought.

## Days unlike others

On a chart by days, up to 92 of them, an exclamation mark stands above each day that had far more or far fewer visitors than usual. Point at the day, and one line says why: "Hacker News brought 412 visitors, usually 3."

Each day is held against the same weekday of the eight weeks before, and against how much your days differ anyway. So a quiet Sunday and a site that grows are nothing special. It takes four weeks of visits and at least 20 visitors on one side to say anything. With a filter on there are no such marks, because they are about all visitors.

Click any point of the chart and press **Notes** for everything about its days: what people wrote, and how the day compares with others like it.

## Write one

On the overview press **Add a note**, or open **Notes** in the menu. A text or a link is enough. Without a time the note is about the whole day.

Paste the link of a post on X, LinkedIn, Reddit, Bluesky, Mastodon, YouTube, Product Hunt or Hacker News, and the note is a mention. Where the link tells when the post was written, the note takes its time from there.

While the filter for personal data is on, a note cannot hold a mail address or a telephone number. Say what happened, and leave out who.

Editors and admins write, change, hide and delete notes. Viewers read them. [People and roles](people.md) has the rest.

## What it brought

**What it brought** compares the 48 hours after a note with the 48 hours before it: visitors, leads, new accounts, new paying customers and revenue.

- For a post, only what came from that service counts. Most apps do not say where a visitor comes from, so it is an estimate. The number of direct visitors stands beside it, because that is where the others are.
- For everything else, such as a release, it is the whole site. That does not prove that the release was the reason.

The words of a post on Hacker News or Bluesky are fetched when you open this, and are not kept. When the post is gone, its note goes too.

## Let it write notes by itself

Under **Notes**, choose where they come from. The page shows the steps and the address to paste.

| Where from | What gives a note |
| --- | --- |
| GitHub, Gitea, Forgejo | Releases, commits on the main branch, and deployments if you like. You can take only commits that begin with `feat` or `fix`. |
| GitLab | The same. GitLab 19 and later signs with a token of its own, which you paste into FrondSight. Older ones get a secret from here. |
| A feed | New entries of an RSS, Atom or JSON feed. The address of a project at GitHub or GitLab gives its releases, and that of a channel on YouTube its videos. Asked every hour, and GitHub and GitLab once a day. On an install of your own, only an admin can enter the address of a feed in your own network. |
| Hacker News, Bluesky | Posts that link to your site, or that hold up to three words of yours. Off until you switch it on. Your domain and the words are then sent to their search every hour. |
| Links from elsewhere | An address of your own for IFTTT, F5Bot, Syften, KWatch, Octolens, AyeWatch or a script. This is the way for posts on X. |
| New sites | The first time another site sends three visitors on one day. On from the start, asks nobody, and can be switched off. |

Watch the names of products and companies, never those of private people.

Notes that came in by themselves can be hidden or deleted, and not changed, because the words are not yours. What you delete does not come back.

A site has room for 5,000 notes. When it is full, the oldest commits go first, and never what people wrote.

## From a build or a script

Send it with the key for events of your server, the one that begins with `fs_write_`:

```bash
curl https://analytics.example.com/api/v1/notes \
  -H "Authorization: Bearer $FRONDSIGHT_WRITE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text": "Version 2.4", "kind": "release", "key": "v2.4"}'
```

| Field | |
| --- | --- |
| `text` | What happened, up to 500 characters. A text or a link is needed. |
| `link` | An address that begins with https. |
| `kind` | `note`, `release`, `commit` or `mention`. Without it a link to a post is a mention, and everything else a note. |
| `day`, `time` | `2026-12-24` and `09:30`, in the time zone of the site. |
| `at` | A moment in their place, such as `2026-12-24T09:30:00Z` or seconds since 1970. Without any of them it is now. |
| `key` | Up to 128 characters that you make up. The same key twice makes one note, so a build can be run again. |

A list of up to 100 notes is taken too. The answer says for each whether it was added:

```json
{ "notes": [{ "id": 812, "added": true }] }
```

## For Claude and other assistants

`list_notes` reads them, so an assistant can say why a figure went up. Asked about a single day, it also says what was unusual about it.

With the right "Write notes", an assistant also has `add_note`, `change_note` and `delete_note`. Ask it to note each release, or let an agent do it after a commit: with the id of the commit as `key`, a second try adds no second note. Such a note says which app wrote it. What an assistant deletes is only hidden, and **Hidden** under Notes brings it back. See [Ask Claude](claude.md).
