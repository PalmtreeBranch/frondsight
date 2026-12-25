# In the terminal

`frondsight sources` prints which channel brought paying customers. Every report is a command, and so is most of what a program can change. It is one file, it comes from your own FrondSight, and it talks to nobody else.

```console
$ frondsight funnel "Signup to first call" --range 90d
example.com, 27 September to 25 December 2026, Europe/Stockholm, EUR

1 Signed up         ████████████████████████████  160   100%
  17 stopped here
2 Imported a site   █████████████████████████     143  89.4%
  89.4% of the step before, usually after 33 min, 86 stopped here
3 Made a call       ██████████                     57  35.6%
  39.9% of the step before, usually after 2 d 4 h

57 of 160 got to the end, 35.6%, usually after 3 d 13 h.
```

## Get it

You need [Node](https://nodejs.org) 22 or later. On macOS and Linux:

```bash
curl -fo frondsight https://analytics.example.com/frondsight.cjs
chmod +x frondsight
sudo mkdir -p /usr/local/bin && sudo mv frondsight /usr/local/bin/
```

The last line puts it where your shell looks for commands. Any other folder on your path does as well.

On Windows, or to try it without installing anything, open `https://analytics.example.com/frondsight.cjs` in a browser, save the file, and write `node frondsight.cjs` wherever this page says `frondsight`:

```bash
node frondsight.cjs sources
```

`frondsight --version` says which version you have and which one your FrondSight has. When they differ, get the file again. It never looks for a new one by itself.

## Sign in

```bash
frondsight login https://analytics.example.com
```

Your browser opens. There you choose the sites and what the program may do, and it says in the terminal what it got. You find it afterwards among the connected apps under **Settings → API and assistants**, and can change or end it there. `frondsight whoami` says it again, and `frondsight logout` ends it.

Signed in this way, it may do what [an assistant](claude.md#what-they-can-change) may: ask for reports, write notes, and change settings if you tick that. Sharing pages, deleting things for good, people and keys need a key.

### With a key

On a server, over SSH and in a script there is no browser. Make a key under **Settings → API and assistants**, tick what it should do, and give it to the program through standard input, so that it does not stay in the history of your shell:

```bash
frondsight login https://analytics.example.com --token
```

It asks for the key, and does not show it while you paste it. A script takes both from its environment, and then the key is not written to the disk:

```bash
export FRONDSIGHT_URL=https://analytics.example.com
export FRONDSIGHT_TOKEN=fs_...
frondsight overview --range yesterday
```

## Ask

| You want to know | Command |
| --- | --- |
| How the last 30 days went | `frondsight overview` |
| Which channel brings customers | `frondsight sources --range 90d` |
| Which campaign brings them | `frondsight sources utm_campaign` |
| The pages with the most visitors | `frondsight pages` |
| What came in this month, by country | `frondsight revenue country --range month` |
| How recurring revenue moves | `frondsight recurring` |
| Where people stop | `frondsight funnel "Signup to paid"` |
| Who stopped after the second step | `frondsight stuck-accounts "Signup to paid" 2` |
| Who came today, one by one | `frondsight visits --range today` |
| Who is there right now | `frondsight live` |
| What bots read | `frondsight bot-pages` |

`frondsight help` lists all commands, and `frondsight help sources` says what one of them answers and takes. The names are those of [the API](api.md#reports-and-addresses), without `get_` and `list_` and with hyphens: `get_ad_costs` is `frondsight ad-costs`. A report that comes with an update is a command at once, without a new program.

### Which days

`--range` takes `today`, `yesterday`, `7d`, `30d`, `90d`, `week`, `month`, `year`, `12m` and `all`. For other days write `--from 2026-12-01 --to 2026-12-07`. The days are those of the site, and `--timezone` lets them begin somewhere else.

### Filters

| Written | Means |
| --- | --- |
| `--filter country=SE,NO` | one of the two |
| `--filter 'channel!=Direct'` | everything else |
| `--filter page~/blog` | contains it |
| `--filter 'page!~/blog'` | does not contain it |
| `--country SE` | short for a filter, with the name of each |
| `--segment "From Sweden"` | a [segment](filters.md#segments) that you saved |

Write as many as you like. All of them have to fit. The quotes keep the shell from reading `!` as something of its own. A comma that belongs to a value is written `\,`. What the numbers were narrowed by stands above them.

### Which site

With one site there is nothing to say. With several, `--site example.com` takes a domain, a name or an id. `frondsight use example.com` chooses one for all commands to come, and `FRONDSIGHT_SITE` does it for a script.

## What stands on the screen

The table fits the window. Columns that find no room are named below it, and a wider window shows them. A list such as `visits` also takes `--fields name,page,id`. A pipe gets all of them, uncut and without colours, so `grep` and `less` work. With `NO_COLOR` there are none on the screen either.

| Option | What you get |
| --- | --- |
| `--json` | the answer of [the API](api.md#read-an-answer), word for word |
| `--csv` | the list with all of its columns, for a spreadsheet |
| `--list series` | another list of the same answer, such as each day of the overview |
| `--out numbers.csv` | a file that only you can read |

```bash
frondsight sources --range 90d --csv --out sources.csv
frondsight overview --json | jq .results.revenue
```

## Change something

```bash
frondsight note "New prices" --day 2026-12-16
frondsight create-site "Acme" --domains acme.example --timezone Europe/Stockholm --currency EUR
frondsight save-funnel --file funnel.json
frondsight delete-funnel "Signup to paid"
```

A funnel, an alert, a segment, a key and a shared page go by their names, and a person by their address. A note goes by the id that `frondsight notes` shows.

With `--dry` a command says what would happen and changes nothing. What cannot be undone shows that first by itself, and then asks you to type the name. A script says `--yes`, and without it such a command stops.

Settings that are lists or objects come from a file with `@`, as in `--steps @steps.json`, or from standard input with `-`. A key of a payment provider is taken only that way.

## In a script

### A note for each release

Make a key with the right to write notes and nothing else, and keep it as the secret `FRONDSIGHT_TOKEN` of your repository. In GitHub Actions:

```yaml
on: { release: { types: [published] } }
jobs:
  note:
    runs-on: ubuntu-latest
    env:
      FRONDSIGHT_URL: https://analytics.example.com
      FRONDSIGHT_TOKEN: ${{ secrets.FRONDSIGHT_TOKEN }}
    steps:
      - run: |
          curl -fsSo frondsight.cjs "$FRONDSIGHT_URL/frondsight.cjs"
          node frondsight.cjs note "Version $GITHUB_REF_NAME" --kind release
```

### A file every night

A line for `crontab -e`, after you have signed in on that computer:

```cron
15 6 * * * /usr/local/bin/node /usr/local/bin/frondsight sources --range yesterday --csv --yes --out $HOME/sources.csv
```

`--yes` replaces the file of the night before. `cron` does not look for Node where your terminal does, so write out where it is. `command -v node` says it.

### How it ends

An error is one sentence on standard error, and with `--json` what the server said.

| Code | What happened |
| --- | --- |
| 0 | It worked, also when there is nothing in the period. |
| 1 | The server said no. The sentence says why. |
| 2 | Something was typed wrongly, and nothing was changed. |
| 3 | No answer from your FrondSight. |

When too many questions come in a minute, it waits once for as long as the server says, a minute at most.

## Finish words with Tab

```bash
echo 'source <(frondsight completion bash)' >> ~/.bashrc
echo 'source <(frondsight completion zsh)' >> ~/.zshrc
frondsight completion fish > ~/.config/fish/completions/frondsight.fish
```

One of the three lines is yours. It knows the commands, their settings and your sites.

## What it keeps

One connection, in `~/.config/frondsight`, or on Windows in `%APPDATA%\frondsight`, in files that only you can read: the address, what it was let in with, the site that you chose, and the list of commands and sites. `frondsight logout` deletes all of it. To remove the program, delete its file.

What it was let in with goes to that one address and nowhere else. It speaks https, or http to the computer that it runs on, and follows no redirect.
