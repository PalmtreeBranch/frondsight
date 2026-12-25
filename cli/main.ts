import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { VERSION } from "../lib/version.ts";
import { meant } from "../lib/reports/wrong.ts";
import { addressOf, send, serverFor, type Server } from "./ask.ts";
import { ALWAYS, contents, find, firstOf, inWords, OWN, SHORT, typed, wordOf, words, type Command, type Known, type Site, type Typed } from "./commands.ts";
import { complete, SCRIPTS } from "./complete.ts";
import { csv, draw, isBare, listsOf, mainOf, narrowed, pairs } from "./draw.ts";
import { connection, forget, keep, known, remember, writeAside, type Connection } from "./keep.ts";
import { isAppToken, leave, withBrowser, withKey } from "./login.ts";
import { Stop } from "./stop.ts";
import { broken, clean, cleanJson, cut, left } from "./text.ts";
import { createHash } from "node:crypto";

const { env, stdin, stdout, stderr } = process, DAY = 86_400_000;
const tell = (line: string) => { stderr.write(`${line}\n`); }, print = (text: string) => { stdout.write(text.endsWith("\n") ? text : `${text}\n`); };
/** Whether somebody sits there who can answer. */
const onScreen = () => !!stdin.isTTY && !!stderr.isTTY;
const columns = () => (stdout.isTTY ? stdout.columns || 80 : undefined), page = (text: string) => broken(text, Math.min(columns() ?? 100, 100));
async function question(text: string): Promise<string> {
  const lines = createInterface({ input: stdin, output: stderr });
  try { return (await new Promise<string>((yes, no) => { lines.once("SIGINT", () => { stderr.write("\n"); process.exit(130); }); lines.once("close", () => no(new Stop(2, "Nothing was typed."))); lines.question(text).then(yes, no); })).trim(); } finally { lines.close(); }
}

/** Who asks whom. What the environment says wins over the file, but a token never goes to another address than its own. */
function who(): { now: Connection; kept: boolean } | undefined {
  const kept = connection(), url = env.FRONDSIGHT_URL?.trim(), token = env.FRONDSIGHT_TOKEN?.trim();
  if (token) {
    if (!url) throw new Stop(2, "FRONDSIGHT_TOKEN needs FRONDSIGHT_URL beside it, so that the key goes to the FrondSight that it was made for.");
    if (!/^fs_[\w-]{10,200}$/.test(token)) throw new Stop(2, "FRONDSIGHT_TOKEN holds no key. One begins with fs_.");
    return { now: { address: addressOf(url), kind: isAppToken(token) ? "app" : "key", token }, kept: false };
  }
  if (kept && url && addressOf(url) !== kept.address) throw new Stop(2, `You are signed in to ${kept.address}. FRONDSIGHT_URL names ${addressOf(url)}. Sign in there, or set FRONDSIGHT_TOKEN with it.`);
  // The file can be changed by hand, and the rules for an address hold for it as well.
  return kept && { now: { ...kept, address: addressOf(kept.address) }, kept: true };
}
const signIn = () => new Stop(2, "You are not signed in. Run: frondsight login https://analytics.example.com, with the address of your FrondSight.");

interface Here { server: Server; now: Connection; kept: boolean; list: Known; /** Whether the list was asked for just now. */ fresh(): boolean; /** Asks for the list again, unless that was just done. */ again(): Promise<Known>; /** The next command asks for it. */ outdated(): void }
const markOf = ({ address, client, token }: Connection) => createHash("sha256").update(`${VERSION} ${address} ${client ?? token}`).digest("hex");
async function here(): Promise<Here> {
  const mine = who(); if (!mine) throw signIn();
  const { now, kept } = mine, server = serverFor(now, kept, tell), mark = markOf(now);
  const again = async (): Promise<Known> => {
    const commands = await server.list(), may = (name: string) => commands.some(one => one.name === name && one.open), about = (await server.ask({ name: "whoami", kind: "report", place: true }, {})).value;
    // Domains stand in the list of sites. whoami has the names alone, for a key that reads nothing.
    const sites: Site[] = may("list_sites") ? (await server.ask({ name: "list_sites", kind: "report", place: true }, {})).value : about.sites;
    const list: Known = { at: Date.now(), commands, sites: (Array.isArray(sites) ? sites : []).map(({ id, name, domains, timezone }) => ({ id, name, domains, timezone })) };
    remember(mark, list); return list;
  };
  const old = known(mark), fresh = old && Date.now() - old.at < DAY && old.at <= Date.now();
  let asked = !fresh; const list = fresh ? old : await again();
  return { server, now, kept, list, fresh: () => asked, async again() { if (!asked) { asked = true; Object.assign(list, await again()); } return list; }, outdated: () => remember(mark, { ...list, at: 0 }) };
}

