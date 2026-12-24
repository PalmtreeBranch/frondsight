#!/bin/bash
# Tries a size of plan under full load, on a server of its own that is rented for a day: ./try-size.sh 2000000 --yes
# It starts the database and the app as compose.yml has them, with settings that lead nowhere, and takes all of it away again.
# scripts/try-size.ts says what it does there. Whatever stands behind the size goes on to it.
set -euo pipefail
umask 077
cd "$(dirname "$(readlink -f "$0")")"
fail() { printf '%s\n' "$@" >&2; exit 1; }
made() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# Where there are settings there are customers, or there will be, and every one of them would feel it.
[ ! -s .env ] || fail "There is a .env in $PWD, so this is the server of the service. Rent another one like it for a day, and try the size there."

# An empty one is ours. Whoever holds it is trying a size. When nobody does, a trial was cut off, for example because the server went down.
left=; [ ! -e .env ] || left=yes
exec 9>>.env
flock -n 9 || fail "A size is being tried here already. Wait until that is over."

export COMPOSE_PROJECT_NAME=frondsight-size COMPOSE_FILE=${COMPOSE_FILE:-compose.yml}
# compose.yml asks for all of these. There are no backups, and nothing is sent anywhere.
export DOMAIN=size.example.com DB_ARCHIVE=off APP_SECRET POSTGRES_PASSWORD
export BACKUP_KEY=none BACKUP_S3_ENDPOINT=none BACKUP_S3_REGION=none BACKUP_S3_BUCKET=none BACKUP_S3_KEY=none BACKUP_S3_SECRET=none
APP_SECRET=$(made) POSTGRES_PASSWORD=$(made)
# Settings that somebody made in the meantime are theirs, and stay.
away() { docker compose --progress quiet down -v --remove-orphans || true; [ -s .env ] || rm -f .env; }
trap away EXIT
trap 'exit 1' INT TERM HUP
[ -z "$left" ] || docker compose --progress quiet down -v --remove-orphans

docker compose build web db
docker compose --progress quiet up -d --wait db
docker compose exec -T -u postgres db psql -Xq -v ON_ERROR_STOP=1 -c "create database frondsight_size owner frondsight"
free=$(df --output=avail -B1 "$(docker info -f '{{.DockerRootDir}}')" | tail -1)
docker compose --progress quiet run --rm --no-deps -T web node scripts/try-size.ts --free "$free" "$@"
