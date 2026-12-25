import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { makeSite, reset, sql, stop } from "./helpers.ts";
import { can, RIGHTS as ALL, ROLES, type Right, type Role } from "../lib/auth/roles.ts";
import { INVITE_DAYS } from "../lib/billing/plans.ts";
import { recordLeads } from "../lib/ingest/leads.ts";
import { recordIdentify, recordServerEvents } from "../lib/ingest/record.ts";
import { parseMapping } from "../lib/sync/mapping.ts";
import { placeReports } from "../lib/reports/manage.ts";
import { reports } from "../lib/reports/registry.ts";
import { parseSpend } from "../lib/spend.ts";
import { RIGHTS } from "../lib/stripe/client.ts";
import { PER_WORKSPACE } from "../lib/workspace/caps.ts";

/** What somebody copies out of a guide has to work, so the guides are held against the code. */
const root = join(import.meta.dirname, ".."), read = (path: string) => readFileSync(join(root, path), "utf8");
const guides = ["README.md", "SECURITY.md", "CHANGELOG.md", "CONTRIBUTING.md", "components/arc-pro/LICENSE.md", ...readdirSync(join(root, "docs")).filter(name => name.endsWith(".md")).map(name => `docs/${name}`)];
const files = (path: string): string[] => readdirSync(join(root, path), { withFileTypes: true }).flatMap(item => (item.isDirectory() ? files(`${path}/${item.name}`) : /\.(ts|tsx|mjs)$/.test(item.name) ? [`${path}/${item.name}`] : []));
const blocks = (text: string, language: string) => [...text.matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\``, "gm"))].map(match => match[1]);
/** The address GitHub gives a heading. */
const anchor = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const anchors = (path: string) => read(path).replace(/^```[\s\S]*?^```/gm, "").split("\n").filter(line => /^#+ /.test(line)).map(line => anchor(line.replace(/^#+ /, "")));

it("links to files and headings that exist", () => {
  const broken: string[] = [];
  for (const guide of guides) for (const [, , target] of read(guide).replace(/^```[\s\S]*?^```/gm, "").matchAll(/(\]\(|src=")([^)"\s]+)[)"]/g)) {
    if (/^https?:/.test(target)) continue;
    const [path, heading] = target.split("#"), file = path ? relative(root, join(root, dirname(guide), path)) : guide;
    if (!existsSync(join(root, file)) || (heading && !anchors(file).includes(heading))) broken.push(`${guide}: ${target}`);
  }
  expect(broken).toEqual([]);
});

describe("settings", () => {
  const listed = [...read(".env.example").matchAll(/^#?([A-Z_]+)=/gm)].map(match => match[1]);
  // Docker Compose reads these itself, and a database to read from can have any name.
  const ofCompose = ["COMPOSE_PROFILES", "DOMAIN", "POSTGRES_PASSWORD", "SOURCE_DATABASE_URL"];

  it("lists every setting that the code reads, and no other", () => {
    const code = [...files("lib"), ...files("app"), "proxy.ts", "scripts/start.mjs", "scripts/smoke.ts"].map(read).join("\n");
    const used = new Set([...code.matchAll(/(?:process\.env\.|numberEnv\(")([A-Z][A-Z_]+)/g)].map(match => match[1]));
    // Set by Node, Next or the host, by the programs of others, and for the tests to point at made-up companies.
    const given = ["HOSTNAME", "NODE_ENV", "NEXT_PHASE", "NEXT_RUNTIME", "VERCEL", "AWS_LAMBDA_FUNCTION_NAME", "FRONDSIGHT_URL", "FRONDSIGHT_WRITE_KEY", "STRIPE_API_URL", "CALL_INSTEAD"];
    expect([...used].filter(name => !listed.includes(name) && !given.includes(name))).toEqual([]);
    expect(listed.filter(name => !used.has(name) && !ofCompose.includes(name))).toEqual([]);
    for (const name of ofCompose.slice(1, 3)) expect(read("docker-compose.yml")).toContain(`\${${name}`);
  });

  it("lists what the key from Stripe has to be allowed to read", () => {
    const [, list] = /^These are the permissions: (.+)\.$/m.exec(read("docs/server.md"))!;
    expect(list.split(/, | and (?=[A-Z])/)).toEqual(RIGHTS.map(right => right.name));
  });

  it("names only settings that exist", () => {
    const unknown: string[] = [];
    for (const guide of guides) for (const block of blocks(read(guide), "ini")) for (const [, name] of block.matchAll(/^([A-Z][A-Z_]+)=/gm)) if (!listed.includes(name)) unknown.push(`${guide}: ${name}`);
    expect(unknown).toEqual([]);
  });

  it("names only screens that exist", () => {
    const tabs = [...read("app/[site]/settings/page.tsx").match(/const TABS = .*/)![0].matchAll(/label: "([^"]+)"/g)].map(match => match[1]), sources = read("app/[site]/sources/page.tsx");
    for (const guide of guides) for (const [, page, tab] of read(guide).matchAll(/\*\*(Settings|Sources) → ([^*→]+?)(?: →[^*]*)?\*\*/g))
      expect(page === "Settings" ? tabs.includes(tab) : sources.includes(`"${tab}"`), `${guide}: ${page} → ${tab}`).toBe(true);
  });

  it("explains every attribute of the script that exists, and no other", () => {
    const table = [...read("docs/tracking.md").split("\n## Script settings\n")[1].split("\n## ")[0].matchAll(/^\| `data-([a-z-]+)(?:="[^`]*)?` \|/gm)].map(([, name]) => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())), code = read("tracker/tracker.ts") + read("tracker/more.ts");
    expect([...new Set([...code.matchAll(/\bdata\.([a-zA-Z]+)\b|\bon\("([a-zA-Z]+)"\)/g)].map(match => match[1] ?? match[2]))].sort()).toEqual(table.sort());
  });
});

it("says of each role what it may do, and leaves nothing out", () => {
  // What each row of the table is about, in the same order.
  const about: Right[][] = [["read", "visits", "money"], ["read"], ["notes", "spend"], ["manage"], ["share"], ["share"], ["manage"], ["read"], ["keys"], ["export"], ["erase"], ["remove", "delete"], ["people"], ["plan"]];
  const guide = read("docs/people.md"), [head, , ...rows] = guide.split("\n## From a program")[0].split("\n").filter(line => line.startsWith("|")).map(line => line.split("|").slice(1, -1).map(cell => cell.trim()));
  expect(head.slice(1)).toEqual(Object.values(ROLES).map(role => role.label)); expect(rows.length).toBe(about.length);
  // An empty cell is a no. Where a role may do a part of it, or not everybody may, the cell says which.
  rows.forEach(([what, ...cells], i) => (Object.keys(ROLES) as Role[]).forEach((role, n) => { if (/^(Yes)?$/.test(cells[n])) expect(about[i].every(right => can(role, right)), `${what}: ${role}`).toBe(cells[n] === "Yes"); }));
  expect(rows.flatMap(([, ...cells]) => cells).filter(cell => !/^(Yes)?$/.test(cell))).toEqual(["Whoever is in for all sites"]);
  expect((Object.keys(ALL) as Right[]).filter(right => !about.flat().includes(right))).toEqual(["send", "bots"]); expect(guide).toContain(`one of the ${PER_WORKSPACE.people} people`); expect([INVITE_DAYS, /works for seven days/.test(guide)]).toEqual([7, true]);
});

describe("examples", () => {
  beforeEach(reset);
  afterAll(stop);
  const now = new Date("2026-12-22T12:00:00Z"), server = read("docs/server.md");
  /** What an example sends to an address. */
  const body = (path: string) => { const call = blocks(server, "bash").find(block => block.includes(`/api/v1/${path}`)); return JSON.parse(call!.match(/-d '([\s\S]*?)'/)![1]); };

  it("has a mapping that can be pasted, and a line for each of its settings", () => {
    const text = read("docs/database.md"), [mapping, more] = blocks(text, "json").map(block => parseMapping(JSON.parse(block)));
    expect([mapping.accounts!.length, mapping.events!.length, more.subscriptions!.length, more.leads!.length]).toEqual([1, 3, 1, 1]);
    const explained = new Set([...text.matchAll(/^\| ((?:`[a-z_]+`(?:, )?)+) \|/gm)].flatMap(match => [...match[1].matchAll(/`([a-z_]+)`/g)].map(name => name[1])));
    const known = [...read("lib/sync/mapping.ts").matchAll(/known\(item, \[\.\.\.BASE, ([^\]]+)\]/g)].flatMap(match => JSON.parse(`[${match[1]}]`) as string[]), base = JSON.parse(read("lib/sync/mapping.ts").match(/const BASE = (\[[^\]]+\])/)![1]) as string[];
    expect([...new Set([...base, ...known])].filter(name => !explained.has(name))).toEqual([]);
    expect([...explained].filter(name => ![...base, ...known].includes(name))).toEqual([]);
  });

  it("sends events, accounts, leads and ad spend the way the server takes them", async () => {
    const site = await makeSite();
    expect(await recordServerEvents(site, body("events").events, now)).toMatchObject({ accepted: 1, errors: [], droppedProps: [] });
    expect(await recordIdentify(site, JSON.parse(blocks(server, "json")[0]), now)).toEqual({ droppedProps: [], account: "org_1", user: null, visit: null, created: false });
    expect(await recordLeads(site, [body("leads")], now)).toEqual({ added: 1, updated: 0, erased: 0, errors: [], droppedProps: [] });
    expect((await sql("select status, channel, utm_campaign from frondsight.leads"))[0]).toEqual({ status: "new", channel: "Paid social", utm_campaign: "autumn-video" });
    expect(body("spend").rows.map((row: unknown) => parseSpend(row, site))).toMatchObject([{ channel: "Paid search", campaign: "spring-launch", amount: 250 }]);
    expect(body("erase")).toEqual({ accountId: "org_1" });
  });

  it("lists every report, and no other", () => {
    const rows = read("docs/claude.md").split("\n").filter(line => /^\| `/.test(line)).map(line => line.split(" | ")[0]).join();
    expect([...rows.matchAll(/`([a-z_]+)`/g)].map(match => match[1]).sort()).toEqual([...reports, ...placeReports].filter(report => !report.programs).map(report => report.name).sort());
    for (const { name } of [...reports, ...placeReports].filter(report => report.programs)) expect(read("docs/claude.md"), name).toContain(`[\`${name}\`]`);
  });
});