/** How a site is said best: by its domain, unless another one has the same. */
const callOf = ({ id, domains }: Site, all: Site[]): string => { const own = domains?.[0]; return clean(own && all.filter(one => one.domains?.includes(own)).length === 1 ? own : id); };
/** For the line above an answer, where an id says nothing. */
const sayOf = (site: Site, all: Site[]): string => { const own = callOf(site, all); return own === site.id ? clean(site.name) : own; };
/** The site that a command is about. Nothing is guessed: the numbers of another one would look just as good. */
async function siteFor(asked: string | undefined, mine: Here): Promise<Site | undefined> {
  const { list, now } = mine, { sites } = list, wanted = asked ?? env.FRONDSIGHT_SITE?.trim() ?? now.site;
  if (wanted) {
    const same = (one: string) => one.toLowerCase() === wanted.toLowerCase(), found = sites.filter(({ id }) => id === wanted), more = found.length ? found : sites.filter(({ name, domains }) => same(name) || domains?.some(same));
    if (more.length === 1) return more[0];
    // One that was made since the list was kept.
    if (!more.length && !mine.fresh()) { await mine.again(); return siteFor(asked, mine); }
    // A key that may not read hears the names alone. The server knows the domains, and says when it is none of them.
    if (!more.length && sites.length && sites.every(({ domains }) => !domains) && /^[\w-]+(?:\.[\w-]+)+$/.test(wanted)) return { id: wanted, name: wanted };
    const all = sites.flatMap(({ name, domains }) => [name, ...domains ?? []]), near = meant(wanted, all);
    throw new Stop(2, more.length ? `${more.length} sites are called ${JSON.stringify(clean(wanted))}. Use the id: ${more.map(({ id }) => id).join(", ")}.` : `This connection opens no site ${JSON.stringify(clean(wanted))}.${near ? ` Did you mean ${clean(near)}?` : sites.length ? ` It opens ${sites.slice(0, 10).map(({ name }) => clean(name)).join(", ")}${sites.length > 10 ? " and others" : ""}.` : ""}${wanted === now.site && !asked ? " That was the one from frondsight use. Choose another with it." : ""}`);
  }
  if (sites.length < 2) return sites[0];
  const say = `This connection opens ${sites.length} sites.`;
  if (!onScreen() || sites.length > 50) throw new Stop(2, `${say} Say which: --site ${callOf(sites[0], sites)}. Or choose one for all commands: frondsight use ${callOf(sites[0], sites)}`);
  sites.forEach(({ name, domains }, i) => tell(`${String(i + 1).padStart(2)}  ${clean(name)}${domains?.length ? `, ${clean(domains[0])}` : ""}`));
  const number = await question(`${say} Which one? `), one = sites[Number(number) - 1]; if (!/^\d+$/.test(number) || !one) throw new Stop(2, `Type a number from 1 to ${sites.length}.`);
  tell(`Next time: --site ${callOf(one, sites)}, or once and for all: frondsight use ${callOf(one, sites)}`); return one;
}
/** People know a funnel, a key or a shared page by its name and somebody by their address, and the server knows them by an id: where the names stand. */
const LISTS: Record<string, { from: string; part?: string; by: "name" | "email"; what: string }> = { funnel: { from: "list_funnels", by: "name", what: "funnel" }, key: { from: "list_keys", by: "name", what: "key" }, share: { from: "list_shares", by: "name", what: "shared page" }, person: { from: "list_people", part: "people", by: "email", what: "person" }, invitation: { from: "list_people", part: "invitations", by: "email", what: "invitation" } };
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
async function byName(command: Command, given: Record<string, unknown>, { server, list }: Here, site?: Site): Promise<void> {
  const field = ["funnel_id", "ids", "id"].find(one => one in command.settings) ?? "", kind = field === "funnel_id" ? "funnel" : /_(funnel|key|share|person|invitation)s?$/.exec(command.name)?.[1], asked = [given[field] ?? []].flat();
  const isId = (one: unknown) => typeof one !== "string" || (kind === "share" ? /^[\w-]{14,}$/ : UUID).test(one); if (!kind || asked.every(isId)) return;
  const { from: name, part, by, what } = LISTS[kind], from = list.commands.find(one => one.name === name && one.open); if (!from) return;
  const { value } = await server.ask(from, {}, site?.id), rows: Record<string, string>[] = part ? value[part] : value, all = Array.isArray(rows) ? rows : [];
  const found = asked.map(one => {
    if (isId(one)) return one;
    const same = all.filter(row => row[by]?.toLowerCase() === (one as string).toLowerCase()); if (same.length === 1) return same[0].id;
    const near = meant(one as string, all.map(row => row[by])), said = JSON.stringify(clean(one));
    throw new Stop(1, same.length ? `${same.length} are called ${said}. Use the id: ${same.map(({ id }) => clean(id)).join(", ")}.` : `There is no ${what} ${said}.${near ? ` Did you mean ${JSON.stringify(clean(near))}?` : all.length ? ` There ${all.length === 1 ? "is" : "are"}: ${all.slice(0, 20).map(row => clean(row[by])).join(", ")}.` : ""}`);
  });
  given[field] = Array.isArray(given[field]) ? found : found[0];
}
/** The name that the answer has for what would go: what somebody types to say that they have read it. */
function nameIn(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>, own = [row.name, row.email, row.removed].find(one => typeof one === "string" && one.trim()); if (own) return own as string;
  for (const one of Object.values(row)) { const found = Array.isArray(one) ? undefined : nameIn(one); if (found) return found; }
}

