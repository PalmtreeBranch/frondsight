import { describe, expect, it } from "vitest";
import { filterIn, FILTERS, find, firstOf, OWN, SHORT, typed, wordOf, words, type Command } from "../cli/commands.ts";
import { complete } from "../cli/complete.ts";
import { blocks, csv, draw, isPercent, isSeconds, isShare, lasting } from "../cli/draw.ts";
import { clean, cleanJson, cut, wide } from "../cli/text.ts";
import { ANSWERS, type Fields } from "../lib/docs/answers.ts";
import given from "../lib/docs/examples.json" with { type: "json" };
import { PLACES } from "../lib/docs/workspace.ts";
import { FILTER_KEYS } from "../lib/query/filters.ts";
import { everyChange, everyReport } from "../lib/reports/all.ts";

/** Everything that a server can offer, the way the list says it. */
const ALL: Command[] = [...everyReport().map(one => ({ ...one, kind: "report" as const })), ...everyChange().map(one => ({ ...one, kind: "change" as const }))]
  .map(one => ({ name: one.name, kind: one.kind, title: one.title, description: one.description, settings: one.input.properties as Command["settings"], required: one.input.required ?? [], open: true, destroys: "destroys" in one && one.destroys === true, place: false }));
const by = (word: string) => find(word, ALL)!, read = (word: string, ...more: string[]) => typed(by(word).command, more, by(word).given);
const wrong = (work: () => unknown) => { try { work(); } catch (error) { return `${(error as { code: number }).code}: ${(error as Error).message}`; } return "went through"; };

describe("what a command is called", () => {
  it("is a word of its own for everything that the server has", () => {
    const all = ALL.map(one => wordOf(one, ALL)); expect(new Set(all).size).toBe(all.length);
    for (const word of all) { expect(word).toMatch(/^[a-z][a-z-]+$/); if (word !== "whoami") expect(Object.keys(OWN)).not.toContain(word); }
    for (const one of ALL) { expect(by(one.name).command.name).toBe(one.name); expect(by(wordOf(one, ALL)).command.name).toBe(one.name); }
    for (const [word, { name, by: cut }] of Object.entries(SHORT)) { expect(by(word).command.name, word).toBe(name); if (cut) expect(by(name).command.settings.by.enum, word).toContain(cut); expect(all, word).not.toContain(word); }
  });
  it("keeps the whole name where two would be the same", () => {
    const two = ["get_ad_spend", "list_ad_spend", "get_help"].map(name => ({ ...ALL[0], name })); expect(two.map(one => wordOf(one, two))).toEqual(["get-ad-spend", "list-ad-spend", "get-help"]);
  });
  it("has a first word that is one of its settings", () => { for (const [word, field] of [["funnel", "funnel_id"], ["note", "text"], ["event", "event"], ["sources", "by"], ["stuck-accounts", "funnel_id"], ["delete-note", "id"]]) expect(firstOf(by(word).command), word).toBe(field); });
});

