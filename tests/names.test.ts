import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CALLS, CLICK_IDS, COMMANDS, FIELDS, MARKED, MOVED, TAG, TRACKS } from "../lib/ingest/names.ts";
import { MARKS } from "../lib/links.ts";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), script = ["tracker", "more", "pay-more"].map(name => read(`tracker/${name}.ts`)).join("\n"), guide = read("docs/tracking.md"), server = read("lib/ingest/record.ts");
const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map(match => match.slice(1).find(Boolean)!))].sort(), dashed = (name: string) => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);

it("the list has every attribute of the tag, in the script and in the guide", () => {
  expect(all(script, /\bdata\.([a-zA-Z]+)\b|\bon\("([a-zA-Z]+)"\)/g).map(dashed)).toEqual([...TAG].sort()); expect(all(guide, /^\| `data-(?!fast-)([a-z-]+)/gm)).toEqual([...TAG].sort());
  expect(all(script, /\bwants\("([a-z]+)"\)/g)).toEqual([...TRACKS].sort()); expect(/^\| `data-track="([^"]+)"/m.exec(guide)![1].split(" ").sort()).toEqual([...TRACKS].sort());
});
it("the list has every attribute of other elements", () => {
  const words = (text: string) => all(text, /(data-frondsight-(?:prop-|[a-z]+(?:-[a-z]+)*))/g), camel = (name: string) => name.slice(5).replace(/-(\w?)/g, (_, letter: string) => letter.toUpperCase());
  expect(words(guide).filter(name => !(MARKED as readonly string[]).includes(name))).toEqual([]); expect(MARKED.filter(name => !guide.includes(name))).toEqual([]);
  // Both ways, by the names that the script reads.
  expect(all(script, /\.(frondsight[A-Z][a-zA-Z]*)\b|"(frondsight[A-Z][a-zA-Z]*)"|\^(frondsight[A-Z][a-zA-Z]*)/g)).toEqual(MARKED.map(camel).sort());
});
it("the list has every mark of DataFast that counts here", () => {
  const found = all(read("tracker/moved.ts"), /"\[?(data-fast-[a-z]+(?:-[a-z]+)*)[\]"]/g); expect(found).toEqual([...MOVED].sort()); expect(MOVED.filter(name => !guide.includes(`\`${name}`))).toEqual([]);
});
it("the list has every call and command", () => {
  const calls = script.slice(script.indexOf("const calls:"), script.indexOf("// What this file does not know"));
  expect([...all(calls, /^ {4}([a-z]+)[,:(]/gm), ...all(script, /\bhooks\.([a-z]+) =/g)].sort()).toEqual([...CALLS].sort()); expect(all(guide, /frondsight\("([a-z]+)"/g)).toEqual([...CALLS].sort());
  expect(all(script, /send\("(\$[a-z]+)"/g)).toEqual([...COMMANDS].sort()); expect(all(server, /"(\$[a-z]+)"/g)).toEqual([...COMMANDS].sort());
});
it("ids are kept only of marks that the server knows, and never that of Meta", () => { expect(CLICK_IDS.filter(name => !(name in MARKS))).toEqual([]); expect(CLICK_IDS).not.toContain("fbclid"); });
it("the list has every field that the server reads", () => {
  // Sent for the check of who came from a data center, which reads it once it is there.
  const waiting = ["g"]; expect(all(server, /\b(?:hit|given)\.([a-z]+)\b/g)).toEqual(Object.keys(FIELDS).filter(name => !waiting.includes(name)).sort());
});
