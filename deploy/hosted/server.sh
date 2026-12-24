#!/bin/bash
# Makes a server with Debian or Ubuntu ready for the service: security updates that install themselves, swap, a firewall, signing in
# with a key only, Docker, and FrondSight built. cloud-init.yml runs this on a new server. It can be run again at any time, also while
# the service runs, and changes only what is not yet as it should be. With "next" it says what to type next, which is what everybody
# reads who signs in.
set -euo pipefail
umask 022
here=$(dirname "$(readlink -f "$0")")
STATE=/var/lib/frondsight-server LOCK=/run/frondsight-server.lock LOG=/var/log/frondsight-server.log WELCOME=/etc/update-motd.d/99-frondsight
STEP='' COUNT=0

say() { printf '%s\n' "$@"; }
fail() { say "$@" >&2; exit 1; }
newer() { [ "$(printf '%s\n' "$1" "$2" | sort -V | head -1)" = "$1" ]; }
at() { COUNT=$((COUNT + 1)) STEP=$1; say "$STEP ($COUNT of 6)" > "$STATE"; say "" "$COUNT of 6: $STEP"; }
# A new server is not always on the internet at once, and something else may be installing its updates.
again() { local pause; for pause in 5 15 30 60 120; do "$@" && return; say "That did not work. The next try is in $pause seconds."; sleep "$pause"; done; "$@"; }
# Nobody is there to answer a question about a file that was changed, or about what should start again.
packages() { DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get -yq -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "$@"; }
fetch() { packages update && packages install "$@"; }
refresh() { packages update && packages upgrade --with-new-pkgs; }
there() { [ "$(dpkg-query -W -f '${db:Status-Status}' "$1" 2>/dev/null)" = installed ]; }
get() { local name missing=(); for name; do there "$name" || missing+=("$name"); done; [ ${#missing[@]} = 0 ] || again fetch "${missing[@]}"; }

# What to type next, for whoever signs in. Nothing once nothing is missing.
next() {
  local step='' root=(); step=$(cat "$STATE" 2>/dev/null) || true
  # All of it is for root, and at some companies people sign in as somebody else.
  [ -z "$(getent passwd | awk -F: '$3 >= 1000 && $3 < 60000 && $7 !~ /(nologin|false)$/')" ] || ! command -v sudo >/dev/null || root=("  sudo -i")
  if ! flock -n "$LOCK" true; then say "" "This server is still being made ready for FrondSight, and is at this step: $step. All of it takes about ten minutes." "To look on: tail -f $LOG" ""
  elif [ "$step" != "done" ]; then say "" "This server is not ready for FrondSight yet. It stopped at this step: $step. The end of $LOG says why." "This goes on from there:" "${root[@]}" "  $here/server.sh" ""
  elif ! grep -qs '^start ' "$here/confirmed"; then
    say "" "This server is ready for FrondSight. The last of these lines asks for everything that the service needs, and starts it:" "${root[@]}" "  cd $here" "  ./service.sh setup" \
      "If the service has run on another server before, read \"When the server is gone\" in docs/service.md first." ""
  elif ! grep -qs '^ready ' "$here/confirmed"; then say "" "FrondSight runs. This shows what is still missing before the first customer:" "${root[@]}" "  cd $here" "  ./service.sh ready" ""; fi
}
# Root runs this file whenever somebody signs in. So nobody else may be able to put another one in its place.
safe() {
  local path=$here/server.sh
  while [ "$(stat -c %u "$path")" = 0 ] && [ -z "$(find "$path" -maxdepth 0 -perm /022)" ]; do [ "$path" != / ] || return 0; path=$(dirname "$path"); done
  return 1
}

updates() {
  local hour
  # Later on, this would start Docker again, and the service with it.
  command -v docker >/dev/null || again refresh
  get ca-certificates curl git ufw unattended-upgrades
  hour=$(sed -nE "s/^BACKUP_HOUR=[\"']?([0-9]{1,2}).*/\1/p" "$here/.env" 2>/dev/null | tail -1) || true
  # A number that begins with 0 would count as one of eight digits.
  hour=$(((10#${hour:-2} + 2) % 24))
  cat > /etc/apt/apt.conf.d/60frondsight <<END
// Written by deploy/hosted/server.sh. Which updates install themselves is in 50unattended-upgrades: those for security, and not Docker.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
// Some of them count only after a restart. That is two and a half hours after the backup of the night begins, in the time of this server.
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "$(date -d "$hour:30 UTC" +%H:%M)";
END
  systemctl enable --now --quiet apt-daily.timer apt-daily-upgrade.timer
}

swap() {
  local file=/swapfile free
  if (($(free -b | awk '/^Swap/ {print $2}') >= 3 * 1024 ** 3)); then say "There is enough."; return; fi
  # A small one of the company stays, and gets one next to it.
  ! awk 'NR > 1 {print $1}' /proc/swaps | grep -xF "$file" >/dev/null || file=/swapfile2
  rm -f "$file"; free=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
  if ((free < 12)); then say "There is none, because this disk has only $free GB left. That is too little for the service as well."; return; fi
  if hold "$file" fallocate -l 4G "$file" || hold "$file" dd if=/dev/zero of="$file" bs=1M count=4096 status=none; then
    grep -q "^$file " /etc/fstab || say "$file none swap sw 0 0" >> /etc/fstab
    say "Made $file, with 4 GB."
  else rm -f "$file"; say "There is none, because this server does not allow it. While it builds a new version, it can run out of memory."; fi
}
# Not every kind of disk gives a file at once that can be used for this. On one that keeps old states of files, this one must have none.
hold() { rm -f "$1" && touch "$1" && chmod 600 "$1" && { chattr +C "$1" 2>/dev/null || true; } && "${@:2}" && mkswap "$1" >/dev/null && swapon "$1"; }

# This keeps people out of what programs of the server itself listen to. Docker goes around it: what a container publishes is open to
# everybody, whatever stands here. So compose.yml publishes only ports 80 and 443 of Caddy, and nothing else may ever be added there
# that not everybody may reach. Caddy speaks no HTTP/3, so nothing is open over UDP.
firewall() {
  local port ports; ports=$(secure | awk '$1 == "port" {print $2}') || ports=''
  # The last word is for a server that people reach through another port than the one that is set.
  for port in ${ports:-22} "${SSH_CONNECTION##* }" 80 443; do [ -z "$port" ] || ufw allow "$port/tcp" >/dev/null; done
  ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
  ufw --force enable >/dev/null
  ufw status | sed -n '/ALLOW/p'
}
# How people sign in, as it counts now. Before the first one does, a folder can be missing that this needs.
secure() { mkdir -p /run/sshd; sshd -T; }

# Programs try passwords all day. But on a server without a key, a password is the only way in, and stays.
signing() {
  local how file=/etc/ssh/sshd_config.d/10-frondsight.conf
  how=$(secure) || { say "Nobody signs in here with ssh."; return; }
  if ! grep -qE '^(passwordauthentication|kbdinteractiveauthentication) yes' <<<"$how"; then say "It takes keys and no passwords."; return; fi
  if ! grep -q '^authenticationmethods any' <<<"$how"; then say "Nothing was changed, because this server asks for more than one thing."; return; fi
  if ! keyed; then say "It still takes passwords, because nobody has a key here. Put yours into ~/.ssh/authorized_keys, sign in with it, and run this again: $here/server.sh"; return; fi
  mkdir -p "${file%/*}"
  say "# Written by deploy/hosted/server.sh, because somebody has a key here. The first word counts, so this comes before the other files." "PasswordAuthentication no" "KbdInteractiveAuthentication no" > "$file"
  how=$(secure) || how='passwordauthentication yes'
  if grep -qE '^(passwordauthentication|kbdinteractiveauthentication) yes' <<<"$how"; then rm -f "$file"; say "It still takes passwords, because /etc/ssh/sshd_config says so in a place that comes first. Write there: PasswordAuthentication no"; return; fi
  systemctl try-reload-or-restart ssh
  say "It takes keys only from now on."
}
# Whether somebody has a key who is root or may become it. A line that only tells people to sign in as somebody else is none.
keyed() {
  local name id home shell
  while IFS=: read -r name _ id _ _ home shell; do
    [[ "$shell" != */nologin && "$shell" != */false ]] || continue
    if [ "$id" = 0 ]; then secure | grep -E '^permitrootlogin (yes|without-password|prohibit-password)' >/dev/null || continue
    else id -nG "$name" | grep -wE 'sudo|admin|wheel' >/dev/null || continue; fi
    ! grep -svE '^[[:space:]]*(#|$)|command="echo ' "$home/.ssh/authorized_keys" >/dev/null || return 0
  done < <(getent passwd)
  return 1
}

docker_itself() {
  local name old=()
  if enough; then say "It is there."; return; fi
  if command -v docker >/dev/null; then
    [ -z "$(ls -A /var/lib/docker/containers 2>/dev/null)" ] || fail "An old version of Docker is here, and it has containers. The service needs Docker 25 and Docker Compose 2.24.4. Bring it up to date, and run this again."
    for name in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do ! there "$name" || old+=("$name"); done
    [ ${#old[@]} = 0 ] || packages remove "${old[@]}"
  fi
  # A log can fill the disk, unless Docker is told how much is enough. The parts of the service say so themselves.
  mkdir -p /etc/docker /etc/apt/keyrings
  [ -e /etc/docker/daemon.json ] || say '{ "log-driver": "json-file", "log-opts": { "max-size": "20m", "max-file": "5" } }' > /etc/docker/daemon.json
  if ! grep -rqs download.docker.com /etc/apt/sources.list /etc/apt/sources.list.d; then
    again curl -fsSL -o /etc/apt/keyrings/docker.asc "https://download.docker.com/linux/$ID/gpg"
    say "Types: deb" "URIs: https://download.docker.com/linux/$ID" "Suites: $VERSION_CODENAME" "Components: stable" "Architectures: $(dpkg --print-architecture)" "Signed-By: /etc/apt/keyrings/docker.asc" > /etc/apt/sources.list.d/docker.sources
  fi
  again fetch docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now --quiet docker
  enough || fail "Docker is here, but it does not answer, or it is older than version 25. This says more: systemctl status docker"
}
enough() { newer 25 "$(docker version -f '{{.Server.Version}}' 2>/dev/null || echo 0)" && newer 2.24.4 "$(docker compose version --short 2>/dev/null | tr -d v || echo 0)"; }

case "${1:-}" in "") ;; next) next; exit ;; *) fail "Write it like this: ./server.sh" ;; esac
[ "$(id -u)" = 0 ] || fail "Only root can do this. Become root with \"sudo -i\", and run it again: $here/server.sh"
# shellcheck source=/dev/null
. /etc/os-release
[[ "$ID" =~ ^(debian|ubuntu)$ ]] || fail "This is for Debian and Ubuntu, and here is ${PRETTY_NAME:-something else}. docs/service.md says what a server needs, so that you can do it by hand."
exec 9> "$LOCK"; flock -n 9 || fail "This is at work already. To look on: tail -f $LOG"
# On a new server nobody has said yet where root is at home, and in which language.
export HOME=${HOME:-/root} LC_ALL=C.UTF-8 SSH_CONNECTION=${SSH_CONNECTION:-}
exec > >(exec 9>&-; exec tee -ia "$LOG") 2>&1; paper=$!
ended() {
  local code=$?
  [ "$code" = 0 ] || say "" "It stopped at this step: $STEP. The lines above say why. When that is put right, this goes on from there: $here/server.sh"
  # The last lines stand there before whoever waits for this goes on.
  exec >&- 2>&-; for _ in 1 2 3 4 5; do kill -0 "$paper" || break; sleep 0.1; done
  exit "$code"
}
trap ended EXIT
say "" "$(date -u '+%F %H:%M') UTC, $PRETTY_NAME"
(($(free -m | awk '/^Mem/ {print $2}') > 7000)) || say "This server has less than 8 GB of memory, which is too little for the service with many visits."
if [ -d "${WELCOME%/*}" ] && safe; then
  say '#!/bin/sh' '# Says what to type next on this server, as long as something is missing.' "[ ! -x '$here/server.sh' ] || exec '$here/server.sh' next" > "$WELCOME"; chmod 755 "$WELCOME"
fi

at "updates"; updates
at "swap"; swap
at "firewall"; firewall
at "signing in"; signing
at "Docker"; docker_itself
at "building FrondSight"; again "$here/service.sh" prepare
say "done" > "$STATE"
# As long as the lock is held, it would say that this is still at work.
exec 9>&-
left=$(next); say "${left:-This server is as it should be.}"
