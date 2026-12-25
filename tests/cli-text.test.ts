import { describe, expect, it } from "vitest";
import { filterIn, FILTERS, find, firstOf, inWords, OWN, SHORT, typed, wordOf, words, type Command } from "../cli/commands.ts";
import { complete } from "../cli/complete.ts";
import { blocks, csv, draw, isPercent, isSeconds, isShare, lasting, narrowed, change } from "../cli/draw.ts";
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
  it("is held against what the server takes, and against a variable that came empty", () => {
    expect(wrong(() => read("visits", "--limit", "400"))).toBe("2: --limit goes from 1 to 250."); expect(wrong(() => read("accounts", "--page", "0"))).toBe("2: --page begins at 1.");
    // It would be the numbers of everybody.
    for (const text of ["country=,", "country= , ", "page~,"]) expect(wrong(() => filterIn(text)), text).toBe(`2: The filter ${JSON.stringify(text)} names nothing.`); expect(wrong(() => read("sources", "--country", ","))).toMatch(/names nothing/);
    expect(wrong(() => read("make-share", "Board", "web,visitors"))).toMatch(/^2: --shows knows no "visitors"\. It takes web, /); expect(wrong(() => read("make-share", "Board", "web", "--password", "open-sesame"))).toMatch(/history of your shell/); expect(read("change-share", "x", "--password", "null").given).toEqual({ id: "x", password: null });
  });
  it("takes an empty list for one only when it is written out", () => {
    // Nobody would get a message any more, and every bot would be counted, because a variable was empty.
    for (const text of [",", " , "]) { expect(wrong(() => read("save-delivery", text)), text).toBe("2: --to names nothing. [] is an empty list."); expect(wrong(() => read("save-bots", "--off", text)), text).toBe("2: --off names nothing. [] is an empty list."); }
    expect(wrong(() => read("save-delivery", ""))).toBe("2: --to got nothing. [] is an empty list."); expect(wrong(() => read("save-bots", "--off", ""))).toBe("2: --off needs something behind it. [] is an empty list.");
    expect(read("save-delivery", "[]").given).toEqual({ to: [] }); expect(read("save-bots", "--off", "[]").given).toEqual({ off: [] });
    const look = { colour: false, takes: [], site: "example.com" }; expect(draw({ to: [] }, { ...look, changed: true })).toBe("example.com\n\nto  none"); expect(draw({ rows: [] }, look)).toContain("Nothing here.");
  });
  it("calls reports by their commands in what the server says", () => { expect(inWords("Ask list_events, run_funnel or get_nothing, with window_hours.", ALL)).toBe("Ask frondsight events, frondsight funnel or get_nothing, with window_hours."); expect(inWords("get_breakdown with by=utm_source gives the values there are.", ALL)).toBe("frondsight breakdown utm_source gives the values there are."); });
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
    const steps = [{ label: "A", count: 10, fromPrevious: 100, fromStart: 100, dropped: 3, waiting: 2, medianSeconds: null }, { label: "B", count: 5, fromPrevious: 50, fromStart: 50, dropped: 0, waiting: 5, medianSeconds: 90 }, { label: "C", count: 0, fromPrevious: 0, fromStart: 0, dropped: 0, waiting: 0, medianSeconds: null }];
    const lines = draw({ steps, entered: 10, completed: 0, medianSeconds: null }, { width: 80, colour: false, takes: [] }).split("\n"), bar = (line: string) => line.split("█").length - 1;
    expect([bar(lines.find(line => line.startsWith("1 "))!), bar(lines.find(line => line.startsWith("2 "))!), bar(lines.find(line => line.startsWith("3 "))!)]).toEqual([40, 20, 0]); expect(lines.slice(lines.findIndex(line => line.startsWith("1 "))).filter(line => line.startsWith("  "))).toEqual(["  3 stopped here, 2 still have time", "  50% of the step before, usually after 1 min 30 s, 5 here still have time", "  0% of the step before"]); expect(lines.at(-1)).toBe("0 of 10 got to the end, 0%.");
    expect(draw({ steps: steps.map(step => ({ ...step, count: 0 })), entered: 0, completed: 0 }, { width: 80, colour: false, takes: [] })).toContain("Nobody began it in this period.");
  });
  it("says what it was narrowed by, and which site and zone it is about", () => {
    expect(narrowed({ country: ["SE", "NO"], "page.hasnt": ["/blog"], "account:plan.is": ["Pro"], "visits.least": ["3"], "utm_source.not": ["\x1b[2Jx"] }, "Nordic")).toBe("Only country SE or NO; page without /blog; account:plan Pro; visits at least 3; utm_source not [2Jx; segment Nordic"); expect(narrowed({}, undefined)).toBeUndefined();
    expect(draw([{ text: "A", at: "2026-12-24T23:30:00.000Z" }], { colour: false, takes: [], site: "example.com", zone: "Asia/Tokyo", only: "Only country SE" })).toBe("example.com, Asia/Tokyo\nOnly country SE\n\ntext  at\nA     2026-12-25 08:30");
  });
  it("writes a change as the app does", () => {
    const changes: [string, number, number, string][] = [["visitors", 110, 100, "+10%"], ["visitors", 90, 100, "-10%"], ["customers", 23, 10, "+13"], ["revenue", 5000, 100, "+4,900"], ["revenue", 1050, 100, "+950%"], ["bounceRate", 0.399, 0.412, "-1.3 points"], ["percentPaid", 3, 2, "+1 points"], ["duration", 190, 252, "-1 min 2 s"], ["return", 1.77, 0.17, "+1.6"], ["visitors", 100, 100, "0%"], ["visitors", 1001, 1000, "0%"], ["customers", 2, 2, "0"], ["bounceRate", 0.4, 0.4, "0 points"]];
    for (const [name, value, before, said] of changes) expect(change(name, value, before), `${name} ${value}`).toBe(said);
    const drawn = draw({ web: { visitors: 110, visits: 4 }, webBefore: { visitors: 100, visits: 0 } }, { width: 80, colour: false, takes: [] }); expect(drawn).toMatch(/visitors +110 +\+10%\nvisits +4$/);
  });
  it("says how many more there are only where it knows", () => {
    const rows = [1, 2, 3].map(value => ({ value })), end = (whole: object, look: object = {}) => draw({ rows, ...whole }, { width: 100, colour: false, takes: ["limit"], limit: 3, ...look }).split("\n\n").slice(1).join();
    expect(end({ more: true })).toBe("3 rows. --limit 100 shows more."); expect(end({ more: true }, { most: 50 })).toBe("3 rows. --limit 50 shows more."); expect(end({ more: true }, { most: 3 })).toBe("3 rows. There are more."); expect(end({ truncated: false })).toBe(""); expect(end({ next: null })).toBe("");
    expect(end({})).toBe("3 rows, as many as you asked for. --limit 100 shows whether there are more."); expect(end({ total: 9 }, { takes: ["limit", "page"], limit: undefined })).toContain("3 of 9 rows. --limit 100 shows more. --page 2 goes on."); expect(end({}, { limit: 4 })).toBe("");
  });
  it("leaves the id of an account whole and in front, and a long list short", () => {
    const id = "10367227-b137-4919-801d-c4086f011865", accounts = [{ id, props: { plan: "Pro", country: "SE", sold_by: "Sales, by somebody with a long name" }, created_at: "2026-11-14T08:18:00Z", first_seen_at: "2026-11-14T08:18:00Z", last_seen_at: "2026-11-14T08:18:00Z", events: 4 }];
    expect(draw({ accounts }, { width: 100, colour: false, takes: ["fields"] })).toMatch(new RegExp(`\\n${id}  `)); expect(draw({ payments: [{ event: "invoice_paid", at: "2026-11-14T08:18:00Z", account: id, amount: 4 }] }, { width: 90, colour: false, takes: [] })).toContain(id);
    const of = Array.from({ length: 60 }, () => ({ account_id: id, since: "2026-11-14T08:18:00Z" })), alerts = [{ name: "Quiet", accounts: of, open: `https://a.example.com/${"x".repeat(60)}` }], small = draw(alerts, { width: 50, colour: false, takes: [] }); expect(small.split("\n").length).toBeLessThan(12); expect(small).toContain(`https://a.example.com/${"x".repeat(60)}`);
    // Whole in a pipe, and without a sea of spaces in the rows beside it.
    const pipe = draw([...alerts, { name: "Other", accounts: [], open: "x" }], { colour: false, takes: [] }); expect(pipe.split(id)).toHaveLength(61); expect(pipe.split("\n").at(-1)!.length).toBeLessThan(200);
  });
  it("draws many days as a line and few numbers as numbers", () => {
    const days = Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, events: i })), drawn = draw({ account: { id: "x" }, back: { days } }, { width: 80, colour: false, takes: [] }); expect(drawn).toContain("--list back.days shows each."); expect(drawn).not.toContain("2026-11-05");
    expect(draw({ average: [1, 0.526, null] }, { colour: false, takes: [] })).toBe("average  100% 52.6% –"); expect(draw({ days: days.map(day => ({ ...day, note: "text" })) }, { colour: false, takes: [] })).toContain("2026-11-05");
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
