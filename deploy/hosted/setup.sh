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
# Nothing here is a program of its own that gets the value as a word, because others could see that in the list of processes.
keep() {
  local file new line lines=() at='' free='' text
  file=$(readlink -f .env) new=$file.$$.new text=$1=$(written "$2")
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?"$1"[[:space:]]*= ]]; then at=${#lines[@]}; elif [[ "$line" =~ ^#"$1"= ]]; then free=${#lines[@]}; fi
    lines+=("$line")
  done < .env
  lines[${at:-${free:-${#lines[@]}}}]=$text
  if ! { printf '%s\n' "${lines[@]}" > "$new" && sync "$new" && { chown --reference="$file" "$new" 2>/dev/null || true; } && mv -f "$new" "$file"; }; then rm -f "$new"; fail "$file could not be written, and is as it was. Is the disk full?"; fi
}
