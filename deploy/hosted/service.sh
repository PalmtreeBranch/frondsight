#!/bin/bash
# Runs the service on this server. Without a word it says what it can do, and docs/service.md says when to do what.
set -euo pipefail
umask 077
here=$PWD
cd "$(dirname "$(readlink -f "$0")")"
# A container would take what is typed as an answer to a question here. So only a command that wants a text gets any of it.
exec 3<&0 </dev/null
# With a note about how it was built, every image would be a new one, and the database would start again for nothing.
export BUILDX_NO_DEFAULT_ATTESTATIONS=1

HELP='The service on this server:
  setup [part]                Asks for what the service needs, one thing after the other, tries each answer at once, and starts it.
                              A part is address, names, storage, mail, company, stripe or google.
  setup --check               Tries everything that is set, and changes nothing. This is for when something does not work.
  ready [--check]             What is still missing before the first customer, and what to do about it.
  signup on|off               Lets strangers sign up, or keeps them out. Whoever has an account gets in either way.
  copy                        Shows how to get a copy of .env, and remembers that you have it.
  start                       Starts what lies here, also after a change in .env.
  update [all]                Puts in what lies here, after git pull. No page view is lost. With "all" also new versions of the
                              database and of Caddy, and the address does not answer for a moment.
  back                        Puts in the version before the last update again, when the new one is wrong. The data stays.
  status                      What runs, the backups, the disk, and what the service has told you lately.
  views                       Sends page views to a site of its own until you press Enter, and counts how many were stored.
  backup [full]               Makes a backup now. One is made every night anyway.
  rehearse [moment]           Brings a backup back in a copy next to the service, on http://localhost:3100.
  rehearse stop               Removes the copy.
  restore [moment] [newest]   Takes the service back to a moment, such as "2026-05-20 14:00" (UTC), or to the last one there is.
                              When what is here now is damaged itself, the second one is the last moment that was in order.
  prepare                     Builds everything on a new server, so that nobody waits for it later. cloud-init.yml runs this.'
# What nothing can start without.
NEEDS=(
  "DOMAIN|the address of the service, such as stats.example.com. It has to point at this server."
  "APP_SECRET|from \"openssl rand -hex 32\", or from your copy of .env if the service has run before."
  "POSTGRES_PASSWORD|from \"openssl rand -hex 32\", or from your copy of .env if the service has run before."
  "BACKUP_KEY|from \"openssl rand -hex 32\", or from your copy of .env if there are backups."
  "BACKUP_S3_ENDPOINT|the address of the storage for the backups, such as s3.eu-1.example.com."
  "BACKUP_S3_REGION|the region of the storage, such as eu-1."
  "BACKUP_S3_BUCKET|the name of the bucket."
  "BACKUP_S3_KEY|the key for the bucket."
  "BACKUP_S3_SECRET|the secret that belongs to the key."
)
# A restore that was begun: its moment, the newest one there was, the life of the database which that one belongs to, and "there" once
# the database is back at the moment. As long as this file is there, the service stays closed. The other one holds what was taken away
# between the two, and is as secret as the database.
BEGUN=restore.begun REMOVALS=removals.json

