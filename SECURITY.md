# Security

## Report a problem

Please do not open an issue for it. Go to the **Security** tab of this repository and select **Report a vulnerability**, which only the maintainers can read. Say what you did, what happened, and which version you run (**Settings → Server** shows it).

If that button is missing, open an issue that says only that you found something, and wait for an answer before you write more.

Fixes go into the newest version. There are no older versions that get them, so update with `git pull` and a new build.

## What to do on your own server

- Put FrondSight behind https. Without it, passwords and keys travel in the clear.
- Set `SETUP_CODE` before the first start on a public address, so that nobody else can create the first admin.
- Give FrondSight [a database user of its own](docs/database.md#connect-it) that can only read the columns you picked.
- Keep write keys on your server. The site id in the script is not a secret, and a write key is.
- Treat a backup like the live database. The secret that opens the stored Slack and Stripe settings is not in it, so keep that somewhere else.

## What is meant to be public

Some addresses answer without a key, because a visitor's browser has to reach them: `/f.js` and the files beside it that begin with `f-`, `/sdk/`, `/api/e`, `/api/health`, and the sign-in of [MCP](docs/claude.md) under `/api/oauth/` and `/.well-known/`. Anyone can send made-up visits to `/api/e`. That is true of every analytics script, and it is the reason to record signups and payments from a server.
