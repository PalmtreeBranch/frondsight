/** How a program asks a report, on a command line and in JavaScript. Small, because a browser loads it too. */
import { tidy } from "./tidy.ts";

const ADDRESS = "https://analytics.example.com", PATH = "/api/v1/reports/";
/** Where the examples keep the key. A setting of the reader's own server, and none of ours. */
const KEY = "FRONDSIGHT_READ_KEY";
/** One line for each setting, so that each of them can be seen and changed. */
export function curlOf(name: string, settings: [string, string][], { address = ADDRESS, key = `$${KEY}` } = {}): string {
  const header = `-H "Authorization: Bearer ${key}"`, at = address + PATH + name;
  if (isPlain(settings)) return `curl "${at}${settings.map(([name, value]) => `?${name}=${value}`)}" \\\n  ${header}`;
  return [`curl -G ${at}`, header, ...settings.map(([name, value]) => (/^[\w.:/-]+$/.test(value) ? `-d ${name}=${value}` : `--data-urlencode '${name}=${value.replaceAll("'", "'\\''")}'`))].join(" \\\n  ");
}
const isPlain = (settings: [string, string][]) => settings.length < 2 && settings.every(([, value]) => encodeURIComponent(value) === value);

export function askedWith(name: string, ask: Record<string, string>): { curl: string; js: string } {
  const settings = Object.entries(ask), at = ADDRESS + PATH + name, header = "headers: { Authorization: `Bearer ${process.env." + KEY + "}` }";
  return { curl: curlOf(name, settings), js: isPlain(settings) ? `const url = "${at}${settings.map(([name, value]) => `?${name}=${value}`)}";\nconst response = await fetch(url, {\n  ${header},\n});\nconst answer = await response.json();`
    : `const settings = new URLSearchParams(${tidy(ask, undefined, 0, 37).replace(/"([A-Za-z_]\w*)": /g, "$1: ")});\nconst url = \`${at}?\${settings}\`;\nconst response = await fetch(url, {\n  ${header},\n});\nconst answer = await response.json();` };
}
