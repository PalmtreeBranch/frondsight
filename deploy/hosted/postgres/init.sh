#!/bin/bash
# Runs once, on an empty disk. The app owns its database and nothing else. Whoever looks after the server comes in through the
# socket inside this container, without a password, and from nowhere else.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -v password="$POSTGRES_PASSWORD" <<'SQL'
create role frondsight login password :'password';
create database frondsight owner frondsight;
revoke connect on database postgres, template1 from public;
alter role postgres password null;
SQL