async function run(word: string, more: string[]): Promise<void> {
  const mine = await here(); let found = find(word, mine.list.commands);
  // A report that came with an update of the server, since the list was kept.
  if (!found && (Date.now() - mine.list.at > 600_000 || !meant(word, words(mine.list.commands)))) found = find(word, (await mine.again()).commands);
  if (!found) {
    const near = meant(word, [...words(mine.list.commands), ...Object.keys(OWN)]);
    throw new Stop(2, `There is no command ${JSON.stringify(clean(word))}.${near ? ` Did you mean ${near}?` : ` frondsight help lists them.${mine.now.kind === "app" ? " Sharing, deleting, people and keys need a key from Settings, API and assistants: frondsight login <address> --token" : ""}`}`);
  }
  const { command } = found, { given, always } = typed(command, more, found.given);
  if (always.help) return help([word], mine.list);
  try { await work(command, given, always, mine); } catch (error) {
    if (!(error instanceof Stop) || !error.body) throw error;
    // What could have stood there, where the sentence does not say it.
    const { known } = error.body as { known?: unknown }, all = Array.isArray(known) ? known.filter(one => typeof one === "string").map(clean) : [];
    throw new Stop(error.code, inWords(error.message, mine.list.commands) + (all.length && !all.some(one => error.message.includes(one)) ? ` It can be ${all.slice(0, 20).join(", ")}.` : ""), error.body);
  }
}
async function work(command: Command, given: Record<string, unknown>, always: Typed["always"], mine: Here): Promise<void> {
  if (always.json && always.csv) throw new Stop(2, "Use --json or --csv, not both.");
  if (always.out && existsSync(always.out) && !always.yes) { if (!onScreen()) throw new Stop(2, `${clean(always.out)} is there already. --yes replaces it.`); if (!/^y(es)?$/i.test(await question(`${clean(always.out)} is there already. Replace it? [y/N] `))) throw new Stop(2, "Nothing was asked."); }
  if (command.place && always.site) throw new Stop(2, `${wordOf(command, mine.list.commands)} is about the whole workspace and takes no --site.`);
  const { server } = mine, site = command.place ? undefined : await siteFor(always.site, mine);
  if (command.place && Array.isArray(given.sites)) given.sites = (await Promise.all(given.sites.map(one => siteFor(String(one), mine)))).map(one => one!.id);
  await byName(command, given, mine, site);
  const look = { width: always.out ? undefined : columns(), colour: !always.out && !!stdout.isTTY && !env.NO_COLOR && env.TERM !== "dumb", site: site && sayOf(site, mine.list.sites), zone: site?.timezone, takes: Object.keys(command.settings), limit: given.limit as number | undefined, most: command.settings.limit?.maximum, page: given.page as number | undefined, only: command.kind === "report" ? narrowed(given.filters, given.segment) : undefined };
  // The server wants the name written out also when nothing would go.
  if (always.dry) { given.dry = true; if (command.required.includes("confirm")) given.confirm ??= site?.name; }
  else if (command.kind === "change" && command.destroys) {
    const confirms = "confirm" in command.settings, wanted = typeof given.event === "string" ? given.event : site?.name;
    if (!onScreen() && !always.yes) throw new Stop(2, `${wordOf(command, mine.list.commands)} cannot be undone. Look with --dry what it would do, then add --yes.`);
    if (!always.yes) {
      const { confirm, ...rest } = given, first = await server.ask(command, { ...rest, ...(command.required.includes("confirm") ? { confirm: confirm ?? wanted } : {}), dry: true }, site?.id);
      tell(`This would happen:\n\n${draw(first.value, { ...look, width: stderr.columns || 80, colour: false })}\n`);
      const name = clean((confirms ? wanted : nameIn(first.value)) ?? wordOf(command, mine.list.commands)), said = await question(`It cannot be undone. Type ${name} to go on: `);
      if (said !== name) throw new Stop(2, "That is something else. Nothing was changed.");
      // The words as the server has them. What was typed is the same without the signs that nobody sees.
      if (confirms) given.confirm = wanted;
    } else if (confirms && !given.confirm && command.required.includes("confirm")) throw new Stop(2, `Write the name out, so that a script never hits the wrong one: --confirm ${JSON.stringify(clean(wanted ?? "NAME"))}`);
  }
  const answer = await server.ask(command, given, site?.id);
  if (command.kind === "change" && !always.dry && command.name.endsWith("_site")) mine.outdated();
  if (always.dry && !always.json) tell("Nothing was changed. Without --dry, this would happen:\n");
  let text: string;
  const lists = listsOf(answer.value), list = always.list ?? mainOf(lists), bare = (always.list !== undefined || !lists.size) && isBare(answer.value, always.list);
  if (always.list !== undefined && !lists.has(always.list) && !bare) throw new Stop(2, `This answer has no list ${JSON.stringify(clean(always.list))}.${lists.size ? ` It has ${[...lists.keys()].map(clean).join(", ")}.` : ""}`);
  if (always.json) text = stdout.isTTY && !always.out ? cleanJson(answer.text) : answer.text;
  else if (always.csv) {
    if (bare) tell("The list is empty."); text = bare ? "" : csv(list === undefined ? pairs(answer.value) : lists.get(list)!); const others = [...lists.keys()].filter(name => name !== list);
    if (others.length && !bare && always.list === undefined) tell(`This is the list ${clean(list)}. Also there: ${others.map(clean).join(", ")}. Choose with --list.`);
  } else text = draw(answer.value, { ...look, list: always.list });
  if (!always.out) return print(text);
  try { writeAside(always.out, text.endsWith("\n") ? text : `${text}\n`); } catch (error) { throw new Stop(2, `${clean(always.out)} cannot be written (${(error as NodeJS.ErrnoException).code ?? "unknown"}).`); }
  tell(`Written to ${clean(always.out)}.`);
}