describe("what stands behind a command", () => {
  it("is read as the server wants it", () => {
    expect(read("pages", "--range", "90d", "--limit=5", "--country", "SE", "--filter", "country=NO,DK", "--filter", "page!~/blog").given).toEqual({ by: "page", range: "90d", limit: 5, filters: { country: ["SE", "NO", "DK"], "page.hasnt": ["/blog"] } });
    expect(read("stuck-accounts", "Signup to paid", "2")).toMatchObject({ given: { funnel_id: "Signup to paid", step: 2 } });
    expect(read("overview", "--no-renewals", "--json")).toEqual({ given: { renewals: false }, always: { json: true } });
    expect(read("create-site", "Acme", "--domains", "a.example,b.example", "--timezone", "UTC", "--currency", "EUR").given).toMatchObject({ domains: ["a.example", "b.example"] });
    // What a report calls its own is its own, also when a filter has the name.
    expect(read("bots", "--page", "/pricing").given).toEqual({ page: "/pricing" });
  });
  it("is refused before anything is asked", () => {
    expect(wrong(() => read("sources", "--rang", "7d"))).toBe("2: There is no --rang here. Did you mean --range?");
    expect(wrong(() => read("sources", "--range", "8d"))).toMatch(/^2: --range is one of 30m, .* For other days, use --from and --to\.$/);
    expect(wrong(() => read("sources", "--range", "7d", "--range", "30d"))).toBe("2: --range is there twice.");
    expect(wrong(() => read("sources", "--limit"))).toBe("2: --limit needs something behind it.");
    expect(wrong(() => read("sources", "--limit", "many"))).toBe("2: --limit must be a whole number.");
    expect(wrong(() => read("sources", "--dry"))).toMatch(/^2: There is no --dry here/);
    expect(wrong(() => read("event"))).toMatch(/^2: event is missing: frondsight event <event>/);
    expect(wrong(() => read("bots", "--country", "SE"))).toMatch(/^2: There is no --country here/);
    expect(wrong(() => read("sources", "--filter", "contry=SE"))).toBe('2: There is no filter "contry". Did you mean country?');
    expect(wrong(() => read("connect-payments", "stripe", "--key", "a-secret"))).toMatch(/^2: --key is a secret, and a secret in a command stays in the history of your shell/);
    expect(wrong(() => read("overview", "30d"))).toMatch(/^2: Nothing here takes "30d"/);
  });
  it("narrows by the names that the server knows", () => {
    expect([...FILTERS].sort()).toEqual([...FILTER_KEYS].sort());
    expect(filterIn("account:plan!=Pro")).toEqual(["account:plan.not", ["Pro"]]); expect(filterIn("account:plan.not=x")).toEqual(["account:plan.not.is", ["x"]]);
    expect(filterIn("city=SE:Stockholm")).toEqual(["city", ["SE:Stockholm"]]); expect(filterIn("page=/a?b=c")).toEqual(["page", ["/a?b=c"]]);
    expect(filterIn("event=a\\,b,c")).toEqual(["event", ["a,b", "c"]]); expect(filterIn("visits>=3")).toEqual(["visits.least", ["3"]]);
    expect(wrong(() => filterIn("country"))).toMatch(/^2: "country" is no filter/);
  });
});

describe("text", () => {
  it("cannot steer the terminal", () => {
    expect(clean("\x1b]0;x\x07 a\x9b31mb\u202ec\nd\u2066")).toBe("]0;x a31mbc d");
    const raw = JSON.stringify({ a: "\x1b[2J\x9b31m\u202e" }), shown = cleanJson(raw); expect(shown).not.toMatch(/[\x7f-\x9f\u202e]/); expect(JSON.parse(shown)).toEqual(JSON.parse(raw));
    for (const width of [undefined, 40, 80, 200]) { const drawn = draw({ site: "\x1b[2J", "\x1bkey": 1, note: "A \x1b[31msentence that is long enough.", rows: [{ value: "\x1b]0;x\x07", "\x9bhead": "\u202eabc", of: [{ name: "\x1b[1m" }], deep: { "\x1b": "\x1b" } }] }, { width, colour: false, takes: [] }); expect(drawn, String(width)).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/); }
  });
  it("is as wide as it looks", () => {
    expect([wide("Åsa"), wide("A\u030asa"), wide("東京"), wide("👩‍👩‍👧 x"), wide("🇸🇪"), wide("❤️")]).toEqual([3, 3, 4, 4, 2, 2]);
    expect(cut("東京都庁", 5)).toBe("東京…"); expect(cut("abc", 3)).toBe("abc");
  });
});

