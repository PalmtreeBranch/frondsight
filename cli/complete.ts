import { ALWAYS, FILTERS, find, firstOf, OWN, words, type Known } from "./commands.ts";
import { clean } from "./text.ts";

/** What can stand where somebody presses Tab, out of what is kept, so nothing is asked. Only plain signs: a shell reads these lines. */
export function complete(typed: string[], now: Known | undefined): string[] {
  const all = now?.commands ?? [], last = typed.at(-1) ?? "", before = typed.at(-2) ?? "", dashes = (name: string) => `--${name.replaceAll("_", "-")}`;
  const sites = (now?.sites ?? []).flatMap(({ id, domains }) => (domains?.length ? domains : [id]));
  let found: string[];
  if (typed.length <= 1) found = [...words(all), ...Object.keys(OWN)];
  else {
    const command = find(typed[0], all)?.command, choices = (name: string) => command?.settings[name]?.enum ?? [], [, option, start] = /^--([\w-]+)=(.*)$/s.exec(last) ?? [];
    const behind = (name: string) => (name === "site" ? sites : name === "filter" ? FILTERS.map(one => `${one}=`) : choices(name));
    if (option) return tidy(behind(option.replaceAll("-", "_")), start).map(one => `--${option}=${one}`);
    if (typed[0] === "use") found = sites;
    else if (typed[0] === "help") found = words(all);
    else if (typed[0] === "completion") found = ["bash", "zsh", "fish"];
    else if (before.startsWith("--") && behind(before.slice(2).replaceAll("-", "_")).length) found = behind(before.slice(2).replaceAll("-", "_"));
    else if (!command) found = [];
    else found = [...Object.keys(command.settings).filter(name => name !== "filters").map(dashes), ...(command.settings.filters ? ["--filter"] : []), ...Object.entries(ALWAYS).filter(([, { only }]) => !only || only === command.kind).map(([name]) => dashes(name)), ...(last.startsWith("-") ? [] : choices(firstOf(command) ?? ""))];
  }
  return tidy(found, last);
}
const tidy = (found: string[], start: string) => [...new Set(found.map(clean))].filter(one => one.startsWith(start) && /^[\w.:/=@+-]+$/.test(one));

/** What a shell loads. It hands the words over and takes lines back, and runs nothing that stands in them. */
export const SCRIPTS: Record<string, string> = {
  bash: `_frondsight() {
  local cur=\${COMP_WORDS[COMP_CWORD]} line
  COMPREPLY=()
  while IFS= read -r line; do COMPREPLY+=("$line"); done < <(frondsight __complete "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null)
  [[ \${#COMPREPLY[@]} -eq 1 && \${COMPREPLY[0]} == *= ]] && compopt -o nospace
}
complete -o default -F _frondsight frondsight
`,
  zsh: `#compdef frondsight
_frondsight() {
  local -a found
  found=("\${(@f)$(frondsight __complete "\${(@)words[2,CURRENT]}" 2>/dev/null)}")
  [[ -n "$found" ]] && compadd -a found || _files
}
if [[ "$funcstack[1]" == _frondsight ]]; then _frondsight "$@"; else compdef _frondsight frondsight; fi
`,
  fish: `complete -c frondsight -f -a '(frondsight __complete (commandline -opc)[2..-1] (commandline -ct | string collect -a) 2>/dev/null)'
`,
};