say() { printf '%s\n' "$@"; }
fail() { say "$@" >&2; exit 1; }
sure() { local answer=; early >&2; printf '%s Write yes to go on: ' "$1" >&2; read -r -u 3 answer || say "" >&2; [ "$answer" = yes ]; }
secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
newer() { [ "$(printf '%s\n' "$1" "$2" | sort -V | head -1)" = "$1" ]; }
compose() { docker compose --progress quiet "$@"; }
# A command in a container of its own, next to whatever runs.
once() { compose run --rm --no-deps -T "$@"; }
app() { once web node scripts/frondsight.ts "$@"; }
backups() { once --entrypoint pgbackrest backup "$@"; }
# What "info" of that tool says about the storage: 0 when backups are in it, 1 to 3 when it could look and there is none, and anything else
# when it could not.
stands() { grep -o '"status":{"code":[0-9]*' | tail -1 | grep -o '[0-9]*$'; }
ask() { compose exec -T -u postgres db psql -XqAt -d frondsight -c "$1"; }
# Whether the database is there, and not still on its way back to a moment.
answers() { [ "$(ask "select pg_is_in_recovery()" 2>/dev/null)" = f ]; }
# The password in .env is the one that counts, also for a database that was made or brought back with another one.
admit() { once -u postgres --entrypoint sh db -c 'psql -Xq -d frondsight -v ON_ERROR_STOP=1 -v password="$POSTGRES_PASSWORD"' <<<"alter role frondsight password :'password'"; }
# Whether what the database writes reaches the storage.
check() { once -e PGBACKREST_LOG_LEVEL_CONSOLE=warn backup check; }
# Starts parts, or all of them, and waits until they work. Of one that does not, the last lines say why.
up() {
  docker compose up -d --wait --wait-timeout 300 "$@" && return
  local part
  for part in $(compose ps -a --format '{{.Service}} {{.State}} {{.Health}}' "$@" | awk '$2 != "running" || $3 ~ /^(starting|unhealthy)$/ {print $1}'); do say "" "The last lines of $part:"; compose logs --no-log-prefix --tail 15 "$part"; done >&2
  return 1
}

# What stands in .env, the questions that fill it, and what somebody has confirmed.
. ./setup.sh
. ./ready.sh