describe("the drawing", () => {
  const EXAMPLES = given as unknown as Record<string, { answer: unknown }>;
  it("knows what a number means from its name, as the reference says it", () => {
    const go = (fields: Fields): void => { for (const [name, field] of Object.entries(fields)) { if (field.of) go(field.of); if (field.kind !== "number") continue; const { says } = field;
      if (/from 0 to 1/.test(says)) expect([isShare(name), isPercent(name)], `${name}: ${says}`).toEqual([true, false]);
      if (/percent|hundred/i.test(says)) expect([isShare(name), isPercent(name)], `${name}: ${says}`).toEqual([false, true]);
      if (/\bseconds\b/.test(says)) expect(isSeconds(name), `${name}: ${says}`).toBe(true); } };
    for (const { answer, bare } of Object.values({ ...ANSWERS, ...PLACES } as typeof ANSWERS)) { go(answer); if (bare) go(bare.answer); }
  });
  it("fits every report into every window, and a pipe gets it whole", () => {
    for (const [name, { answer }] of Object.entries(EXAMPLES)) for (const width of [40, 80, 200]) {
      const drawn = draw(answer, { width, colour: false, takes: [], site: "example.com" }); expect(drawn.length, name).toBeGreaterThan(20); expect(drawn, name).not.toMatch(/\[object|undefined|NaN/);
      // Only an address may be longer, so that it can be copied.
      for (const line of drawn.split("\n")) if (!line.includes("://")) expect(wide(line), `${name} at ${width}: ${line}`).toBeLessThanOrEqual(width);
    }
    const long = "x".repeat(300); expect(draw({ rows: [{ value: long, visitors: 1 }] }, { colour: false, takes: [] })).toContain(long);
  });
  it("names the columns that found no room", () => {
    const rows = [{ value: "Direct", extra: 1, visitors: 5, revenue: 10, somethingElse: "a text of some length" }], drawn = draw({ rows }, { width: 60, colour: false, takes: [] });
    expect(draw({ rows }, { width: 62, colour: false, takes: [] })).toMatch(/visitors.*revenue/); expect(drawn.includes("Not shown") || drawn.includes("something else")).toBe(true);
  });
  it("draws a funnel as bars and sums it up", () => {
    const steps = [{ label: "A", count: 10, fromPrevious: 100, fromStart: 100, dropped: 0, medianSeconds: null }, { label: "B", count: 5, fromPrevious: 50, fromStart: 50, dropped: 5, medianSeconds: 90 }, { label: "C", count: 0, fromPrevious: 0, fromStart: 0, dropped: 5, medianSeconds: null }];
    const lines = draw({ steps, entered: 10, completed: 0, medianSeconds: null }, { width: 80, colour: false, takes: [] }).split("\n"), bar = (line: string) => line.split("█").length - 1;
    expect([bar(lines.find(line => line.startsWith("1 "))!), bar(lines.find(line => line.startsWith("2 "))!), bar(lines.find(line => line.startsWith("3 "))!)]).toEqual([40, 20, 0]); expect(lines).toContain("  50% of the step before, 5 stopped, usually after 1 min 30 s"); expect(lines.at(-1)).toBe("0 of 10 got to the end, 0%.");
    expect(draw({ steps: steps.map(step => ({ ...step, count: 0 })), entered: 0, completed: 0 }, { width: 80, colour: false, takes: [] })).toContain("Nobody began it in this period.");
  });
  it("shows no zero where nobody knows", () => {
    expect(draw({ totals: { visitors: 3, bounceRate: null } }, { colour: false, takes: [] })).toMatch(/bounce rate\s+–/); expect(blocks([0, null, 4])).toBe("▁ █");
    expect(draw({ rows: [], period: { from: "2026-12-01T00:00:00Z", to: "2026-12-08T00:00:00Z", timezone: "UTC" } }, { colour: false, takes: [], site: "example.com" })).toBe("example.com, 1 December to 7 December 2026, UTC\n\nNothing in this period.");
    expect([lasting(0), lasting(307_563), lasting(59.6), lasting(3600)]).toEqual(["0 s", "3 d 13 h", "1 min", "1 h"]);
  });
  it("writes cells that no spreadsheet runs", () => { expect(csv([{ page: '=HYPERLINK("https://example.com")', "\x1bshare": 1, share: 0.0303, event: "\x1b]0;x\x07" }])).toBe('\ufeffpage,share,share (%),event\r\n"\'=HYPERLINK(""https://example.com"")",1,3.03,]0;x\r\n'); });
});

describe("the Tab key", () => {
  const now = { at: 0, commands: ALL, sites: [{ id: "s1", name: "$(rm -rf ~)", domains: ["example.com"] }, { id: "s2", name: "Two", domains: ["`x`"] }] };
  it("finishes commands, settings, filters and sites", () => {
    expect(complete(["sour"], now)).toEqual(["sources"]); expect(complete(["sources", "--ran"], now)).toEqual(["--range"]); expect(complete(["sources", "--range", "9"], now)).toEqual(["90d"]); expect(complete(["sources", "--filter", "coun"], now)).toEqual(["country="]);
    expect(complete(["sources", "--range=9"], now)).toEqual(["--range=90d"]); expect(complete(["pages", "--site", ""], now)).toEqual(["example.com"]); expect(complete(["use", ""], now)).toEqual(["example.com"]); expect(complete([""], undefined)).toContain("login"); expect(complete(["nothing", ""], now)).toEqual([]);
    expect(words(ALL)).toContain("countries");
  });
});