/* This program itself */

async function whoami(json: boolean): Promise<void> {
  const mine = who(); if (!mine) throw signIn();
  const { text, value } = await serverFor(mine.now, mine.kept, tell).ask({ name: "whoami", kind: "report", place: true }, {});
  if (json) return print(stdout.isTTY ? cleanJson(text) : text);
  const sites = value.sites ?? [], rights: { means: string }[] = value.rights ?? [];
  print(page(`Signed in to ${mine.now.address}, ${sites.length} ${sites.length === 1 ? "site" : "sites"}${value.workspace?.name ? ` of ${clean(value.workspace.name)}` : ""}.`));
  print(page(`${mine.now.kind === "key" ? `The key ${JSON.stringify(clean(value.name))}` : "This connection"} may: ${rights.map(({ means }) => clean(means).replace(/^\p{Lu}(?=\p{Ll})/u, one => one.toLowerCase())).join(", ") || "nothing"}.${value.endsAt ? ` It ends on ${clean(value.endsAt).slice(0, 10)}.` : ""}`));
  if (sites.length > 1) print(page(mine.now.site ? `Commands are about ${clean(sites.find(({ id }: Site) => id === mine.now.site)?.name ?? mine.now.site)}.` : `Sites: ${sites.slice(0, 20).map(({ name }: Site) => clean(name)).join(", ")}. Choose one: frondsight use <site>`));
}
async function login(more: string[]): Promise<void> {
  const token = more.includes("--token"), given = more.find(one => /^--token=|^fs_/.test(one)), [address, ...rest] = more.filter(one => one !== "--token");
  if (given) throw new Stop(2, "A key in a command stays in the history of your shell. Give it through standard input: frondsight login <address> --token");
  if (rest.length || address?.startsWith("-")) throw new Stop(2, "Write: frondsight login https://analytics.example.com");
  const where = address ?? env.FRONDSIGHT_URL ?? (onScreen() ? await question("Where is your FrondSight? ") : ""); if (!where) throw new Stop(2, "Say where your FrondSight is: frondsight login https://analytics.example.com");
  const old = connection(); let next: Connection;
  if (token) { addressOf(where); if (stdin.isTTY) { tell("Paste the key and press Enter."); next = withKey(where, await secret()); } else next = withKey(where, contents("-")); await serverFor(next, false, tell).ask({ name: "whoami", kind: "report", place: true }, {}); }
  else next = await withBrowser(where, tell);
  forget(); keep(next);
  // One connection at a time. The one before is ended, and when its server is gone there is nothing left to end.
  if (old) await leave(old).catch(() => { /* See above. */ });
  if (env.FRONDSIGHT_TOKEN) return tell("Signed in. FRONDSIGHT_TOKEN is set as well, and as long as it is, commands use that one.");
  await whoami(false);
}
/** One line that does not show on the screen. */
async function secret(): Promise<string> {
  stdin.setRawMode?.(true); stdin.setEncoding("utf8"); let line = "";
  try { for await (const some of stdin) for (const sign of some as string) { if (sign === "\u0003") { tell(""); process.exit(130); } if (sign === "\r" || sign === "\n" || sign === "\u0004") return line; line = sign === "\u007f" ? line.slice(0, -1) : line + sign; } return line; } finally { stdin.setRawMode?.(false); stdin.pause(); }
}
async function logout(): Promise<void> {
  const old = connection(); if (!old) { forget(); return print("You are not signed in."); }
  let wrong: unknown; try { await leave(old); } catch (error) { wrong = error; }
  forget();
  if (wrong) throw new Stop(3, `The sign-in is forgotten here, but ${old.address} was not told${wrong instanceof Stop ? `: ${wrong.message}` : "."} End it there too, under Settings, API and assistants.`);
  print(old.kind === "key" ? `Forgotten. The key itself still works. Revoke it in FrondSight under Settings, API and assistants, if nobody else uses it.` : `Signed out of ${old.address}.`);
}
async function use([asked, ...rest]: string[]): Promise<void> {
  if (!asked || rest.length) throw new Stop(2, "Write: frondsight use example.com");
  const mine = await here(); if (!mine.kept) throw new Stop(2, "This connection comes from FRONDSIGHT_TOKEN. Set FRONDSIGHT_SITE beside it.");
  const site = await siteFor(asked, mine);
  // Another command can have renewed the token since this one began.
  keep({ ...(connection() ?? mine.now), site: site!.id }); print(`Commands are about ${sayOf(site!, mine.list.sites)} from now on.`);
}
async function version(): Promise<void> {
  const own = `frondsight ${VERSION}`, mine = who(); if (!mine) return print(own);
  const { address } = mine.now; let there: string | undefined;
  try { const { status, text } = await send(`${address}/frondsight.cjs`, {}, 10); there = status === 200 ? /FrondSight (\d+\.\d+\.\d+)/.exec(text.slice(0, 400))?.[1] : undefined; } catch { /* Its own number is enough. */ }
  print(!there ? `${own}. ${address} did not say which version it has.` : there === VERSION ? `${own}, the same as ${address}.` : `${own}. ${address} has ${there}. Get it: curl -fo frondsight ${address}/frondsight.cjs`);
}

