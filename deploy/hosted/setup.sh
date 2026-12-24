#!/bin/bash
# The questions behind "./service.sh setup", and the way into .env. service.sh reads this file. It does nothing by itself.

# A setting as Docker reads it from .env. The last line with its name counts.
value() {
  local line found='' text='' sign
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "${line%$'\r'}" =~ ^[[:space:]]*(export[[:space:]]+)?"$1"[[:space:]]*=(.*)$ ]]; then found=${BASH_REMATCH[2]}; fi
  done < .env
  line=${found#"${found%%[![:space:]]*}"}
  case "$line" in
    \"* | \'*)
      # In both kinds of quotes a \ takes the meaning from what follows. In single ones that is only the quote itself.
      found=${line:0:1} line=${line:1}
      while [ -n "$line" ] && [ "${line:0:1}" != "$found" ]; do
        sign=${line:0:1} line=${line:1}
        if [ "$sign" = \\ ]; then case "$found${line:0:1}" in \"[\\\"\$] | "''") sign=${line:0:1} line=${line:1} ;; esac; fi
        text+=$sign
      done ;;
    *) text=${found%%[[:space:]]#*}; text=${text#"${text%%[![:space:]]*}"}; text=${text%"${text##*[![:space:]]}"} ;;
  esac
  printf '%s\n' "$text"
}
# The same value as it has to stand there. Between single quotes, Docker would not take one that ends with a \.
written() {
  local text=$1 sign
  if [[ ! "$text" =~ ^[A-Za-z0-9_.,:/@%+=-]*$ ]]; then
    for sign in \\ \" \$; do text=${text//"$sign"/"\\$sign"}; done
    text="\"$text\""
  fi
  printf '%s\n' "$text"
}
# Puts one setting into .env. Comments and order stay. There is a whole file at every moment, and nobody else can read it.
# No other program gets the value as a word, because everybody on the server could see it in the list of what runs.
keep() {
  local line lines=() at='' free=''
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?"$1"[[:space:]]*= ]]; then at=${#lines[@]}; elif [[ "$line" =~ ^#"$1"= ]]; then free=${#lines[@]}; fi
    lines+=("$line")
  done < .env
  lines[${at:-${free:-${#lines[@]}}}]=$1=$(written "$2")
  store "$(printf '%s\n' "${lines[@]}")"
}
store() {
  local file new; file=$(readlink -f .env) new=$file.$$.new
  if ! { printf '%s\n' "$1" > "$new" && sync "$new" && { chown --reference="$file" "$new" 2>/dev/null || true; } && mv -f "$new" "$file"; }; then rm -f "$new"; fail "$file could not be written, and is as it was. Is the disk full?"; fi
  LAST=$1
}

# ---- Talking to whoever sits there

# What is said, as wide as the window. What begins with two spaces is there to be copied, so it stays on one line.
tell() {
  local line wide='' gap
  # Inside of $( ) the first file is not the window any more.
  if [ -t 1 ]; then { wide=$(stty size <&4 2>/dev/null) || wide=''; } 4>&1; fi
  wide=${wide##* } wide=${wide:-0}
  ((wide <= 100)) || wide=100
  for line; do
    # What stands behind a box stays behind it.
    case "$line" in "[x] "* | "[ ] "*) gap='    ' ;; *) gap='' ;; esac
    # A command that is torn apart would be copied by halves.
    if ((wide > 20 && ${#line} >= wide)) && [ "${line:0:2}" != "  " ]; then sed -E 's/(\.\/service\.sh) ([a-z-]+) (address|names|storage|mail|company|stripe|google|check|--check|on|off|stop|[^ ]+@[^ ]+)\b/\1\x01\2\x01\3/g; s/(\.\/service\.sh) ([a-z-]+)/\1\x01\2/g' <<<"$line" | fold -s -w $((wide - 1 - ${#gap})) | sed "2,\$s/^/$gap/" | tr '\001' ' '
    else printf '%s\n' "$line"; fi
  done
}
# One line from the keyboard, in ANSWER, without the spaces and the invisible signs that come along when something is copied.
typed() {
  local before sign
  ANSWER='' MORE=''
  IFS= read -r -u 3 ANSWER || [ -n "$ANSWER$ENDLESS" ] || halt 1
  # Whoever pastes several lines at once would answer questions that nobody has asked yet.
  if [ -t 3 ]; then while IFS= read -r -u 3 -t 0.05 sign; do MORE=1; done; fi
  before=$ANSWER.
  while [ "$ANSWER" != "$before" ]; do
    before=$ANSWER
    for sign in $'\e[200~' $'\e[201~' ' ' $'\t' $'\r' $'\xc2\xa0' $'\xe2\x80\x8b' $'\xe2\x80\x8e' $'\xe2\x80\x8f' $'\xef\xbb\xbf'; do ANSWER=${ANSWER#"$sign"}; ANSWER=${ANSWER%"$sign"}; done
  done
}
# What somebody has typed before a question was there cannot be the answer to it.
early() {
  local line some=''
  [ -t 3 ] || return 0
  while IFS= read -r -u 3 -t 0.05 line; do some+=$line; done
  [ -z "$some" ] || tell "What was typed before this question does not count."
}
pasted() { [ -z "$MORE" ] || tell "Several lines came at once. Only the first one was taken."; }
# What an arrow key leaves behind cannot be seen, and nobody would find it later.
clean() { [[ "$ANSWER" != *[[:cntrl:]]* ]] || { tell "There was a key in it that leaves no letter, such as an arrow. Type it once more."; return 1; }; }
quiet() { if [ -t 3 ]; then SCREEN=$(stty -g <&3); stty -echo <&3; fi; }
loud() { if [ -n "$SCREEN" ]; then stty "$SCREEN" <&3 2>/dev/null || true; SCREEN=''; fi; }
# Asks for one thing. $1 is the question, $2 what Enter takes, and $3 the command that looks at ANSWER: it can put it right, and when
# it cannot, it says why and gives back 1. Without an answer, and after three wrong ones, the question stays open.
question() {
  local _
  for _ in 1 2 3; do
    tell "" "$1${2:+ [$2]}"
    early; printf '> '; typed; pasted
    ANSWER=${ANSWER:-${2:-}}
    [ -n "$ANSWER" ] || return 1
    if clean && "${3:-true}"; then return 0; fi
  done
  tell "That was the third time, so this stays open for now."; ANSWER=''
  return 1
}
# The same for a secret: $2 is the one that is there already, and neither that nor what is typed is ever shown.
secretly() {
  local _
  for _ in 1 2 3; do
    tell "" "$1${2:+ [there already, Enter keeps it]}"
    quiet; early; printf '(what you type is not shown) > '; typed; loud; say ""; pasted
    if [ -z "$ANSWER" ]; then ANSWER=${2:-}; [ -n "$ANSWER" ]; return; fi
    if clean && "${3:-true}"; then tell "Taken, ${#ANSWER} characters."; return 0; fi
  done
  tell "That was the third time, so this stays open for now."; ANSWER=''
  return 1
}
# A question for a setting. The answer goes into .env at once. $4 is what Enter takes when there is nothing yet.
# <setting> <question> <check> <what Enter takes as long as nothing stands there> <what it takes in any case>
setting() {
  local now; now=$(value "$1")
  question "$2" "${5:-${now:-${4:-}}}" "${3:-}" || return 1
  [ "$ANSWER" = "$now" ] || keep "$1" "$ANSWER"
}
hidden() {
  local now; now=$(value "$1")
  secretly "$2" "$now" "${3:-}" || return 1
  [ "$ANSWER" = "$now" ] || keep "$1" "$ANSWER"
}
yes() { question "$1" "$2" is_yes || ANSWER=no; [ "$ANSWER" = yes ]; }

# What an answer has to look like. Several of them put it right where that is safe.
pick() { local word; for word; do if [ "${word:0:1}" = "${ANSWER,,}" ] || [ "$word" = "${ANSWER,,}" ]; then ANSWER=$word; return; fi; done; return 1; }
is_yes() { pick yes no || { tell "Write yes or no."; return 1; }; }
is_step() { pick again change later || { tell "Write again, change or later."; return 1; }; }
is_name() {
  local LC_ALL=C
  ANSWER=${ANSWER,,} ANSWER=${ANSWER#http*://} ANSWER=${ANSWER%%/*} ANSWER=${ANSWER%.}
  case "$ANSWER" in
    *[!\ -~]*) tell "Only the letters a to z can stand here. A name with others has a second form that starts with xn--, and the page of your domain shows it."; return 1 ;;
    *:*) tell "The address has no port in it. The service always answers on 443."; return 1 ;;
  esac
  if [[ "$ANSWER" =~ ^[0-9.]+$ ]]; then tell "This is a number, and the service needs a name. Browsers trust it only by a name."; return 1; fi
  [[ "$ANSWER" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$ ]] || { tell "This does not look like an address. One looks like stats.example.com."; return 1; }
}
is_host() {
  local LC_ALL=C
  ANSWER=${ANSWER#http*://} ANSWER=${ANSWER#smtp*://}
  # Some pages show the bucket right behind the address.
  case "$ANSWER" in */*) AFTER=${ANSWER#*/} AFTER=${AFTER%%/*} ANSWER=${ANSWER%%/*} ;; esac
  ANSWER=${ANSWER,,}
  [[ "$ANSWER" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]+)?$ ]] || { tell "This does not look like the address of a server. One looks like ${1:-s3.eu-1.example.com}."; return 1; }
}
# Many companies show the port right behind the name of their mail server. Then the next question has it already.
is_mailer() {
  is_host smtp.example.com || return 1
  if [[ "$ANSWER" == *:* ]]; then SMTP[port]=${ANSWER##*:} SMTP[begin]=$(begin_of "${ANSWER##*:}") ANSWER=${ANSWER%:*}; fi
}
is_word() { [[ ! "$ANSWER" =~ [[:space:]/\"\'] ]] || { tell "This is one word, without spaces, slashes and quotes."; return 1; }; }
is_key() { [[ ! "$ANSWER" =~ [[:space:]] ]] || { tell "There is a space in it, and no key has one. Was more copied than the key?"; return 1; }; }
is_port() {
  if [[ ! "$ANSWER" =~ ^[0-9]{1,5}$ ]] || ((10#$ANSWER < 1 || 10#$ANSWER > 65535)); then tell "A port is a number, such as 587."; return 1; fi
  if [ "$ANSWER" = 25 ]; then tell "On port 25 mail servers speak with each other, and nearly every company that rents out servers has closed it. Take 587 or 465."; return 1; fi
}
is_email() {
  local form='^[^][:space:]@<>()[\\",;:]+@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]*[A-Za-z0-9]$'
  ANSWER=${ANSWER#mailto:}; [[ ! "$ANSWER" =~ ^.*\<([^\<\>]+)\>$ ]] || ANSWER=${BASH_REMATCH[1]}
  [[ "$ANSWER" =~ $form ]] || { tell "This does not look like an email address. One looks like help@example.com."; return 1; }
}
is_told() { [ "${ANSWER,,}" != none ] || { tell "The terms cannot do without this."; return 1; }; }
# These two signs keep the companies and their parts from each other in the list.
is_part() { [[ "$ANSWER" != *[\|\;]* ]] || { tell "Write it without | and without a semicolon."; return 1; }; }

# ---- Trying things out

# Docker reads nothing at all while a setting is empty without which nothing can start. Until then something stands in for it.
stand_in() {
  local need name
  unset "${STOOD[@]}"; STOOD=()
  for need in "${NEEDS[@]}"; do name=${need%%|*}; if [ -z "$(value "$name")" ]; then export "$name=setup.invalid"; STOOD+=("$name"); fi; done
}
# Tries something in the container of the app, so that it goes out the way the service does. What it says goes into SAID and what it
# can propose into OFFER. What turned out to be otherwise goes into .env, and that is only ever something about the storage.
hear() {
  local out line state=0
  stand_in; OFFER=() SAID=()
  if [ "$1" = storage ]; then out=$(compose config --format json | once web node scripts/setup.ts storage) || state=$?; else out=$(once web node scripts/setup.ts "$@") || state=$?; fi
  while IFS= read -r line; do
    case "$line" in
      "set BACKUP_S3_"*)
        line=${line#set }
        if [ -z "$CHECKING" ]; then keep "${line%%=*}" "${line#*=}"; else state=1; [ -z "${line#*=}" ] || SAID+=("In .env it has to be: $line"); fi ;;
      "offer "*) line=${line#offer }; OFFER[${line%% *}]=${line#* } ;;
      ?*) SAID+=("$line") ;;
    esac
  done <<<"$out"
  return "$state"
}
try_it() { local state=0; hear "$@" || state=$?; [ ${#SAID[@]} = 0 ] || tell "${SAID[@]}"; return "$state"; }
# The settings of a part that are still empty.
lacks() { local name; for name in ${SETTINGS[$1]}; do [ -n "$(value "$name")" ] || printf '%s ' "$name"; done; }
none() { local text; text=$(value "$1"); [ "${text,,}" = none ]; }
runs() { [ -n "$(compose ps -q web 2>/dev/null)" ]; }

# ---- The address

address_questions() {
  tell "" "People open the service in their browser under a name that belongs to a domain of yours. No website can be there already, so take one that is new, such as stats.example.com."
  setting DOMAIN "The address of the service, without https://" is_name || return 1
  [[ "$ANSWER" == *.*.* ]] || tell "This is the whole domain and not a name below it. If there is a website at $ANSWER, nobody finds it any more."
}
# On a new server the names of customers need another line than the address. Nobody hears of it when that one still leads to the old
# server, and the visits of all these customers are missing. So it is shown here, while somebody sits at the DNS.
address_look() {
  local state=0 goal; goal=$(value OWN_DOMAIN_TARGET)
  own && try_it address "${OWN[@]}" || state=$?
  if [ -z "$CHECKING" ] && [ ${#OWN[@]} != 0 ] && [ -n "$goal" ] && [ "$goal" != "$(value DOMAIN)" ] && ! hear names "${OWN[@]}"; then
    tell "" "The names of customers lead to another name of yours, and that one has to lead here as well." "${SAID[@]}" "This looks there again at any time: ./service.sh setup names"
  fi
  return "$state"
}
# The address from which this server calls others, unless its company translates it on the way. Nobody is asked for this. The system only
# says which of its addresses it would take.
calls_from() { local ip; ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -nE 's/.* src ([0-9.]+).*/\1/p' | head -1) || ip=''; private "$ip" || printf '%s\n' "$ip"; }
# The addresses of this server as others see them, in OWN, the one for IPv4 first.
own() {
  local ip said
  [ ${#OWN[@]} = 0 ] || return 0
  ip=$(calls_from) said=$(value OUTGOING_IP); [ "${said,,}" != none ] || said=''
  if [ -z "$ip" ]; then
    ip=$said
    if [ -n "$CHECKING" ]; then
      [ -n "$ip" ] || { try_it ip && ip=${OFFER[ip]:-}; }
    else
      question "This server does not know its own address on the internet, because its company translates it on the way. What does the page of the company say? With checkip.amazonaws.com, a server of Amazon is asked for it." "${ip:-checkip.amazonaws.com}" is_ip && ip=$ANSWER || ip=''
    fi
    [ -n "$ip" ] || { tell "Without the address of this server, nobody can tell whether the name leads here."; return 1; }
  elif [ -n "$said" ] && [ "$said" != "$ip" ]; then
    tell "OUTGOING_IP is $said, but this server calls from $ip. Customers who opened a firewall for the old address have to know the new one."
  fi
  if [ -z "$CHECKING" ] && [ "$said" != "$ip" ]; then keep OUTGOING_IP "$ip"; fi
  OWN=("$ip")
  while read -r said; do private "$said" || [ "$said" = "$ip" ] || OWN+=("$said"); done < <(ip -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1)
}
private() { case "$1" in "" | 10.* | 127.* | 169.254.* | 192.168.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].* | 100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].* | f[cd]*:* | fe80:*) return 0 ;; esac; return 1; }
is_ip() {
  local part='(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])'
  if [ "$ANSWER" = checkip.amazonaws.com ]; then try_it ip || return 1; ANSWER=${OFFER[ip]:-}; tell "It says $ANSWER."; fi
  if [[ ! "$ANSWER" =~ ^($part\.){3}$part$ ]] || private "$ANSWER"; then tell "That is not an address that others can reach. One looks like 203.0.113.7."; return 1; fi
}

# ---- Names of customers

# Not in the way through all of them, because nothing waits for it. "ready" asks for it before the first customer comes.
names_questions() {
  tell "" "Customers can let the script come from a name of their own, so that fewer blockers stop it. The record in their DNS then leads to the name that you choose here. It stands in the DNS of every one of them, so it can never change. Best is a domain that you use for nothing else, such as names.example.net. The DNS of that domain should not be at Cloudflare."
  setting OWN_DOMAIN_TARGET "Where do their records lead? With off, nobody can add a name." is_target "$(value DOMAIN)"
}
is_target() { [ "${ANSWER,,}" != off ] || { ANSWER=off; return 0; }; is_name; }
names_look() { own && try_it names "${OWN[@]}"; }

# ---- The storage for the backups

storage_questions() {
  tell "" "Every night a copy of the database goes to a storage that speaks S3. It is encrypted before it leaves this server. Take a storage at another company than that of the server, so that trouble with one of them does not reach both. Make a bucket there that is private, and a key that opens only this bucket."
  local before region new=''; before=$(value BACKUP_S3_ENDPOINT); AFTER=''
  setting BACKUP_S3_ENDPOINT "The address of the storage. Its page can call it the endpoint, and it looks like s3.eu-1.example.com." is_host || return 1
  # What another address says about itself goes before what was right for the old one.
  region=$(region_in "$ANSWER"); [ "$ANSWER" = "$before" ] || new=$region
  setting BACKUP_S3_REGION "Its region, such as eu-1." is_word "$region" "$new" &&
    setting BACKUP_S3_BUCKET "The name of the bucket." is_word "" "$AFTER" &&
    hidden BACKUP_S3_KEY "The key. Its page can call it the access key." is_key &&
    hidden BACKUP_S3_SECRET "The secret that belongs to the key." is_key
}
# Most addresses have the region in them. It is only proposed, and tried right after that.
region_in() {
  local host=${1%%:*}
  if [[ "$host" =~ (^|\.)s3[.-]([a-z0-9-]*[a-z0-9])\.[^.]+\. ]]; then printf '%s\n' "${BASH_REMATCH[2]}"; elif [[ "$host" != s3.* && "$host" =~ ^([a-z]+(-[a-z0-9-]+|[0-9]+))\.[^.]+\.[^.]+$ ]]; then printf '%s\n' "${BASH_REMATCH[1]}"; fi
}
storage_look() { tell "" "Writing a small file there, reading it, and deleting it."; try_it storage; }

# ---- Mail

# SMTP_URL in its parts, and back. In an address every sign but letters and digits is written as a number, so that none of them ends a part.
apart() {
  local form='^(smtps?)://(([^:@/]*)(:([^@/]*))?@)?([^:/?@]+)(:([0-9]+))?' url
  url=$(value SMTP_URL) SMTP=()
  [[ "$url" =~ $form ]] || return 0
  SMTP=([begin]=${BASH_REMATCH[1]} [user]=${BASH_REMATCH[3]} [password]=${BASH_REMATCH[5]} [host]=${BASH_REMATCH[6]} [port]=${BASH_REMATCH[8]})
  SMTP[user]=$(plain "${SMTP[user]}") SMTP[password]=$(plain "${SMTP[password]}") SMTP[port]=${SMTP[port]:-$([ "${SMTP[begin]}" = smtps ] && echo 465 || echo 587)}
}
plain() { local text=${1//\\/\\\\}; printf '%b\n' "${text//%/\\x}"; }
coded() (
  # Sign by sign would be letter by letter otherwise, and an address knows only bytes.
  LC_ALL=C out=''
  for ((at = 0; at < ${#1}; at++)); do
    sign=${1:at:1}
    case "$sign" in [A-Za-z0-9._~-]) ;; *) printf -v sign '%d' "'$sign"; printf -v sign '%%%02X' $((sign & 255)) ;; esac
    out+=$sign
  done
  printf '%s\n' "$out"
)
together() {
  local who=''
  [ -z "${SMTP[user]:-}" ] || who=$(coded "${SMTP[user]}")${SMTP[password]:+:$(coded "${SMTP[password]}")}@
  # Without the last part, a server that offers no encryption would get the password all the same.
  printf '%s\n' "${SMTP[begin]}://$who${SMTP[host]}:${SMTP[port]}$([ "${SMTP[begin]}" = smtps ] || echo "?requireTLS=true")"
}
begin_of() { case "$1" in 465 | 2465) echo smtps ;; *) echo smtp ;; esac; }
# Four questions end up in one setting. As long as that was never whole, each answer goes into it at once. A whole one stays until there
# is another whole one.
smtp() {
  [ "$1" != port ] || [ "${SMTP[port]}" = "$ANSWER" ] || SMTP[begin]=$(begin_of "$ANSWER")
  SMTP[$1]=$ANSWER
  if { [ -z "$WHOLE" ] || [ "$1" = password ]; } && [ "$(value SMTP_URL)" != "$(together)" ]; then keep SMTP_URL "$(together)"; fi
}
mail_questions() {
  local from name='' address
  tell "" "Links that confirm an address, new passwords, alerts and summaries go by mail. A company has to send them for you, and is called the sender here. Its page shows what is asked now where it speaks of SMTP."
  apart; WHOLE=${SMTP[password]:-}
  SMTP[port]=${SMTP[port]:-587} SMTP[begin]=${SMTP[begin]:-smtp}
  question "The mail server of the sender, such as smtp.example.com." "${SMTP[host]:-}" is_mailer || return 1; smtp host
  question "Its port." "${SMTP[port]}" is_port || return 1; smtp port
  # Some companies take the same key for both, and then the name is as secret as the password.
  if [ -n "$WHOLE" ] && [ "${SMTP[user]}" = "$WHOLE" ]; then secretly "The user name there." "${SMTP[user]}" || return 1; else question "The user name there." "${SMTP[user]:-}" || return 1; fi
  smtp user
  secretly "The password for it. Some companies call it a key for sending, or an API key." "${SMTP[password]:-}" || return 1; smtp password
  from=$(value MAIL_FROM) address=$from
  if [[ "$from" =~ ^(.*)\<([^\<\>]+)\>$ ]]; then name=${BASH_REMATCH[1]} address=${BASH_REMATCH[2]} name=${name%"${name##*[![:space:]]}"} name=${name#\"} name=${name%\"}; fi
  question "The address that the mails come from, such as hello@example.com. The sender has to know its domain." "$address" is_email || return 1; address=$ANSWER
  question "The name that people see next to it." "${name:-FrondSight}" is_display || return 1
  if [[ "$ANSWER" =~ ^[A-Za-z0-9\ ]+$ ]]; then from="$ANSWER <$address>"; else from="\"$ANSWER\" <$address>"; fi
  [ "$(value MAIL_FROM)" = "$from" ] || keep MAIL_FROM "$from"
}
is_display() { [[ "$ANSWER" != *[\"\\\<\>]* ]] || { tell "Write it without quotes, \\, < and >."; return 1; }; }
# What was confirmed about mail counts for this sender and for this domain, and for no other.
sender() { printf '%s\n' "$(value SMTP_URL)" "$(value MAIL_FROM)" | sum; }
domain_of() { local from; from=$(value MAIL_FROM) from=${from##*@}; printf '%s\n' "${from%>}" | sum; }
mail_look() {
  local turned=''
  tell "" "Signing in at the mail server."
  while ! try_it mail; do
    [ -z "$CHECKING" ] || return 1
    apart
    if [ -n "${OFFER[begin]:-}" ] && [ -z "$turned" ]; then turned=1 SMTP[begin]=${OFFER[begin]}; tell "It was changed to that, and is tried once more."
    elif [ -n "${OFFER[port]:-}" ] && yes "Take port ${OFFER[port]}?" yes; then SMTP[port]=${OFFER[port]} SMTP[begin]=$(begin_of "${OFFER[port]}")
    else return 1; fi
    keep SMTP_URL "$(together)"
  done
  arrived && domain_lines
}
# Only a person can say whether a mail has arrived. Once is enough in the way through all parts, and whoever asks for this one alone
# often wants to know whether mails still arrive.
arrived() {
  local day; day=$(noted mail "$(sender)")
  [ -z "$CHECKING" ] || return 0
  if [ -n "$day" ] && { [ -z "$single" ] || ! yes "A mail arrived, as you said on $day. Shall another one go now?" no; }; then return 0; fi
  question "To which address should a mail go now? Best is one of your own at another company." "$(value SUPPORT_EMAIL)" is_email || return 0
  try_it mail "$ANSWER" || return 1
  question "Has it arrived? Look among the spam as well. Write yes, spam or no." yes is_seen || ANSWER=no
  # What was right once counts no longer.
  [ -z "$day" ] || [ "$ANSWER" = yes ] || mark mail -
  case "$ANSWER" in
    yes) mark mail "$(sender)" ;;
    spam) tell "Then the lines that come now decide. When they are all there, send another one with: ./service.sh setup mail" ;;
    no) tell "The page of the sender shows what has become of it. Often the domain is not verified there yet. It can also take a minute."; return 1 ;;
  esac
}
is_seen() { pick yes spam no || { tell "Write yes, spam or no."; return 1; }; }
domain_lines() {
  local how
  tell "" "Others trust a mail when the DNS of its domain says who may send for it. Three lines do that. SPF names the companies that may. With DKIM the sender signs each mail, and the line holds the key for that. DMARC says what to do with a mail that has neither."
  while :; do
    how=(lines); [ -z "$(noted verified "$(domain_of)")" ] || how+=(verified)
    try_it "${how[@]}" && return 0
    [ -z "$CHECKING" ] || return 1
    question "Enter looks again. When the page of the sender says that the domain is verified, write \"verified\". \"later\" goes on without it." again is_line_step || ANSWER=later
    case "$ANSWER" in verified) mark verified "$(domain_of)" ;; later) return 2 ;; esac
  done
}
is_line_step() { pick again verified later || { tell "Write again, verified or later."; return 1; }; }

# ---- Who runs it

company_questions() {
  # After a try that found something, only that is asked again.
  local wrong=${OFFER[ask]:-}
  asks() { [ -z "$wrong" ] || [[ " $wrong " == *" $1 "* ]]; }
  [ -n "$wrong" ] || tell "" "Who runs the service stands in the terms, in the privacy notice and in the agreement about data. So each of these has to be true, and written as others should read it."
  if asks OPERATOR_NAME; then setting OPERATOR_NAME "The name of the company, as it stands in the register." is_told || return 1; fi
  if asks OPERATOR_ADDRESS; then setting OPERATOR_ADDRESS "Its postal address, on one line." is_told || true; fi
  if asks OPERATOR_NUMBER; then setting OPERATOR_NUMBER "Its registration number with the name of the register, or none." || true; fi
  if asks OPERATOR_VAT; then setting OPERATOR_VAT "Its VAT number, or none." || true; fi
  if asks OPERATOR_LAW; then setting OPERATOR_LAW "The country whose law applies, in English, such as Sweden." is_told || true; fi
  if asks SUPPORT_EMAIL; then setting SUPPORT_EMAIL "The address that customers write to. Somebody has to read it every day." is_email || true; fi
  if asks SUBPROCESSORS; then companies || true; fi
  if asks DATA_REGION; then setting DATA_REGION "Every country in which the server and the storage for the backups stand, in English." "" "$(stand)" || true; fi
  if [ -z "$(value BACKUP_DAYS)" ] || { [ -n "$wrong" ] && asks BACKUP_DAYS; }; then setting BACKUP_DAYS "After how many days is something that was deleted gone from the backups too?" is_days 35 || true; fi
}
is_days() { if [[ ! "$ANSWER" =~ ^[0-9]{1,4}$ ]] || ((10#$ANSWER < 9)); then tell "That is a number of days, and 9 or more, because a whole backup is made once a week."; return 1; fi; }
# Where data can go without a ground of its own. lib/operator.ts has the same list, and a test holds them against each other.
EEA="EU|European Union|EEA|European Economic Area|Austria|Belgium|Bulgaria|Croatia|Cyprus|Czechia|Czech Republic|Denmark|Estonia|Finland|France|Germany|Greece|Hungary|Iceland|Ireland|Italy|Latvia|Liechtenstein|Lithuania|Luxembourg|Malta|Netherlands|Norway|Poland|Portugal|Romania|Slovakia|Slovenia|Spain|Sweden"
inside() {
  local one text=$1 near="^(the )?(${EEA,,})$"
  for one in "," "/" "&" " and "; do text=${text//"$one"/$'\n'}; done
  while IFS= read -r one; do one=${one#"${one%%[![:space:]]*}"} one=${one%"${one##*[![:space:]]}"}; [ -z "$one" ] || [[ "${one,,}" =~ $near ]] || return 1; done <<<"$text"
}
# The companies that handle data, one at a time. The list goes into .env after each of them. Until it is whole, its last part says how
# far it is, and the app does not take such a list. So nobody can sign up with half of it in the agreement.
companies() {
  local now row done=0
  now=$(value SUBPROCESSORS) ROWS=() HOLDS=()
  while IFS= read -r row; do row=${row#"${row%%[![:space:]]*}"} row=${row%"${row##*[![:space:]]}"}; case "$row" in "") ;; unfinished\ [0-9]) done=${row#* } ;; *) ROWS+=("$row") ;; esac; done <<<"${now//;/$'\n'}"
  if [ -z "$now" ] || [ "$done" != 0 ]; then now=''; every_company "$done" || return 1
  # When only the ground is missing for one, nobody has to begin again.
  elif ! none SUBPROCESSORS; then for row in "${!ROWS[@]}"; do ground "$row"; done; listed; fi
  while :; do
    if none SUBPROCESSORS; then
      # Whoever has just said so is not asked twice.
      [ -n "$now" ] || return 0
      tell "" "The agreement says that no other company handles data of your customers."; ROWS=()
      question "Is that right? Enter keeps it, and \"change\" asks for all of them again." keep is_kept || return 1
    else
      tell "" "The agreement names these companies that handle data of your customers:"; for row in "${!ROWS[@]}"; do tell "  $((row + 1)). ${ROWS[row]}"; done
      question "Is that right? Enter keeps it. A number asks for that line again, and \"change\" for all of them." keep is_kept || return 1
    fi
    case "$ANSWER" in keep) return 0 ;; change) ROWS=() HOLDS=() now=''; every_company 0 || return 1 ;; *) correct $((10#$ANSWER - 1)); listed ;; esac
  done
}
# All of the questions, or those that are left. $1 says how far it is.
every_company() {
  tell "" "Now the companies that handle data of your customers for you, one at a time. Write each name as it stands in your contract with them. Enter leaves one out, such as for a server that is your own. Stripe is named by itself, so it does not belong here."
  if (($1 < 1)); then if company "Which company does this server belong to?" "Servers"; then HOLDS+=("$AT"); fi; listed 1; fi
  if (($1 < 2)); then if company "Which company does the storage for the backups belong to$(at_host "$(value BACKUP_S3_ENDPOINT)")?" "Backups"; then HOLDS+=("$AT"); fi; listed 2; fi
  if (($1 < 3)); then apart; company "Which company sends the mails$(at_host "${SMTP[host]:-}")?" "Sending mails" || true; listed 3; fi
  if (($1 < 4)); then company "Which company has the mailbox$(at_host "$(value SUPPORT_EMAIL)")?" "The mailbox for support" || true; listed 4; fi
  while company "Is there another one that handles data of your customers? Enter when that was all." ""; do listed 4; done
  if [ ${#ROWS[@]} != 0 ]; then listed; return; fi
  yes "Then no other company handles data of your customers, and the agreement says so. Is that right?" no || { keep SUBPROCESSORS ""; return 1; }
  keep SUBPROCESSORS none
}
# The countries of the companies to which the server and the storage belong, when both of them were named. One alone says only half of it.
stand() {
  local at country text=''
  [ ${#HOLDS[@]} = 2 ] || return 0
  for at in "${HOLDS[@]}"; do IFS='|' read -r _ country _ <<<"${ROWS[at]}"; country=${country# } country=${country% }; [[ "$text" == *"$country"* ]] || text+="${text:+ and }$country"; done
  printf '%s\n' "$text"
}
at_host() { [ -z "$1" ] || printf ' (%s)' "$1"; }
is_kept() {
  if [[ "$ANSWER" =~ ^[0-9]{1,3}$ ]] && ((10#$ANSWER > 0 && 10#$ANSWER <= ${#ROWS[@]})); then return 0; fi
  pick keep change || { tell "Write keep or change$([ ${#ROWS[@]} = 0 ] || echo ", or a number from 1 to ${#ROWS[@]}")."; return 1; }
}
listed() { local text; text=$(IFS=';'; printf '%s\n' "${ROWS[*]}") text=${text//;/; }; keep SUBPROCESSORS "$text${1:+${text:+; }unfinished $1}"; }
# One company more in ROWS, or a second purpose for one that is there already. $2 is what it is asked for. AT is where it stands.
company() {
  local name country='' purpose='' ground='' row
  AT=0
  question "$1" "" is_part || return 1
  name=$ANSWER
  for row in "${ROWS[@]}"; do [[ "$row" != "$name | "* ]] || { IFS='|' read -r _ country purpose ground <<<"$row"; break; }; AT=$((AT + 1)); done
  country=${country# } country=${country% } purpose=${purpose# } purpose=${purpose% } ground=${ground# }
  question "In which country does it keep this data? In English, such as Germany." "$country" is_part || { tell "Without the country, $name is not in the list."; return 1; }
  [ -z "$country" ] || [[ "$country" == *"$ANSWER"* ]] || ANSWER="$country, $ANSWER"
  country=$ANSWER
  if [ -z "$purpose" ]; then purpose=$2; elif [ -n "$2" ]; then purpose+=", ${2,}"; fi
  question "What does it do for you, in a few words?" "$purpose" is_part || { tell "Without that, $name is not in the list."; return 1; }
  row="$name | $country | $ANSWER"; if inside "$country"; then ground=''; fi
  ROWS[AT]=$row${ground:+ | $ground}
  ground "$AT"
}
# Asks for the line $1 again, and Enter takes what stands there.
correct() {
  local name country purpose ground; IFS='|' read -r name country purpose ground <<<"${ROWS[$1]}"
  question "The name of the company, as it stands in your contract with it." "${name% }" is_part || return 0; name=$ANSWER
  country=${country# }; question "In which country does it keep this data? In English, such as Germany." "${country% }" is_part || return 0
  # The ground of one country says nothing about another.
  [ "$ANSWER" = "${country% }" ] || ground=''; country=$ANSWER
  purpose=${purpose# }; question "What does it do for you, in a few words?" "${purpose% }" is_part || return 0
  ROWS[$1]="$name | $country | $ANSWER"
  ground "$1" "${ground# }"
}
# Outside the EEA the law wants a ground, and only the contract says which one it is. $2 is what Enter takes.
ground() {
  local name country purpose ground; IFS='|' read -r name country purpose ground <<<"${ROWS[$1]}"
  if [ -n "${ground// /}" ] || inside "$country"; then return 0; fi
  question "${country# }is outside the European Economic Area, and the law wants a ground for handing data there. Your contract with ${name% } names it, such as EU-US Data Privacy Framework, adequacy decision or standard contractual clauses." "${2:-}" is_part || return 0
  ROWS[$1]+=" | $ANSWER"
}
company_look() { tell ""; try_it company; }

# ---- Stripe

stripe_questions() {
  local before; before=$(value BILLING_STRIPE_KEY)
  tell "" "With a key of Stripe the service sells plans. With none there are no plans, and nobody has a limit. Take a key for tests first, which starts with rk_test_ or sk_test_, and the live one when everything works." \
    "Best is a restricted key. On the page where Stripe makes one, set these to Write: Customers, Checkout Sessions, Subscriptions, Invoices, Customer portal, Products, Prices, Webhook Endpoints."
  hidden BILLING_STRIPE_KEY "The key, or none." is_key || return 1
  # A signing secret belongs to the side of Stripe on which it was made, that for tests or the live one.
  [ -z "$before" ] || [ "$(side "$before")" = "$(side "$(value BILLING_STRIPE_KEY)")" ] || keep BILLING_STRIPE_WEBHOOK_SECRET ""
  none BILLING_STRIPE_KEY || setting BILLING_TAX "Who takes care of VAT? With managed, Stripe sells in its own name and does all of it. With automatic you sell, and Stripe works out the tax. With off, nobody does." is_tax managed || true
}
is_tax() { pick managed automatic off || { tell "Write managed, automatic or off."; return 1; }; }
is_signing() { [[ "$ANSWER" =~ ^whsec_[A-Za-z0-9+/=_-]+$ ]] || { tell "The signing secret starts with whsec_."; return 1; }; }
side() { case "$1" in *_live_*) echo live ;; *_test_*) echo test ;; *) echo none ;; esac; }
stripe_look() { tell ""; try_it stripe; }

# ---- Signing in with Google

# Not in the way through all of them either. Nothing waits for it, and Google can take days to look at a name.
google_questions() {
  local now; now=$(value GOOGLE_CLIENT_ID)
  tell "" "People can sign in with their Google account instead of a password. For that you make a project at console.cloud.google.com, apart from the one for Search Console, and in it a client of the type \"Web application\". docs/signing-in.md goes through it. There, as the address to return to, belongs:" \
    "" "  https://$(value DOMAIN)/api/google/signin/callback"
  question "The client ID. With off, no page offers it." "$now" is_client || return 1
  if [ "$ANSWER" = off ]; then [ -z "$now" ] || { keep GOOGLE_CLIENT_ID ""; keep GOOGLE_CLIENT_SECRET ""; }; return 0; fi
  # A secret belongs to one client.
  [ "$ANSWER" = "$now" ] || { [ -z "$(value GOOGLE_CLIENT_SECRET)" ] || keep GOOGLE_CLIENT_SECRET ""; keep GOOGLE_CLIENT_ID "$ANSWER"; }
  hidden GOOGLE_CLIENT_SECRET "The client secret. Google shows it only once, when you make the client." is_key
}
is_client() { [ "${ANSWER,,}" != off ] || { ANSWER=off; return 0; }; [[ "$ANSWER" =~ ^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$ ]] || { tell "A client ID ends with .apps.googleusercontent.com."; return 1; }; }
google_look() { tell ""; try_it google; }

# ---- The way through them

declare -A SETTINGS=(
  [address]="DOMAIN" [names]="OWN_DOMAIN_TARGET" [storage]="BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_KEY BACKUP_S3_SECRET" [mail]="SMTP_URL MAIL_FROM"
  [company]="OPERATOR_NAME OPERATOR_ADDRESS OPERATOR_NUMBER OPERATOR_VAT OPERATOR_LAW SUPPORT_EMAIL SUBPROCESSORS DATA_REGION" [stripe]="BILLING_STRIPE_KEY"
  [google]="GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET"
) TITLES=([address]="The address" [names]="Names of customers" [storage]="The storage for the backups" [mail]="Mail" [company]="Who runs it" [stripe]="Stripe" [google]="Signing in with Google") SMTP=() OFFER=()
PARTS=(address storage mail company stripe) STOOD=() OWN=() ROWS=() HOLDS=() SAID=()
ANSWER='' MORE='' ENDLESS='' SCREEN='' CHECKING='' WHOLE='' AFTER='' AT=0 BEFORE='' LAST='' AGAIN='./service.sh setup'

# One part: its questions, and then a try, until it works or somebody goes on without it. In the way through all of them, one that is
# whole is only tried.
part() {
  local asking=1 state single=''
  BEFORE=''; [ "$2" = all ] || single=1
  if [ -z "$(lacks "$1")" ]; then
    [ "$2" != all ] || asking=''
    # What the service runs with is the way back, as long as the new answers have not worked. Who runs it counts at once.
    if [ "$1" != company ] && runs; then BEFORE=$(<.env) LAST=$BEFORE; fi
  fi
  while :; do
    if [ -n "$asking" ] && ! "$1_questions"; then break; fi
    asking=1
    while :; do
      state=0; "$1_look" || state=$?
      if [ "$state" = 0 ]; then BEFORE=''; return 0; fi
      # Somebody else still has to do something, and nothing in .env is wrong.
      if [ "$state" = 2 ]; then BEFORE=''; return 1; fi
      if [ "$1 $2" = "address all" ]; then question "Enter goes on with the rest, and this is looked up again at the end. \"again\" looks now, and \"change\" asks for the address once more." later is_step || ANSWER=later
      else question "Enter tries again. \"change\" asks for it once more, and \"later\" goes on without it." again is_step || ANSWER=later; fi
      case "$ANSWER" in change) continue 2 ;; later) break 2 ;; esac
    done
  done
  if [ -n "$BEFORE" ] && [ "$BEFORE" != "$(<.env)" ]; then
    question "The service runs with the answers of before. Write \"before\" to go back to them, or \"new\" to keep the new ones for its next start." before is_which || ANSWER=before
    [ "$ANSWER" = new ] || go_back
  fi
  BEFORE=''
  tell "" "This stays open. Go on with it at any time: ./service.sh setup $1"
  return 1
}
is_which() { pick before new || { tell "Write before or new."; return 1; }; }
# Only what this very run has written goes back. A line that broke can end hours later, when somebody has long gone on in another one.
go_back() {
  if [ "$(<.env)" = "$LAST" ]; then store "$BEFORE"; tell "" "The answers of before are in .env again."; else tell "" "Somebody else has changed .env meanwhile, so it stays as it is."; fi
}
# The end that nobody planned: Ctrl-C, a connection that breaks, or no more keyboard.
halt() {
  trap '' INT TERM HUP
  loud
  {
    say ""
    if [ -n "$BEFORE" ] && [ "$BEFORE" != "$(<.env)" ]; then go_back; tell "This begins again: $AGAIN"
    else tell "" "Stopped. Every answer until here is in $PWD/.env, and this goes on from there: $AGAIN"; fi
  } 2>/dev/null || true
  exit "$1"
}

setup() {
  local word one parts=() open=() number=0
  for word; do case "$word" in
    --check) CHECKING=1 ;;
    address | names | storage | mail | company | stripe | google) parts+=("$word") ;;
    *) fail "There is no part called \"$word\". There is ${PARTS[*]} names google." ;;
  esac; done
  if [ ${#parts[@]} = 0 ]; then parts=("${PARTS[@]}"); else AGAIN+=" ${parts[*]}"; fi
  tools
  if [ -z "$CHECKING" ]; then settings; elif [ ! -f .env ]; then fail "There is no .env in $PWD yet. This makes one, and asks for what goes into it: ./service.sh setup"; fi
  # Nobody is asked for these on the way through all parts. But whoever wants to know whether all is right wants to know it of these too.
  if [ -n "$CHECKING" ] && [ "${parts[*]}" = "${PARTS[*]}" ]; then
    [ -z "$(value OWN_DOMAIN_TARGET)" ] || parts+=(names)
    [ -z "$(value GOOGLE_CLIENT_ID)$(value GOOGLE_CLIENT_SECRET)" ] || parts+=(google)
  fi
  stand_in; project
  trap loud EXIT; trap 'halt 130' INT; trap 'halt 143' TERM; trap 'halt 129' HUP
  if [ -z "$CHECKING" ]; then
    tell "This asks for what the service needs, one thing after the other, and tries each answer at once. What stands in [brackets] is what Enter takes." \
      "You can stop at any time with Ctrl-C. Every answer is kept in $PWD/.env, and the same command goes on from there."
    [ -n "$(value DOMAIN)" ] || tell "" "Has the service run before, on another server? Then stop here, and put your copy of .env in the place of this one. docs/service.md says how it goes on, under \"When the server is gone\"."
  fi
  fresh web || { tell "" "First the service is built, because the answers are tried from inside of it. That takes some minutes."; build web; }
  for one in "${parts[@]}"; do
    number=$((number + 1))
    if [ ${#parts[@]} = 1 ]; then tell "" "${TITLES[$one]}"; else tell "" "" "$number of ${#parts[@]}. ${TITLES[$one]}"; fi
    if [ -z "$CHECKING" ]; then part "$one" "$([ ${#parts[@]} = 1 ] || echo all)" || open+=("$one")
    elif [ -n "$(lacks "$one")" ]; then tell "" "Not set yet: $(lacks "$one")"; open+=("$one")
    else "${one}_look" || open+=("$one"); fi
  done
  if [ -z "$CHECKING" ]; then finish "$([ ${#parts[@]} = 1 ] && echo "${parts[0]}" || echo all)" "${open[*]}"; return; fi
  # What belongs to no part comes last, when everything else is right.
  if [ ${#open[@]} = 0 ]; then if [ ${#parts[@]} = 1 ] || try_it missing; then tell "" "What can be tried from here is right."; return 0; fi; fi
  fail "" "Something is not right. The lines above say what, and this asks for it again: ./service.sh setup${open[*]:+ ${open[0]}}"
}

# Whether everything runs just as .env says now, and with the version that lies here.
current() {
  local name hash id
  while read -r name hash; do
    id=$(compose ps -q "$name" | head -1)
    [ -n "$id" ] && [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$id")" = "$hash" ] || return 1
  done < <(compose config --hash '*')
  [ "$(image :runs)" = "$(image "")" ]
}
# After the questions: what has changed is taken over, Stripe gets what it needs, and then it says what is left. $1 is the part that
# was asked for, or "all", and $2 what stayed open.
finish() {
  local need left=" $2 "
  for need in "${NEEDS[@]}"; do [ -n "$(value "${need%%|*}")" ] || { tell "" "The service can start as soon as it has an address and a storage for its backups. Go on with that at any time: ./service.sh setup"; return 1; }; done
  if ! current; then
    if [ "$1" != all ] && runs && ! yes "The service takes this over when it starts again. Do that now?" yes; then tell "Later: ./service.sh start"; return 0; fi
    launch || return 1
  fi
  if [[ "$left" == *" address "* ]]; then
    tell "" "Looking again whether the name leads here."
    if address_look; then left=${left/ address / }; else tell "" "The service runs, and nobody can open it before the name leads here. Then this goes on: ./service.sh setup"; fi
  fi
  if [[ "$1" =~ ^(all|address)$ && "$left" != *" address "* ]] && opened; then
    if [ "$1" = all ]; then if myself; then pages; fi; elif ! app account >/dev/null 2>&1; then tell "" "$OUTSIDE"; fi
  fi
  if [[ "$1" =~ ^(all|stripe)$ && "$left" != *" stripe "* ]] && [ -n "$(value BILLING_STRIPE_KEY)" ] && ! none BILLING_STRIPE_KEY; then plans || true; fi
  # In the way through all of them it stands in the list that comes now.
  if [ "$1" = stripe ] && [ "$(side "$(value BILLING_STRIPE_KEY)")" = test ]; then tell "" "THIS IS A KEY FOR TESTS, SO NOBODY PAYS WITH REAL MONEY. When everything works, take the live one with the same command."; fi
  if [ "$1" = all ]; then
    current || launch || true
    tell "" ""; ready --check || tell "" "This shows the list again, and asks for what only you can know: ./service.sh ready"
  fi
  remind
}
# Caddy tries less and less often to get a certificate for a name that led nowhere. Once it leads here, it is told to try now.
opened() {
  hear front "${OWN[0]}" && { tell "" "${SAID[@]}"; return; }
  tell "" "Waiting for the certificate. The first one can take a minute or two."
  compose restart caddy
  try_it front "${OWN[0]}" wait
}
# The account of whoever sits there. Nobody could sign up so far, and a customer has a trial and a limit. Only the one who opens the
# link knows the password.
myself() {
  local said line address=''
  tell "" "" "Your own account"
  if said=$(app account 2>&1); then tell "" "${said##*$'\n'}"; return; fi
  if [[ "$said" =~ ([^[:space:]]+@[^[:space:]]+)" has an account" ]]; then address=${BASH_REMATCH[1]}; fi
  tell "" "You sign in to the service as your customers will, in a workspace of your own that has no limit, no end and no price."
  while question "The email address that you want to sign in with. Take one that only you read." "$address" is_email; do
    address=$ANSWER
    said=$(app account "$address") || break
    tell ""; while IFS= read -r line; do case "$line" in http*) tell "  $line" ;; *) tell "$line" ;; esac; done <<<"$said"
    # Whoever has signed up as a customer before has a password already.
    [[ "$said" == *"Choose the password"* ]] || return 0
    while :; do
      question "Open it on your own computer and choose a password. Enter looks whether that is done, \"change\" asks for the address once more, and \"later\" goes on without it." again is_step || ANSWER=later
      case "$ANSWER" in change) continue 2 ;; later) break 2 ;; esac
      if said=$(app account 2>/dev/null); then tell "" "$said"; return; fi
      tell "" "Nobody has chosen a password for $address yet."
    done
  done
  tell "" "Later: ./service.sh account ${address:-you@example.com}"
  return 1
}
# Whether the service counts the visits to its own public pages. A no changes nothing in .env, so it is only remembered.
pages() {
  local said
  if [ -n "$(value OWN_SITE)" ] || [ -n "$(noted pages)" ]; then return; fi
  if yes "The service can count the visits to its own public pages, such as the front page and the prices, in a site of your workspace. The privacy notice then says so by itself. Whether visitors have to agree to it is a question for your lawyer. Shall it count them?" no; then
    if said=$(app own-site) && [[ "$said" =~ OWN_SITE=([A-Za-z0-9_-]+)$ ]]; then keep OWN_SITE "${BASH_REMATCH[1]}"; tell "" "The site is in your workspace, and counts from the next start on."; fi
  else mark pages; tell "" "Later: ./service.sh own-site"; fi
}
# In a program of its own, because "start" ends at the first thing that goes wrong, and holds the lock until its end.
launch() {
  leftovers
  tell "" "Starting the service."
  WITHIN_SETUP=1 ./service.sh start <&3 || { tell "" "It did not start. The lines above say why. When that is put right: ./service.sh setup"; return 1; }
}
# Whoever bought something with a test key is no customer for the live one, and Stripe would not know them.
leftovers() {
  local count was
  if [ "$(side "$(value BILLING_STRIPE_KEY)")" != live ] || ! answers; then return 0; fi
  was=$(compose exec -T web printenv BILLING_STRIPE_KEY 2>/dev/null) || was=''
  count=$(ask "select count(*) from frondsight.billing where customer_id is not null") || return 0
  if [ "$(side "$was")" != test ] || [ "$count" = 0 ]; then return 0; fi
  yes "The key for tests left $count of its customers here. Nobody paid anything, and the live side of Stripe does not know them. Take them out?" yes || return 0
  ask "delete from frondsight.billing" >/dev/null
}
# What Stripe needs for the plans, and the signing secret, which it shows only once.
plans() {
  local out line found='' state=0
  if [ -n "$(value BILLING_STRIPE_WEBHOOK_SECRET)" ]; then
    compare && return
    yes "Shall this be put right at Stripe now, as far as a program can?" yes || return 1
  else
    yes "Stripe needs the plans, a page where customers find their invoices, and the address of this service. Shall all of that be made there now?" yes || { tell "Later: ./service.sh setup stripe"; return 1; }
  fi
  out=$(app billing setup) || state=$?
  while IFS= read -r line; do case "$line" in
    BILLING_STRIPE_WEBHOOK_SECRET=*) found=${line#*=} ;;
    "Put this into .env "* | "BILLING_STRIPE_WEBHOOK_SECRET is not set."*) ;;
    *) tell "$line" ;;
  esac; done <<<"$out"
  if [ -n "$found" ]; then keep BILLING_STRIPE_WEBHOOK_SECRET "$found"; tell "" "Stripe has given a signing secret, and it is in .env."
  elif [ -z "$(value BILLING_STRIPE_WEBHOOK_SECRET)" ]; then hidden BILLING_STRIPE_WEBHOOK_SECRET "The address was made at Stripe before, and only its Dashboard shows the signing secret of it. Open Webhooks there and this address, and reveal it. It starts with whsec_." is_signing || return 1; fi
  current || launch || return 1
  [ "$state" = 0 ] && compare || { tell "" "When what stands above is done at Stripe: ./service.sh setup stripe"; return 1; }
}
compare() { tell "" "Comparing what stands at Stripe with what is sold here."; app billing check; }
