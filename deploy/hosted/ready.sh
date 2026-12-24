#!/bin/bash
# What somebody has confirmed, the copy of .env, and what is missing before the first customer. service.sh reads this file. It does
# nothing by itself.

# One line in the file "confirmed" for each thing: its name, the day, and a sum of the settings that it was about, or of the files. Once
# these change it no longer counts. Nobody can read a setting from its sum.
sum() { sha256sum | cut -c1-64; }
noted() { [ ! -f confirmed ] || NAME=$1 SUM=${2:-} awk '$1 == ENVIRON["NAME"] && (ENVIRON["SUM"] == "" || $3 == ENVIRON["SUM"]) {day = $2} END {if (day) print day}' confirmed; }
mark() { { [ ! -f confirmed ] || NAME=$1 awk '$1 != ENVIRON["NAME"]' confirmed; printf '%s %s %s\n' "$1" "$(date -u +%F)" "${2:--}"; } > "confirmed.$$.new" && mv -f "confirmed.$$.new" confirmed; }
# The sum of these settings.
of() { local name; for name; do printf '%s=%s\n' "$name" "$(value "$name")"; done | sum; }

# ---- The copy of .env

# Of all settings, and not of the remarks between them. Whether strangers can sign up is nothing that a copy has to know.
all_of_it() { grep -vE '^[[:space:]]*(#|$|SIGNUP=)' .env | sum; }
# The last line of .env says which copy it is. So whoever can say what stands there has the whole file, and has opened it.
sign() { local all; all=$(all_of_it); printf '%s-%s\n' "${all:0:4}" "${all:4:4}"; }
stamp() {
  local line; line="# The sign of this copy is $(sign). \"./service.sh copy\" asks for it."
  [ "$(tail -n 1 .env)" = "$line" ] || store "$(grep -v '^# The sign of this copy is ' .env)"$'\n'"$line"
}
# How somebody gets onto this server from their own computer, in who, at and gate of the caller, which is the port: just as whoever types
# this has come. The name of the service can still lead to another server, and .env can hold the address of that one.
way_in() {
  local from
  who=${SUDO_USER:-$(id -un)}; read -r from _ at gate <<<"${SSH_CONNECTION:-}"; gate=${gate:-22}
  # Somebody from outside has called this one, so its company translates the address on the way, and here nobody can see which it was.
  if [ -n "$at" ] && private "$at" && ! private "$from"; then at=''; fi
  if [ -z "$at" ]; then at=${OWN[0]:-$(calls_from)}; at=${at:-$(value OUTGOING_IP)}; fi
  [ -n "$at" ] && [ "${at,,}" != none ] || at="<the address of this server>"
}
# What to type there to get it. Nothing leaves the server by itself. Whoever needs sudo here gets it as a file as well, because the
# window of Windows would write down in other letters what comes through it.
fetch() {
  local who at gate with=scp; way_in
  if [[ "$at" == *:* ]]; then at="[$at]"; fi
  if [ "$who" != "$(id -un)" ]; then with='sftp -s "sudo /usr/lib/openssh/sftp-server"'; fi
  if [ "$gate" != 22 ]; then with+=" -P $gate"; fi
  printf '  %s %s@%s:%s frondsight-settings.txt\n' "$with" "$who" "$at" "$(readlink -f .env)"
}
remind() {
  local day
  [ -z "$(noted copy "$(all_of_it)")" ] || return 0
  day=$(noted copy)
  # Where somebody else looks after .env, it can be that nobody may write into it here.
  (stamp) 2>/dev/null || true
  if [ -n "$day" ]; then tell "" "The settings have changed since you confirmed your copy of .env on $day. Make a new one. On your own computer:"
  else tell "" "Without .env nobody can read the backups, and it lies only on this server. Get a copy of it, on your own computer:"; fi
  tell "$(fetch)" "Put it where your passwords are, and then say so here: ./service.sh copy"
}
copy() {
  local day right ENDLESS=1
  begin; stamp
  right=$(sign) day=$(noted copy "$(all_of_it)")
  if [ -n "$day" ]; then tell "You confirmed on $day that you have a copy of these settings. Its last line has the sign $right."; return; fi
  day=$(noted copy)
  [ -z "$day" ] || tell "The settings have changed since you confirmed your copy on $day." ""
  tell "Without .env nobody can read the backups, and what customers have stored with you encrypted is lost as well. So a copy of it has to lie away from this server. Nothing sends it anywhere by itself." \
    "" "1. On your own computer, and not here, type this into a terminal:" "" "$(fetch)" "" "2. Put all of what stands in that file where your passwords are, such as in a password manager, and delete the file." "3. Open it there, and read its last line."
  question "Which sign stands in the last line of your copy? It looks like 1a2b-3c4d. Enter leaves this for later." "" is_sign || { tell "" "Later: ./service.sh copy"; return 1; }
  mark copy "$(all_of_it)"
  tell "" "That is the right one. When a setting changes it has to be done again, and \"start\" says so."
}
is_sign() {
  [[ "${ANSWER,,}" =~ ([0-9a-f]{4})[-\ ]?([0-9a-f]{4}) ]] || { tell "The sign has eight letters and digits, with a line in the middle."; return 1; }
  [ "${BASH_REMATCH[1]}-${BASH_REMATCH[2]}" = "$right" ] || { tell "This is the sign of another copy. Fetch it once more with the line above."; return 1; }
}

