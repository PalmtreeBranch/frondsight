#!/bin/sh
# Sends what bots left in the log of Nginx, Apache or Caddy to FrondSight. Lines of people never leave the machine.
# Save it as /usr/local/bin/frondsight-send, make it executable, and let cron run it once a minute. In /etc/cron.d/frondsight, with mode 600, because the key stands in it:
#   FRONDSIGHT_URL=https://analytics.example.com
#   FRONDSIGHT_BOTS_KEY=fs_...
#   * * * * * root /usr/local/bin/frondsight-send /var/log/nginx/access.log https://example.com
# With the address of the site, the log is the usual one of Nginx and Apache ("combined"). It does not name the site, so each site needs a log of its own.
# Without it, the log has one JSON object a line: that of Caddy, or of Nginx with the file nginx.conf beside this one.
# Where it is in the log stands in /var/lib/frondsight, or in the folder FRONDSIGHT_STATE. What could not be sent is sent again a minute later.
export LC_ALL=C
umask 077
log=$1 site=${2-} dir=${FRONDSIGHT_STATE:-/var/lib/frondsight}
[ -f "$log" ] || exit 0
mkdir -p "$dir" || exit 1
mark=$dir/$(printf %s "$log" | tr -c 'A-Za-z0-9.' _) began=$(date +%s)
if command -v flock > /dev/null; then exec 9> "$mark.lock"; flock -n 9 || exit 0; fi

bots() {
  awk -v combined="$site" '{
    if (combined) { n = split($0, part, "\""); a = ""; for (i = 6; i <= n; i++) a = a " " part[i] }
    else {
      a = $0; gsub(/\\\\|\\"/, "", a)
      if (a ~ /"(Signature-Agent":\[|signatureAgent":)"[^"]/) { print; next }
      if (!match(a, /"(User-Agent":\[|ua":)"/)) next
      a = substr(a, RSTART + RLENGTH); sub(/".*/, "", a)
    }
    if (tolower(a) ~ /http|[^u]bot|[^c]ubot|crawl|spider|-user|-agent|meta-|external|preview|google[-o]|-google|whatsapp\//) print
  }'
}
part() { tail -c +$((from + 1)) "$log" | head -c $((to - from)); }

file=$(ls -i "$log" | awk '{ print $1 }') whole=$(wc -c < "$log")
was='' from=0
[ -f "$mark" ] && read -r was from < "$mark"
# Another file, or a shorter one: the log was rotated. A long one that is read for the first time begins 100 MB before its end.
if [ "$was" != "$file" ] || [ "$whole" -lt "$from" ]; then
  from=0; [ -z "$was" ] && [ "$whole" -gt 100000000 ] && from=$((whole - 100000000))
  echo "$file $from" > "$mark"
fi
printf 'header = "Authorization: Bearer %s"\n' "$FRONDSIGHT_BOTS_KEY" > "$mark.key"

while [ "$from" -lt "$whole" ]; do
  to=$whole; [ $((to - from)) -gt 5000000 ] && to=$((from + 5000000))
  # Never half a line.
  [ "$(part | tail -c 1 | wc -l)" -eq 1 ] || to=$((to - $(part | tail -n 1 | wc -c)))
  [ "$to" -gt "$from" ] || break
  part | bots > "$mark.part"
  if [ -s "$mark.part" ]; then
    code=$(gzip -c "$mark.part" | curl -sS -m 30 -o /dev/null -w '%{http_code}' -K "$mark.key" -H 'Content-Encoding: gzip' -H 'Content-Type: text/plain' --data-binary @- "$FRONDSIGHT_URL/api/v1/crawls${site:+?site=$site}")
    case $code in
      2??) rm -f "$mark.said" ;;
      *)
        # Once, not every minute. After 301 or 308 the address needs https:// or has a slash too many at its end.
        [ "$code" = "$(cat "$mark.said" 2> /dev/null)" ] || echo "FrondSight answered with $code. The same lines are sent again until it takes them." >&2
        echo "$code" > "$mark.said"; rm -f "$mark.part"; exit 1 ;;
    esac
  fi
  echo "$file $to" > "$mark"; from=$to
  [ $(($(date +%s) - began)) -gt 25 ] && break
done
rm -f "$mark.part"
