import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CALLS, CLICK_IDS, COMMANDS, FIELDS, MARKED, TAG, TRACKS } from "../lib/ingest/names.ts";
import { MARKS } from "../lib/links.ts";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), script = read("tracker/tracker.ts"), guide = read("docs/tracking.md"), server = read("lib/ingest/record.ts");
const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map(match => match.slice(1).find(Boolean)!))].sort();

it("the list has every attribute of the tag, in the script and in the guide", () => {
  expect(all(script, /\bdata\.([a-z]+)\b|\bon\("([a-z]+)"\)/g)).toEqual([...TAG].sort()); expect(all(guide, /^\| `data-([a-z]+)/gm)).toEqual([...TAG].sort());
  expect(all(script, /\bwants\("([a-z]+)"\)/g)).toEqual([...TRACKS].sort()); expect(/^\| `data-track="([^"]+)"/m.exec(guide)![1].split(" ").sort()).toEqual([...TRACKS].sort());
});
it("the list has every attribute of other elements", () => {
  const words = (text: string) => all(text, /(data-frondsight-(?:prop-|[a-z]+))/g);
  expect(words(guide).filter(name => !(MARKED as readonly string[]).includes(name))).toEqual([]); expect(MARKED.filter(name => !guide.includes(name))).toEqual([]); expect(MARKED.filter(name => !script.includes(name) && !script.includes(`"${name.slice(5).replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())}"`))).toEqual([]);
});
it("the list has every call and command", () => {
  expect(all(script, /command === "([a-z]+)"/g)).toEqual([...CALLS].sort()); expect(all(script, /send\("(\$[a-z]+)"/g).filter(name => !(COMMANDS as readonly string[]).includes(name))).toEqual([]); expect(all(server, /"(\$[a-z]+)"/g)).toEqual([...COMMANDS].sort());
});
it("ids are kept only of marks that the server knows, and never that of Meta", () => { expect(CLICK_IDS.filter(name => !(name in MARKS))).toEqual([]); expect(CLICK_IDS).not.toContain("fbclid"); });
it("the list has every field that the server reads", () => {
  // Sent for the check of who came from a data center, which reads it once it is there.
  const waiting = ["g"]; expect(all(server, /\b(?:hit|given)\.([a-z]+)\b/g)).toEqual(Object.keys(FIELDS).filter(name => !waiting.includes(name)).sort());
});