# ---- The door

CLOSED='Strangers cannot sign up, because SIGNUP is off in .env. This lets them in: ./service.sh signup on'
OUTSIDE='You cannot sign in yourself yet. This makes your own account, or a new link for it: ./service.sh account you@example.com'
door() { local text; text=$(value SIGNUP) text=${text,,}; printf '%s\n' "${text:-on}"; }
shut() { [ "$(door)" = off ]; }
# Lets strangers sign up, or keeps them out. Whoever has an account, or a link from "invite", gets in either way.
signup() {
  local ENDLESS=1
  case "${1:-}" in on | off) ;; *) fail "Write it like this: ./service.sh signup on, or: ./service.sh signup off" ;; esac
  begin
  # Any other word keeps everybody out as well, and would count as a setting that is missing.
  [[ "$(door)" =~ ^(on|off)$ ]] || keep SIGNUP off
  if [ "$1" = on ]; then
    hear missing || { tell "Nobody could sign up, because settings are missing. This asks for them: ./service.sh setup" "${SAID[@]}"; return 1; }
    [ -n "$(noted ready)" ] || yes "\"./service.sh ready\" has never said that everything is there for the first customer. Let strangers in all the same?" no || { tell "" "They still cannot sign up."; return 1; }
  fi
  [ "$(door)" = "$1" ] || keep SIGNUP "$1"
  if ! current; then ./service.sh start <&3; elif shut; then tell "$CLOSED"; fi
  shut || tell "" "Strangers can sign up now: https://$(value DOMAIN)/signup"
}

# ---- Before the first customer