const table = (rows: [string, string][]) => { const most = Math.max(...rows.map(([word]) => word.length)), room = columns(); return rows.map(([word, says]) => `  ${left(word, most)}  ${broken(says, Math.max(24, Math.min(room ?? 100, 100) - most - 4)).replaceAll("\n", `\n${" ".repeat(most + 4)}`)}`).join("\n"); };
async function help([asked]: string[], from?: Known): Promise<void> {
  const own = table([...Object.entries(OWN), ["--version", "Which version this is, and which one your FrondSight has"]]), known = from ?? (who() ? (await here()).list : undefined);
  if (!known) { if (asked && !Object.hasOwn(OWN, asked)) throw signIn(); return print(`Your FrondSight in the terminal.\n\nBegin with: frondsight login https://analytics.example.com\n\n${own}`); }
  // The short word where there is one, and what stands first in the description, as far as it goes into a line.
  const all = known.commands, line = (one: Command): [string, string] => [Object.entries(SHORT).find(([, { name, by }]) => name === one.name && !by)?.[0] ?? wordOf(one, all), cut(/^.*?[.:](?= |$)/s.exec(clean(one.description))?.[0].slice(0, -1) || clean(one.title), Math.max(30, Math.min(columns() ?? 100, 100) - 26))];
  if (!asked) {
    const changes = all.filter(({ kind, open }) => kind === "change" && open), closed = all.filter(({ open }) => !open).length;
    return print(`Your FrondSight in the terminal. frondsight help <command> says more about one.\n\nReports\n${table(all.filter(({ kind, open, name }) => kind === "report" && open && name !== "whoami").map(line))}\n\nShort for a breakdown: ${broken(Object.entries(SHORT).filter(([, { by }]) => by).map(([word]) => word).join(", "), Math.min(columns() ?? 100, 100))}\n${changes.length ? `\nChanges\n${table(changes.map(line))}\n` : ""}\nThis program\n${own}${closed ? `\n\n${page(`${closed} more need rights that this connection does not have.`)}` : ""}`);
  }
  if (Object.hasOwn(OWN, asked)) return print(`frondsight ${asked}\n\n${OWN[asked as keyof typeof OWN]}.${asked === "completion" ? "\n\nbash: echo 'source <(frondsight completion bash)' >> ~/.bashrc\nzsh:  echo 'source <(frondsight completion zsh)' >> ~/.zshrc\nfish: frondsight completion fish > ~/.config/fish/completions/frondsight.fish" : asked === "login" ? "\n\nfrondsight login https://analytics.example.com\nfrondsight login https://analytics.example.com --token   with a key, through standard input" : ""}`);
  const found = find(asked, all); if (!found) { const near = meant(asked, [...words(all), ...Object.keys(OWN)]); throw new Stop(2, `There is no command ${JSON.stringify(clean(asked))}.${near ? ` Did you mean ${near}?` : " frondsight help lists them."}`); }
  const { command } = found, first = firstOf(command), rows = Object.entries(command.settings).filter(([name]) => name !== "filters" && !(name in found.given)), about = ([name, { description = "", enum: choices }]: [string, Command["settings"][string]]): [string, string] => [`--${name.replaceAll("_", "-")}`, `${command.required.includes(name) ? "Needed. " : ""}${inWords(clean(description), all)}${choices ? ` One of ${choices.filter(Boolean).join(", ")}.` : ""}`.trim()];
  const always = Object.entries(ALWAYS).filter(([name, { only }]) => !(name in command.settings) && (!only || only === command.kind) && !(name === "site" && command.place) && !(name === "yes" && command.kind === "report")).map(([name, { takes, says }]): [string, string] => [`--${name}${takes ? ` ${takes}` : ""}`, says]);
  // What has to stand there, in the order in which words without an option are read.
  const needed = [...new Set([...(first ? [first] : []), ...command.required])].filter(name => name !== "confirm" && !(name in found.given)), word = (name: string) => name.replace(/_id$/, "");
  const example = [`frondsight ${asked}`, ...needed.map(name => command.settings[name]?.enum?.find(Boolean) ?? `<${word(name)}>`), ...(command.settings.range ? ["--range 90d"] : [])].join(" ");
  print([`frondsight ${asked}${needed.map(name => (command.required.includes(name) ? ` <${word(name)}>` : ` [${word(name)}]`)).join("")}`, page(`${clean(command.title)}. ${inWords(clean(command.description), all)}`), ...(command.open ? [] : [page(`This connection has no right to it.`)]), ...(rows.length ? [`${command.kind === "change" ? "What it takes" : "Settings"}\n${table(rows.map(about))}`] : []),
    ...(command.settings.filters ? [`Filters\n${table([["--filter country=SE,NO", "one of them"], ["--filter 'channel!=Direct'", "everything else"], ["--filter page~/blog", "contains it"], ["--filter 'page!~/blog'", "does not contain it"], ["--country SE", "short for a filter, with the name of each"]])}\n\n${page(inWords(clean((command.settings.filters as { description?: string }).description ?? ""), all))}`] : []), `Always\n${table(always)}`, `Example\n  ${example}`].join("\n\n"));
}