tools() {
  local docker
  docker=$(docker version -f '{{.Server.Version}}' 2>/dev/null) || fail "Docker does not answer. If you are not root, become it first: sudo -i" "If Docker is not here yet, this installs it on Debian and Ubuntu: ./server.sh"
  newer 25 "$docker" && newer 2.24.4 "$(docker compose version --short | tr -d v)" || fail "This needs Docker 25 and Docker Compose 2.24.4, or newer ones. On Debian and Ubuntu, this installs them: ./server.sh"
}
# Makes .env, with the secrets that nobody has to know but this server. When two do that at once, the first one counts.
settings() {
  local name text new=.env.$$.new
  [ ! -e .env ] || return 0
  text=$(cat .env.example)
  for name in APP_SECRET POSTGRES_PASSWORD BACKUP_KEY; do text=${text/$'\n'"$name="$'\n'/$'\n'"$name=$(secret)"$'\n'}; done
  say "$text" > "$new"
  if ln "$new" .env 2>/dev/null; then say "Made $PWD/.env, with three secrets in it." ""; fi
  rm -f "$new"
}
project() { COMPOSE_PROJECT_NAME=$(compose config | sed -n 's/^name: //p'); export COMPOSE_PROJECT_NAME; }
# Nearly every command needs Docker and complete settings.
begin() {
  local need name missing=()
  tools
  [ -f .env ] || fail "There is no .env in $PWD. If the service has run before, put your copy there. If not: ./service.sh setup"
  for need in "${NEEDS[@]}"; do [ -n "$(value "${need%%|*}")" ] || missing+=("  ${need%%|*}: ${need#*|}"); done
  [ ${#missing[@]} = 0 ] || fail "$PWD/.env is not complete. This asks for what is missing: ./service.sh setup" "Or fill it in yourself:" "${missing[@]}"
  for name in DOMAIN BACKUP_S3_ENDPOINT; do case "$(value $name)" in */*) fail "$name in .env is only a name, without https:// and without a slash." ;; esac; done
  project
}
# For what changes something: one at a time, and not in the middle of a restore. The lock lies on the folder, because git pull puts
# another file in the place of this one.
alone() {
  exec 9<.
  flock -n 9 || fail "Another command is at work on the service. Wait for its end."
  [ "${1:-}" = restore ] || [ ! -f $BEGUN ] || fail "A restore was begun and has not come to its end, so the service stays closed. This goes on with it: ./service.sh restore"
}

# What a part is built from, and which image came out of it. For the app that is all that .dockerignore lets through.
made_of() {
  local name from=postgres skip=()
  if [ "$1" = web ]; then
    from=../..
    while read -r name; do case "$name" in "" | \#* | *\**) ;; *) skip+=(-path "../../$name" -prune -o) ;; esac; done < ../../.dockerignore
  fi
  { find "$from" "${skip[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum; cat compose.yml compose.override.yml 2>/dev/null || true
    docker image inspect -f '{{.Id}}' "$COMPOSE_PROJECT_NAME-$([ "$1" = web ] && echo app || echo db)" 2>/dev/null || true; } | sum
}
fresh() { [ -n "$(noted "built-$1" "$(made_of "$1")")" ]; }
NOT_BUILT='This could not be built, so nothing was changed. The lines above say why. When they speak of a name that does not answer, or of too many requests, try it again in an hour.'
# Builds the part that comes last.
build() {
  docker compose build "$@" || fail "" "$NOT_BUILT"
  mark "built-${!#}" "$(made_of "${!#}")"
}
# Builds only what has changed since it was built. Docker asks its registry each time. So a change in .env would wait until all is built
# anew as soon as there is a newer Node, and would have to wait for as long as the registry does not answer.
built() { local part; for part; do fresh "$part" || build "$part"; done; }

start() {
  local missing
  settings; begin; alone
  built db
  if ! answers; then
    # A new database must not take the place of one that only has to be brought back.
    once --entrypoint test db -s /var/lib/postgresql/data/PG_VERSION || case "$(backups info --output=json | stands)" in
      0) fail "" "There is no database on this server, but there are backups of one in the storage. To bring it back: ./service.sh restore" "For a new service, set BACKUP_S3_FOLDER in .env to a folder that is not in use." ;;
      1) ;;
      2) fail "" "That folder of the storage belongs to a database of which there is no backup. Set BACKUP_S3_FOLDER in .env to one that is not in use." ;;
      *) backups info >&2 || true; fail "" "The storage for the backups does not answer as it should. docs/service.md says what the errors mean. Nothing was started." ;;
    esac
    up db || fail "" "The database does not start."
  fi
  built web
  put
  say "" "The service runs."
  check || say "" "But what the database writes does not reach the storage for the backups. docs/service.md says what the errors mean. Without backups, let no customer in."
  # "setup" goes on with all of this by itself.
  [ -z "${WITHIN_SETUP:-}" ] || return 0
  compose exec -T web node -e 'fetch(process.env.PUBLIC_URL + "/api/health", { signal: AbortSignal.timeout(20_000) }).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))' ||
    say "" "But https://$(value DOMAIN) does not answer yet. The first certificate takes a minute. If it stays like this, does the domain point at this server, and are ports 80 and 443 open? This says more: docker compose logs caddy"
  missing=$(once web node -e 'import("./lib/operator.ts").then(({ hostedProblems }) => hostedProblems().forEach(problem => console.log(`  ${problem}`)))')
  if [ -n "$missing" ]; then say "" "Nobody can sign up yet. In $PWD/.env:" "$missing" "This asks for all of it: ./service.sh setup" "After a change by hand: ./service.sh start"; elif shut; then tell "" "$CLOSED"; fi
  app account >/dev/null 2>&1 || tell "" "$OUTSIDE"
  remind
}

update() {
  local before was all=
  [ "${1:-}" != all ] || all=1
  begin; alone
  [ -n "$(compose ps -q web)" ] || fail "The service does not run. This starts it, with what lies here: ./service.sh start"
  build --pull web
  if [ -z "$all" ]; then built db; else build --pull db; docker compose pull caddy; fi
  check || sure "What the database writes does not reach the storage for the backups, so there would be no way back to now." || fail "Nothing was changed."
  before=$(date -u '+%F %T') was=$(image :runs)
  put
  # "back" would lead to the version before the last one that was new.
  if [ "$(image :runs)" = "$was" ]; then say "" "The app is the same as before, because nothing newer lay here. This gets the newest version: git pull"; return; fi
  say "" "The new version runs. Should it turn out to be wrong, this puts in the one before, and keeps all data: ./service.sh back" \
    "Only when it has damaged data, go back to the moment before it after that, without what has happened since: ./service.sh restore \"$before\""
}
# The tables stay as the newer version made them. Every version has to work with those of the next one, or no update could be
# made while the service runs.
back() {
  begin; alone
  # An update that was stopped on its way has not made the new version the one that runs.
  if [ -n "$(image :runs)" ] && [ "$(image :runs)" != "$(image "")" ]; then
    call :runs ""; put
    say "" "The update did not come to its end, and the version of before runs alone again. \"start\" and \"update\" put in what lies here."
    return
  fi
  [ -n "$(image :before)" ] || fail "There is no earlier version of the app on this server. Get it with git checkout, and then: ./service.sh update"
  [ "$(image :before)" != "$(image :runs)" ] || fail "The version before the last update runs already."
  call :before ""; put
  # The wrong one is not what the next "back" should lead to.
  call "" :before
  say "" "The version before runs again. \"start\" and \"update\" put in what lies here, so before the next one of them, get a version that is in order."
}

# The images of the app: the one that lies here, ":runs" for the one that works, and ":before" for the one before the last update.
image() { docker image inspect -f '{{.Id}}' "$COMPOSE_PROJECT_NAME-app$1" 2>/dev/null || true; }
call() { docker tag "$COMPOSE_PROJECT_NAME-app$1" "$COMPOSE_PROJECT_NAME-app$2"; }
# Whether the database runs just as it is described here. If not, Docker makes its container anew.
same() {
  local runs image; runs=$(compose ps -q db) image=$(docker image inspect -f '{{.Id}}' "$COMPOSE_PROJECT_NAME-db")
  [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}} {{.Image}}' "$runs" 2>/dev/null)" = "$(compose config --hash db | cut -d' ' -f2) $image" ]
}
# Waits until a container of the app works. One that has ended does not, and Docker may have started it again since.
works() {
  local late=$((SECONDS + 120))
  until [ "$(docker inspect -f '{{.State.Health.Status}}' "$1")" = healthy ]; do
    [ "$(docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$1")" = "true 0" ] && ((SECONDS < late)) || { docker logs --tail 15 "$1" >&2; return 1; }
    sleep 1
  done
}
# Puts in what lies here. The version before takes in page views until this one works, also while the tables are made ready for
# it. Only when the database has to start again, Caddy holds them meanwhile, for up to a minute.
put() {
  local old new=; old=$(compose ps -q web)
  compose stop worker
  admit || undo "The database does not answer."
  app migrate || undo "The tables could not be brought up to date, and are as they were."
  if ! same; then
    # What it holds in memory is written down now, so that it ends quickly.
    ask checkpoint
    compose stop web backup
    up db || fail "" "The database does not start. When the lines above say why, put it right, and then: ./service.sh start"
    [ -z "$old" ] || docker start $old >/dev/null
  fi
  if [ -n "$old" ]; then
    # Next to the old one, half of the requests go to the new one as soon as it is there. So it first shows where nobody comes that it works.
    new=$COMPOSE_PROJECT_NAME-trial; docker rm -f "$new" >/dev/null 2>&1 || true
    compose run -d --no-deps --name "$new" web >/dev/null && works "$new" || undo "The new version does not start."
    docker rm -f "$new" >/dev/null; new=
    # One that ended would count as the second one.
    compose rm -f web >/dev/null 2>&1
    compose up -d --no-deps --no-recreate --scale "web=$(($(wc -w <<<"$old") + 1))" web && new=$(compose ps -q web | grep -vxF "$old") && works "$new" || undo "The new version does not start."
    docker stop $old >/dev/null; docker rm $old >/dev/null
  fi
  [ "$(image :runs)" = "$(image "")" ] || { [ -z "$(image :runs)" ] || call :runs :before; call "" :runs; }
  up || fail "" "Not everything runs."
  mark start
  compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile 2>/dev/null || say "" "Caddy did not take its new settings, and goes on with those of before. This says why: docker compose logs caddy"
  docker image prune -f --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" >/dev/null
}
# What ran before is still there, and only has to go on.
undo() {
  [ -n "$old" ] || fail "" "$1"
  [ -z "$new" ] || docker rm -f "$new" >/dev/null 2>&1 || true
  [ -z "$(image :runs)" ] || call :runs ""
  compose start worker backup
  fail "" "$1 What ran before goes on."
}

status() {
  begin
  docker compose ps -a --format 'table {{.Service}}\t{{.Status}}'
  local parts; parts=$(compose ps -q)
  [ -z "$parts" ] || { say ""; docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}' $parts; }
  say ""; df -h "$(docker info -f '{{.DockerRootDir}}')"
  say "" "The backups, in UTC:"
  # The tool says seven lines about each one, and there are dozens of them. What goes wrong stands there as it comes.
  backups info | awk '/^ *$|^stanza|^ *cipher|^ *db \(|wal archive|wal start|backup reference/ {next} / backup: / {kind = $1; next} /timestamp start/ {at = $(NF-1) " " substr($NF, 1, 5); next} /database size/ {size = $3; next}
    /repo1: backup size/ {print "  " at "  " kind "  " size " " $NF " in the storage"; next} {sub(/^ +/, "  "); print}' || true
  if copied; then say "" "$COPIED"; fi
  say "" "Background work: $(compose exec -T web node -e 'fetch("http://127.0.0.1:3000/api/health?work").then(r => r.text()).then(text => console.log(text))' || true)"
  say "" "What the service has told you in the last days:"
  ask "select coalesce(string_agg(to_char(noted_at at time zone 'utc', '  YYYY-MM-DD HH24:MI  ') || text, e'\n' order by noted_at desc), '  Nothing.') from (select noted_at, text from frondsight.operator_notes order by noted_at desc limit 20) n" || true
}

# A moment as the database reads it, and as people do.
moment() { date -u -d "$1" '+%F %T+00' 2>/dev/null || fail "\"$1\" is not a moment. Write it like this, in UTC: \"2026-05-20 14:00\""; }
seconds() { date -u -d "$1" +%s; }
read_as() { printf '%s UTC' "${1%+00}"; }
# The backups, the last one first: the life of the database in which it was made, its name, and the second at which it was done. After each
# restore the database begins a new life.
made() { backups info --output=json | grep -oE '"archive":\{"start":"[0-9A-F]{8}|"label":"[^"]+|"stop":[0-9]+' | sed 's/.*[":]//' | paste -d ' ' - - - | sort -rnk3,3; }
# The life that had begun last at a moment. Each one leaves a file in the storage when it begins, but not the first one, and not one that
# began while the backups went to another storage.
life_at() {
  local id; id=$(backups info --output=json | grep -oE '"id":"[^"]+' | tail -1 | cut -d'"' -f4)
  id=$(backups repo-ls --output=json "archive/main/$id" | grep -oE '"[0-9A-F]{8}\.history":[^}]+' | sed -E 's/^"(.{8}).*:/\1 /' | awk -v at="$(seconds "$1")" '$2 <= at {print $1}' | sort | tail -1)
  [ -z "$id" ] || echo $((16#$id))
}
# Only a moment between the first backup and now can be brought back.
reach() {
  local first; first=$(made | tail -1 | cut -d' ' -f3) || first=''
  if [ -z "$first" ]; then
    backups info >&2 || true
    case "$(backups info --output=json | stands)" in
      [0-3]) fail "" "There is no backup in the storage that could be brought back." ;;
      *) fail "" "The storage for the backups does not answer as it should, so nobody knows which backups there are. docs/service.md says what the errors mean. The same command begins again." ;;
    esac
  fi
  [ -n "$1" ] || return 0
  (($(seconds "$1") > first)) || fail "The first backup in this storage is from $(date -u -d "@$first" '+%F %T') UTC, so what was before cannot be brought back from it." "When the backups went to another storage before, docs/service.md says how to go back, under \"Another storage for the backups\"."
  (($(seconds "$1") < $(date +%s))) || fail "$(read_as "$1") has not come yet."
}
# Puts the files of the database back as they were at a moment, or at the last one there is, and waits until it answers. $2 is the life in
# which that moment was, when it is known.
rewind() {
  local how=() sets own life db left set state
  mapfile -t sets < <(made | awk -v at="$([ -z "$1" ] || seconds "$1")" 'at == "" || $3 < at')
  [ ${#sets[@]} != 0 ] || fail "" "The storage does not say which backups there are. The same command begins again."
  if [ -n "$1" ]; then
    own=$((16#${sets[0]%% *})) life=${2:-$(life_at "$1" || true)}
    # Mostly it is the life of the last backup before it. That one is not named by its number, because its file can be missing.
    how=(--type=time "--target=$1" --target-action=promote "--target-timeline=$( ((${life:-0} > own)) && echo "$life" || echo current)")
  fi
  say "" "Bringing back $([ -n "$1" ] && read_as "$1" || echo "the last moment there is"). This shows how far it is: docker logs -f $COMPOSE_PROJECT_NAME-db-1"
  # A command whose terminal is gone goes on in its container, and may still be writing the same files.
  left=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" --filter label=com.docker.compose.oneoff=True)
  [ -z "$left" ] || docker rm -f $left >/dev/null
  compose stop db
  # A database that was not ended properly leaves this behind, and then nobody may touch its files.
  once --entrypoint rm backup -f /var/lib/postgresql/data/postmaster.pid
  # When the service went back to a moment and there was no backup since then, the last one is from a time that no longer counts, and does
  # not lead there. The tool sees that before it touches anything, and one from further back does.
  for set in "${sets[@]}"; do
    read -r _ set _ <<<"$set"; state=0
    # On an empty disk it says that there is nothing it could keep, which sounds worse than it is.
    backups restore --delta --set="$set" "${how[@]}" | sed "/unable to find 'PG_VERSION'/d; /\[058\]: .*target timeline/d; /HINT: was the target timeline/d" || state=$?
    [ "$state" = 58 ] || break
    say "The backup $set is from a time that an earlier restore has taken back, so the one before it is tried."
  done
  case $state in
    0) ;;
    58) fail "" "None of the backups that are left leads there. Take another moment." ;;
    *) fail "" "The files could not be brought back. The same command begins again." ;;
  esac
  compose up -d --no-deps --force-recreate db
  db=$(compose ps -aq db)
  until answers; do
    [ "$(docker inspect -f '{{.RestartCount}}' "$db")" = 0 ] || { compose logs --no-log-prefix --tail 60 db | grep -E "FATAL|PANIC" | tail -3 >&2; fail "" "The database does not start. When the backups do not reach that moment, take an earlier one."; }
    sleep 1
  done
  admit
}

restore() {
  begin; alone restore
  local at= newest= life= there= old last here= back= what
  [ -z "${1:-}" ] || at=$(moment "$1")
  [ -z "${2:-}" ] || newest=$(moment "$2")
  [ -z "$newest" ] || (($(seconds "$newest") >= $(seconds "$at"))) || fail "The second moment is the last one that was in order. It cannot be before the first."
  if [ -f $BEGUN ]; then
    # Without a moment it goes on where it stopped. With another one, what was taken away since then has to be looked up again.
    IFS='|' read -r old last life there < $BEGUN
    [ -z "$at" ] || [ "$at|${newest:-$last}" = "$old|$last" ] || { rm -f $REMOVALS; there=; }
    [ -z "$newest" ] || [ "$newest" = "$last" ] || life=
    at=${at:-$old} newest=${newest:-$last}
    [ "$newest" = "$at" ] || [ -f $REMOVALS ] || there=
  fi
  # What was here before a restore can be in a life without a backup of its own. So the way back to it was noted, also for one that goes on.
  what=$(NAME="${newest// /T}" awk -F '[ /]' '$1 == "back" && $3 == ENVIRON["NAME"] {print $4}' confirmed 2>/dev/null) || what=''
  life=${life:-$what}; [ -z "$what" ] || [ "$newest" = "$at" ] || back=1
  # The version stays the same, also when an update was begun and not done.
  [ -z "$(image :runs)" ] || call :runs ""
  docker image inspect "$COMPOSE_PROJECT_NAME-app" "$COMPOSE_PROJECT_NAME-db" >/dev/null 2>&1 || { build db; build web; }
  call "" :runs
  if [ -z "$there" ] || ! answers; then
    reach "$at"; [ -z "$newest" ] || reach "$newest"
    what=$([ -n "$at" ] && read_as "$at" || echo "the last moment that reached the storage")
    # On a new server nothing goes away. That is said only when it is certain.
    case "$(once --entrypoint sh db -c 'test -s /var/lib/postgresql/data/PG_VERSION || echo none')" in
      none) what="There is no database on this server. This brings it back from the storage, as it was at $what." ;;
      *) what="This closes the service, and its database goes back to $what. What came later goes away." ;;
    esac
    sure "$what" || fail "Nothing was changed."
    compose stop web worker backup
    say "$at|$newest|$life" > $BEGUN
    if [ -z "$newest" ]; then
      if [ -n "$at" ]; then
        answers || rewind ""
        # The next full second is after everything that was written here, and before the line after it. So it can be found again.
        newest=$(date -u -d "1 second" '+%F %T+00') here=1 back=1
        sleep 2; ask "select pg_current_xact_id()" >/dev/null
        life=$((16#$(ask "select left(pg_walfile_name(pg_current_wal_lsn()), 8)")))
        say "$at|$newest|$life" > $BEGUN
      fi
      if answers && ! check; then
        back=; sure "What was written last does not reach the storage, so it would be lost." || { rm -f $BEGUN; fail "" "Nothing was changed. This opens the service again: ./service.sh start"; }
      fi
      [ -z "$back" ] || mark back "${newest// /T}/$life"
    fi
    if [ "$newest" != "$at" ] && [ ! -f $REMOVALS ]; then
      [ -n "$here" ] || rewind "$newest" "$life"
      app removals export "$at" > $REMOVALS.part || { rm -f $REMOVALS.part; closed "It is not known what was taken away since then."; }
      mv $REMOVALS.part $REMOVALS
    fi
    if [ "$newest" = "$at" ]; then rewind "$at" "$life"; else rewind "$at"; fi
    # Whoever thinks about the numbers for a while does not have to wait for all of this again.
    say "$at|$newest|$life|there" > $BEGUN
  fi
  if [ -f $REMOVALS ]; then
    # The last line of the first one names the command that follows here by itself, and the second one repeats the numbers.
    say ""; app removals apply - < $REMOVALS | sed '$d'
    say ""; sure "Is that right?" || closed "When the numbers are right after all: ./service.sh restore"
    app removals apply - --yes < $REMOVALS | tail -1
  fi
  rm -f $REMOVALS $REMOVALS.part $BEGUN
  up || fail "" "Not everything runs."
  mark start
  say "" "The service is open again."
  [ -z "$back" ] || say "Should it have been a mistake, this leads back to what was here before, without what happens from now on: ./service.sh restore \"${newest%+00}\" \"${newest%+00}\""
}
closed() {
  fail "" "The service stays closed. $1" "When what was here before is damaged itself, name the last moment that was in order: ./service.sh restore \"${at%+00}\" \"2026-05-20 15:30\"" \
    "To leave everything as it was before: ./service.sh restore \"${newest%+00}\" \"${newest%+00}\""
}

# The disk of the copy holds the data, also when nothing of it runs any more.
copied() { [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME-rehearsal")" ]; }
COPIED='The copy from "rehearse" is still on this server. It holds what customers have deleted since, so take it away on the same day: ./service.sh rehearse stop'
rehearse() {
  local at= began=$SECONDS needs free there= part port=${REHEARSAL_PORT:-3100}
  begin; alone restore
  # Mostly what lies here was built already, and then the copy takes it as it is.
  if [ "${1:-}" != stop ] && fresh db && fresh web; then there=1; for part in app db; do docker tag "$COMPOSE_PROJECT_NAME-$part" "$COMPOSE_PROJECT_NAME-rehearsal-$part"; done; fi
  export COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME-rehearsal COMPOSE_FILE="${COMPOSE_FILE:-compose.yml$([ ! -f compose.override.yml ] || echo :compose.override.yml)}:rehearsal.yml"
  export DB_ARCHIVE=off DB_MEMORY=1g DB_BUFFERS=256MB DB_CACHE=512MB WEB_MEMORY=1g
  if [ "${1:-}" = stop ]; then
    docker compose down -v; docker image rm -f "$COMPOSE_PROJECT_NAME-app" "$COMPOSE_PROJECT_NAME-db" >/dev/null 2>&1 || true; return
  fi
  [ -z "${1:-}" ] || at=$(moment "$1")
  [ -n "$there" ] || docker compose build web db || fail "" "$NOT_BUILT"
  reach "$at"
  needs=$(backups info --output=json | grep -oE '"size":[0-9]+' | cut -d: -f2 | sort -n | tail -1) || needs=0; free=$(df --output=avail -B1 "$(docker info -f '{{.DockerRootDir}}')" | tail -1)
  ((needs * 5 / 4 < free)) || fail "The copy needs $((needs / 1000000)) MB, and this disk has $((free / 1000000)) MB left. A full disk stops the service." "So do it on another server: put FrondSight and your copy of .env there, and run the same command."
  compose stop web
  rewind "$at"
  app migrate
  [ "$(ask "select count(*) from frondsight.daily_salts")" = 0 ] || fail "" "The table daily_salts is not empty in the copy. It has to be, or a visitor could be found again. Do not go on, and find out why."
  docker compose up -d --no-deps --wait web
  say "" "The copy was ready after $((SECONDS - began)) seconds. $(ask "select format('Workspaces: %s, sites: %s, events: %s%s.', (select count(*) from frondsight.workspaces), (select count(*) from frondsight.sites), count(*),
    ', the last one from ' || to_char(max(received_at) at time zone 'utc', 'YYYY-MM-DD HH24:MI') || ' UTC') from frondsight.events")"
  mark rehearse "$(of ${SETTINGS[storage]} BACKUP_S3_FOLDER BACKUP_KEY)"
  local who at gate; way_in
  tell "" "To look at it, run this on your own computer:" "  ssh $([ "$gate" = 22 ] || echo "-p $gate ")-L $port:localhost:$port $who@$at" "Then open http://localhost:$port and sign in as always. When you have seen enough: ./service.sh rehearse stop"
}

# The commands of the app. A file lies on this server and not in the container, so its text is handed in.
run() {
  local word given=() input=/dev/null
  for word; do
    if [ "$word" = - ]; then input=/dev/fd/3
    elif [[ "${given[*]}" =~ ^(announce|removals\ apply)(\ --[a-z]+)?$ && "$word" != --* ]]; then
      input=$(cd "$here" && realpath -m -- "$word"); [ -f "$input" ] || fail "There is no file $input."
      word=-
    fi
    given+=("$word")
  done
  app "${given[@]}" < "$input"
}

# Page views while an update puts another container in the place of this one say whether any of them is lost.
views() {
  local before now; begin; before=$(compose ps -q web)
  once web node --input-type=module -e "$(cat views.mjs)" <&3
  # As long as the one of before is there, no update has come to its end.
  now=$(compose ps -q web); if [ -n "$before" ] && [ -n "$now" ] && ! grep -qxF "$before" <<<"$now"; then mark views; else say "No update has come to its end meanwhile. In another window: ./service.sh update"; fi
}

case "${1:-}" in
  "") say "$HELP"; if [ -f .env ]; then say ""; begin; app; fi ;;
  start | back | status | copy | prepare | views) "$1" ;;
  setup | ready | signup | update | restore | rehearse) "$@" ;;
  backup) begin; compose exec -T -e PGBACKREST_LOG_LEVEL_CONSOLE=warn backup backup now "${2:-incr}" && say "The backup is in the storage." ;;
  *) begin; run "$@" ;;
esac