good() { tell "[x] $1"; }
due() { DUE=$((DUE + 1)); tell "[ ] $1" "${@:2}"; }
# What only a person can know: a name, the settings that it depends on, and what has to be so. What was confirmed for other settings
# has to be confirmed again. After a change of the legal texts, these have to be read again.
ready() {
  local day last port how kept key wrong=() only='lets in only what it has to, ' unsure='' lacking='' DUE=0 ENDLESS=1
  case "${1:-}" in "") ;; --check) local CHECKING=1 ;; *) fail "Write it like this: ./service.sh ready, or: ./service.sh ready --check" ;; esac
  begin
  tell "Before the first customer:" ""
  if hear missing; then good "Every setting is there."; else lacking=1; due "Settings are missing, so nobody can sign up. This asks for them: ./service.sh setup" "${SAID[@]}"; fi
  # Nobody has to fill these in. But with a mistake in it one does nothing at all, and nobody would notice.
  if [ -n "$(value DEMO)$(value EXAMPLE_LINK)$(value STATUS_URL)$(value OPERATOR_LETTER)" ] && ! hear pages; then due "Something for the public pages stands in .env and does nothing:" "${SAID[@]}"; fi
  if ! runs; then due "The service does not run. This starts it: ./service.sh start"
  elif ! current; then due "Something has changed since the last start. This takes it over: ./service.sh start"; fi
  if ! CHECKING=1 own >/dev/null; then due "Nobody knows the address of this server on the internet. This asks for it: ./service.sh setup address"
  elif hear front "${OWN[0]}"; then good "${SAID[*]}"; else due "${SAID[*]}"; fi
  if [ -z "$(value OWN_DOMAIN_TARGET)" ]; then due "Nobody has chosen yet where the names of customers lead, and that can never change once a customer has added one. This asks for it: ./service.sh setup names"
  elif [ ${#OWN[@]} = 0 ]; then :
  elif hear names "${OWN[@]}"; then good "${SAID[*]}"; else due "Names of customers would not work. This says why: ./service.sh setup names"; fi
  if runs && answers; then if how=$(app account 2>/dev/null); then good "$how"; else due "$OUTSIDE"; fi; fi

  # server.sh puts a firewall in front of the others. These two nobody can close but whoever wanted them open.
  while read -r port how; do only=''; case "$how" in
    container) due "A container publishes port $port to everybody, and no firewall of this server keeps people out. Publish it on 127.0.0.1 only, or take it away." ;;
    allowed) due "A program listens to everybody on port $port, and the firewall has a rule that lets everybody in. This shows its number, and \"ufw delete\" with that number takes it away: ufw status numbered" ;;
    *) wrong+=("A program listens to everybody on port $port, and no firewall of this server keeps people out.") ;;
  esac; done < <(strangers)
  # Only root can ask how people sign in.
  if ! how=$(sshd -T 2>/dev/null); then unsure=1; elif grep -qiE '^(passwordauthentication|kbdinteractiveauthentication) yes' <<<"$how"; then wrong+=("People can sign in with a password, and programs try passwords all day."); fi
  if ! how=$(apt-config dump APT::Periodic::Unattended-Upgrade 2>/dev/null); then unsure=1; elif ! grep -q '"[1-9]' <<<"$how"; then wrong+=("Security updates do not install themselves."); fi
  free -b 2>/dev/null | awk '/^Swap/ && $2 > 0 {found = 1} END {exit !found}' || wrong+=("There is no swap, and an update can run out of memory while it builds the app.")
  if [ ${#wrong[@]} != 0 ]; then due "The server is not as it should be. ${wrong[*]} This puts it right, on Debian and Ubuntu: ./server.sh"
  elif [ -z "$unsure" ]; then good "The server ${only}takes keys and no passwords, and installs security updates by itself."; fi

  day=$(noted mail "$(sender)")
  if [ -n "$day" ]; then good "A mail arrived, as you said on $day."; else due "Nobody has said yet that a mail arrived. This sends one: ./service.sh setup mail"; fi
  if [ -n "$(value MAIL_FROM)" ]; then
    how=(lines); [ -z "$(noted verified "$(domain_of)")" ] || how+=(verified)
    if hear "${how[@]}"; then good "SPF, DKIM and DMARC are there, so others trust the mails."; else due "The domain of the mails has not every line that it needs, so mails can land among the spam. This shows which: ./service.sh setup mail"; fi
  fi

  kept=$(backups info --output=json 2>/dev/null) || kept=""; last=$(grep -oE '"stop":[0-9]+' <<<"$kept" | cut -d: -f2 | sort -n | tail -1) || last=""
  if [ -z "$last" ] && [[ "$(stands <<<"$kept")" != [0-3] ]]; then due "The storage for the backups does not answer as it should, so nobody knows whether there is a backup. This shows what is wrong: ./service.sh status"
  elif [ -z "$last" ]; then due "There is no backup in the storage yet. This makes one now: ./service.sh backup"
  elif (($(date +%s) - last > 26 * 3600)); then due "The last backup is from $(date -u -d "@$last" '+%F %H:%M') UTC, and there should be one every night. This makes one now, or says why it cannot: ./service.sh backup"
  else good "The last backup is from $(date -u -d "@$last" '+%F %H:%M') UTC."; fi
  day=$(noted rehearse "$(of ${SETTINGS[storage]} BACKUP_S3_FOLDER BACKUP_KEY)")
  if [ -z "$day" ]; then due "No backup was ever brought back from this storage, so nobody knows whether that works. This tries it, next to the service: ./service.sh rehearse"
  elif (($(date +%s) - $(date -d "$day" +%s) > 93 * 86400)); then due "A backup was last brought back on $day. Try it every three months: ./service.sh rehearse"
  else good "A backup was brought back as a try on $day."; fi
  if copied; then due "$COPIED"; fi
  if [ -n "$(noted copy "$(all_of_it)")" ]; then good "You have a copy of .env, as you said on $(noted copy)."; else due "$([ -z "$(noted copy)" ] && echo "No copy of .env lies away from this server, as far as anybody has said here." || echo "Your copy of .env from $(noted copy) is older than the settings.") This shows how to get one: ./service.sh copy"; fi
  if [ -n "$(noted views)" ]; then good "During an update on $(noted views), every page view was stored."; else due "Nobody has looked yet whether an update loses page views. Start ./service.sh views in one window, and run ./service.sh update in another."; fi

  key=$(value BILLING_STRIPE_KEY)
  if none BILLING_STRIPE_KEY; then good "There are no plans, so nobody pays and nobody has a limit."
  elif [ "$(side "$key")" = test ]; then due "STRIPE HAS A KEY FOR TESTS, SO NOBODY PAYS WITH REAL MONEY. When everything works, take the live one: ./service.sh setup stripe"
  elif [ -n "$key" ]; then if runs && app billing check >/dev/null 2>&1; then good "Stripe is live, and what stands there is what is sold here."; else due "Something about Stripe is not right. This says what: ./service.sh billing check"; fi; fi

  asked "$unsure"
  tell ""
  if [ "$DUE" != 0 ]; then
    tell "Not ready yet. $([ "$DUE" = 1 ] && echo "One point is" || echo "$DUE points are") open."
    if [ -n "$lacking" ]; then :; elif shut; then tell "Strangers cannot sign up meanwhile."; else tell "Strangers can sign up all the same. This keeps them out: ./service.sh signup off"; fi
    return 1
  fi
  mark ready; tell "Ready."
  if ! shut; then return 0; fi
  if [ -n "$CHECKING" ]; then tell "" "$CLOSED"
  elif yes "Strangers cannot sign up yet. Let them in now?" no; then signup on
  else tell "" "Later: ./service.sh signup on"; fi
}
# Ports on which others can talk to a program of this server, besides those that belong to the service and to signing in, and what opens
# them. What a container publishes is open whatever the firewall says. Of everything else only root can tell what stands in front of it.
strangers() {
  local port wall mine; mine=$(sshd -T 2>/dev/null | awk '$1 == "port" {print $2}') || mine=''
  { docker ps --format '{{.Ports}}' | tr ',' '\n' | sed -nE '/^ *(127\.|\[::1\])/d; s/^.*:([0-9]+(-[0-9]+)?)->.*$/\1 container/p'
    if [ "$(id -u)" = 0 ]; then
      wall=$(ufw status verbose 2>/dev/null) || wall=''
      ss -Hltn 2>/dev/null | awk '{print $4}' | sed -nE '/^(127\.|\[::1\]|\[::ffff:127\.)/d; s/^.*:([0-9]+)$/\1/p' | while read -r port; do
        if [[ "$wall" != "Status: active"*"Default: "[dr]e*" (incoming)"* ]]; then say "$port open"; elif lets_in "$wall" "$port"; then say "$port allowed"; fi
      done
    fi
  } | sort -nu | while read -r port wall; do case " 22 80 443 ${mine//$'\n'/ } " in *" $port "*) ;; *) say "$port $wall" ;; esac; done
}
# Whether a rule of the firewall, which describes itself as $1, lets everybody in at the port $2. Rules for UDP and for single addresses do not.
lets_in() {
  awk -v port="$2" '/ (ALLOW|LIMIT)( IN)? +Anywhere/ && !/\/udp/ {
      sub(/ +(ALLOW|LIMIT) .*/, ""); if ($1 == "Anywhere") open = 1
      count = split($0, parts, /[ ,\/]+/)
      for (i = 1; i <= count; i++) if (parts[i] ~ /^[0-9]+(:[0-9]+)?$/) {split(parts[i] ":" parts[i], ends, ":"); if (port + 0 >= ends[1] + 0 && port + 0 <= ends[2] + 0) open = 1}
    } END {exit !open}' <<<"$1"
}
asked() {
  local changed at mail companies item name on text day
  at=https://$(value DOMAIN) changed=$(sed -nE 's/^export const CHANGED = "([^"]+)".*/\1/p' ../../lib/legal/texts.ts 2>/dev/null) || changed=''
  mail=$(value SUPPORT_EMAIL) companies=$(value SUBPROCESSORS); companies=$(tr ';' '\n' <<<"$companies" | sed -E 's/^ *([^|]*[^| ]) *\|.*/\1/' | paste -sd, - | sed 's/,/, /g')
  local points=(
    "watch|$(of DOMAIN)|Another service asks for $at/api/health and $at/api/health?work every few minutes, and has written to you when you stopped web for a try."
    "support|$(of SUPPORT_EMAIL)|Somebody reads what comes to ${mail:-SUPPORT_EMAIL} every day, also when you are away."
    "companies|$(of SUBPROCESSORS DATA_REGION)|DATA_REGION and SUBPROCESSORS are true, and you have an agreement on data processing with every company that handles data for you$(case "$companies" in "" | none) ;; *) echo ": $companies" ;; esac)."
    "measures|$(printf '%s' "$changed" | sum)|What Annex III of $at/dpa says about backups, logs and encryption is true for this server. It is when you use deploy/hosted as it is."
    "legal|$({ of ${SETTINGS[company]}; printf '%s' "$changed"; } | sum)|You have read $at/terms, $at/privacy and $at/dpa as they stand there, and so has a lawyer."
    "officer|-|You have decided whether you need a data protection officer."
    "second|-|A second person can do all of this, or knows whom to ask."
  )
  none BILLING_STRIPE_KEY || points=("bought|$(side "$(value BILLING_STRIPE_KEY)" | sum)|You have signed up as a customer would$(! shut || echo ", with a link from ./service.sh invite"), bought a plan, changed it and cancelled it. What only the Dashboard of Stripe can set is set, as docs/service.md lists it." "${points[@]}")
  [ -z "$1" ] || points=("server|-|The server lets in only ports 22, 80 and 443, takes keys and no passwords, and installs security updates by itself." "${points[@]}")
  tell "" "The rest only you can know.$([ -n "$CHECKING" ] || echo " Enter leaves a point open.")" ""
  for item in "${points[@]}"; do
    name=${item%%|*} text=${item#*|} on=${text%%|*} text=${text#*|} day=$(noted "$name" "$([ "$on" = - ] || echo "$on")")
    if [ -n "$day" ]; then good "$text You said so on $day."
    elif [ -n "$CHECKING" ]; then due "$text"
    elif yes "$text Is that so?" no; then mark "$name" "$on"; else DUE=$((DUE + 1)); fi
  done
}
# What a new server needs before anybody sits there: .env with its secrets, and everything that takes its time.
prepare() {
  tools; settings; stand_in; project; alone
  # Then the newest version lies here already, or waits for an update.
  if runs; then say "The service runs, so there is nothing to build beforehand."; return; fi
  built db web
  docker compose pull caddy
  say "" "Everything is built. This asks for what the service needs, and starts it: ./service.sh setup"
}
