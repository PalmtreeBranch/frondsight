import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { carry } from "../lib/href.ts";

/** What goes along from one report to another. */
const asked = "range=90d&from=2026-01-01&to=2026-02-01&per=week&versus=year&renewals=0&country=SE&country=NO&page.has=%2Fblog&reached=paid&account%3Aplan=Pro&account%3Aplan.not=Free&visits.least=2&segment=abc";
const own = "&by=page&sort=revenue&view=recurring&for=list&goal=order&aim=paid&q=x&p=4&id=9&order=asc&day=2026-01-01&credit=last&after=1&kind=demo&draft=%7B%7D&nonsense=1&channel.like=x";

describe("links between reports", () => {
  it("take the time, the filters and the segment along, and leave everything that belongs to a page", () => {
    expect(carry("/s1/revenue", new URLSearchParams(asked + own))).toBe(`/s1/revenue?${new URLSearchParams(asked)}`);
    // A page on the server gets the same address as a record.
    const record: Record<string, string | string[]> = {};
    for (const [key, value] of new URLSearchParams(asked + own)) record[key] = key in record ? [record[key], value].flat() : value;
    expect(carry("/s1/revenue", record)).toBe(`/s1/revenue?${new URLSearchParams(asked)}`);
    expect(carry("/s1", {})).toBe("/s1"); expect(carry("/s1", new URLSearchParams("by=page"))).toBe("/s1");
  });

  it("can add something for the other page, which wins over what comes along", () => {
    expect(carry("/s1/visits", new URLSearchParams("range=30d&country=SE&p=2"), { account: "acme", range: "365d", from: null, country: ["NO", "DK"] })).toBe("/s1/visits?account=acme&range=365d&country=NO&country=DK");
    expect(carry("/s1/visits", { country: "SE", range: "30d" }, { country: null })).toBe("/s1/visits?range=30d");
    expect(carry("/s1/visits", { country: "" }, { by: "" })).toBe("/s1/visits");
  });

  it("take only the time to another site, which has other people", () => expect(carry("/s2", new URLSearchParams(asked + own), {}, "time")).toBe("/s2?range=90d&from=2026-01-01&to=2026-02-01&per=week&versus=year&renewals=0"));

  /** Whoever adds a link from one report to another without `carry` loses the filters and the period of the reader. */
  it("are all made with it", () => {
    const root = fileURLToPath(new URL("..", import.meta.url)), found: string[] = [];
    // The settings themselves are no report, and neither are the pages of a workspace, of an account, a public one, which has no period to lose, and one that says that something is not allowed.
    for (const folder of ["app/[site]", "components"]) for (const file of readdirSync(root + folder, { recursive: true, encoding: "utf8" })) if (/\.tsx?$/.test(file) && !/^(?:settings|account|workspace|public)\/|frame-shell|ask-admin/.test(file)) {
      for (const [i, line] of readFileSync(`${root}${folder}/${file}`, "utf8").split("\n").entries()) for (const match of line.matchAll(/(.{0,40})`\/\$\{(?:site\.id|siteId)\}(?:\/(?:sources|leads|revenue|funnels|events|accounts|visits|live|journeys|retention|alerts|settings)\b[^`]*)?`/g)) {
        if (!/(?:carry|withQuery)\((?:id === "overview" \? )?$|\bpath(?: =|:) $|\bpath=\{$|redirect\($/.test(match[1])) found.push(`${folder}/${file}:${i + 1} ${match[0].trim()}`);
      }
    }
    expect(found, "Write such a link with carry() from lib/href.ts, or the period and the filters are lost on the way.").toEqual([]);
  });
});
