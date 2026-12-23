#!/bin/bash
# The backups. Without a word this stays, and makes one every night at BACKUP_HOUR (UTC), a whole one every week, and one at once
# when a night was missed or the database was started again. "now" makes one by hand, "check" tries the way to the storage.
set -uo pipefail
if ! [[ "${BACKUP_DAYS:-}" =~ ^[0-9]{1,4}$ ]] || ((10#$BACKUP_DAYS < 9)); then echo "BACKUP_DAYS is \"${BACKUP_DAYS:-}\". It has to be a number of days, and 9 or more, because a whole backup is made once a week." >&2; exit 1; fi
if ! [[ "${BACKUP_HOUR:-}" =~ ^[0-9]{1,2}$ ]] || ((10#$BACKUP_HOUR > 23)); then echo "BACKUP_HOUR is \"${BACKUP_HOUR:-}\". It has to be an hour of the day in UTC, from 0 to 23." >&2; exit 1; fi
# What is deleted today is still in the whole backup of last week, and that one goes when the next one is old enough.
export PGBACKREST_REPO1_RETENTION_FULL_TYPE=time PGBACKREST_REPO1_RETENTION_FULL=$((10#$BACKUP_DAYS - 8))

# Asks the database, with the list of the backups at hand. A restore begins a new life of the database, and the first eight
# digits in the names of its files say which one it is.
ask() {
  psql -XqAt -v ON_ERROR_STOP=1 "$@" <<SQL
\set info \`pgbackrest info --output=json\`
create temp view made as select b->>'type' as type, to_timestamp((b#>>'{timestamp,start}')::bigint) as began, to_timestamp((b#>>'{timestamp,stop}')::bigint) as ended,
  left(b#>>'{archive,stop}', 8) as life, coalesce((b->>'error')::boolean, false) as broken from jsonb_path_query(:'info'::jsonb, '\$[*].backup[*]') b;
$(cat)
SQL
}
# Which kind is due now, if any. A night begins at BACKUP_HOUR. Another storage always comes with a start of the database. What was
# written before that can be missing in this one, and no restore gets over a gap, so only a backup from after it counts.
due() {
  ask -v hour="$BACKUP_HOUR" <<'SQL'
select case when whole is null then 'full' when last >= greatest(night, pg_postmaster_start_time()) and same then null when whole < night - interval '6 days 12 hours' then 'full' else 'incr' end
from (select max(began) as last, max(began) filter (where type = 'full') as whole, bool_or(life = left(pg_walfile_name(pg_current_wal_lsn()), 8)) as same from made) m,
  (select date_trunc('day', now() - :hour * interval '1 hour', 'utc') + :hour * interval '1 hour' as night) n
SQL
}
# The app reads there when the last good one was made, and tells the operator when that is too long ago.
note() {
  ask -d frondsight <<'SQL'
select to_regclass('frondsight.leases') is not null as there \gset
\if :there
insert into frondsight.leases as l (name, holder, until) select 'backup', type, ended from made where not broken order by ended desc limit 1
  on conflict (name) do update set holder = excluded.holder, until = excluded.until where l.until <> excluded.until;
\endif
SQL
}
# What was deleted lies in the files until they are tidied up, and in what the database knows about its tables. Even then its
# place is only free, and can be read from the file until something else stands there. So small tables are written anew. That
# locks each for a moment, which is too long for a large one. There, no query finds the rest.
tidy() {
  psql -XqAt -v ON_ERROR_STOP=1 -d frondsight -c "analyze" -c "vacuum (index_cleanup on)" && psql -XqAt -d frondsight <<'SQL'
set lock_timeout = '2s';
select format('vacuum (full) %s', oid::regclass) from pg_class where relkind = 'r' and pg_total_relation_size(oid) < 256 * 1024 * 1024
  and (oid = 'pg_statistic'::regclass or relnamespace in (select oid from pg_namespace where nspname = 'frondsight')) \gexec
SQL
}
make() {
  if [ "$1" = full ]; then tidy || return; fi
  flock /tmp/backup pgbackrest stanza-create && flock /tmp/backup pgbackrest backup --type="$1" && note
}

case "${1:-}" in
  "")
    trap 'exit 0' TERM INT
    while :; do
      # When the whole server starts, this is there before the database is.
      for _ in {1..60}; do ! pg_isready -q || break; sleep 2 & wait $!; done
      if ! { kind=$(due) && if [ -n "$kind" ]; then make "$kind"; else note; fi; }; then echo "There is no backup now, because of the error above. The next try is in ten minutes." >&2; fi
      sleep 600 & wait $!
    done ;;
  now) make "${2:-incr}" ;;
  check) pgbackrest stanza-create && pgbackrest check ;;
  *) echo "Write backup, backup now, backup now full or backup check." >&2; exit 1 ;;
esac