async function main([word, ...more]: string[]): Promise<void> {
  if (word === "__complete") { let now: Known | undefined; try { const mine = who(); now = mine && known(markOf(mine.now)); } catch { /* Somebody pressed Tab and wants no lecture. */ } const found = complete(more, now); return found.length ? print(found.join("\n")) : undefined; }
  if (!word || word === "--help" || word === "-h") return help([]);
  if (word === "--version" || word === "-v") return version();
  if (word.startsWith("-")) throw new Stop(2, `The command comes first: frondsight sources ${clean(word)}. frondsight help lists them.`);
  if (more.some(one => one === "--help" || one === "-h") && Object.hasOwn(OWN, word)) return help([word]);
  switch (word) {
    case "login": return login(more);
    case "logout": case "whoami": { const strange = more.find(one => word === "logout" || one !== "--json"); if (strange) throw new Stop(2, `frondsight ${word} takes no ${JSON.stringify(clean(strange))}.`); return word === "logout" ? logout() : whoami(more.length > 0); }
    case "use": return use(more);
    case "help": return help(more);
    case "completion": { const script = Object.hasOwn(SCRIPTS, more[0] ?? "") ? SCRIPTS[more[0]] : undefined; if (!script) throw new Stop(2, "Say for which shell: frondsight completion bash, zsh or fish."); return print(script); }
    default: return run(word, more);
  }
}

// Somebody looked at the first lines and closed the pipe.
stdout.on("error", error => { if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0); throw error; });
const asked = process.argv.slice(2);
main(asked).catch(error => {
  const stop = error instanceof Stop ? error : undefined;
  if (stop?.body && asked.includes("--json")) tell(cleanJson(JSON.stringify(stop.body))); else tell(stop ? stop.message : `Something broke in this program: ${clean((error as Error)?.message ?? error)}`);
  process.exitCode = stop?.code ?? 1;
});
