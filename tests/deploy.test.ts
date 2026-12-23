import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostedProblems } from "../lib/operator.ts";
import { HELP } from "../scripts/operator.ts";

/** deploy/hosted and its runbook are read by somebody in a hurry, so they are held against each other and against the code. */
const root = join(import.meta.dirname, ".."), read = (path: string) => readFileSync(join(root, path), "utf8"), all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map(match => match[1]))].sort();
const compose = read("deploy/hosted/compose.yml"), script = read("deploy/hosted/service.sh"), example = read("deploy/hosted/.env.example"), guide = read("docs/service.md");
/** The names in the file, and those that stand there to be filled in. */
const listed = all(example, /^#?([A-Z_\d]+)=/gm), open = all(example, /^([A-Z_\d]+)=/gm);
afterEach(() => vi.unstubAllEnvs());

describe("the settings of deploy/hosted", () => {
  it("lists every setting that the parts are started with", () => {
    // The first is the project itself, the others belong to a rehearsal.
    const own = ["COMPOSE_PROJECT_NAME", "DB_ARCHIVE", "REHEARSAL_PORT"];
    expect(all(compose + read("deploy/hosted/rehearsal.yml"), /\$\{([A-Z_\d]+)/g).filter(name => !listed.includes(name) && !own.includes(name))).toEqual([]);
  });

  it("asks for every setting without which nobody can sign up", () => {
    for (const name of [...all(read(".env.example"), /^#?([A-Z_]+)=/gm), "BILLING_TAX"]) vi.stubEnv(name, "");
    vi.stubEnv("HOSTED", "on"); vi.stubEnv("BILLING_TAX", "wrong");
    // The compose file makes the address from DOMAIN.
    const asked = [...hostedProblems(), "BILLING_STRIPE_WEBHOOK_SECRET"].flatMap(problem => problem.match(/\b[A-Z]+_[A-Z_]+\b/g) ?? []).filter(name => name !== "PUBLIC_URL");
    expect(asked.length).toBeGreaterThan(12);
    expect(asked.filter(name => !open.includes(name))).toEqual([]);
  });

  it("lists nothing that nobody reads", () => {
    const app = all(read(".env.example"), /^#?([A-Z_]+)=/gm), parts = all(compose, /\$\{([A-Z_\d]+)/g);
    expect(listed.filter(name => !app.includes(name) && !parts.includes(name))).toEqual([]);
  });

  it("says before the first start what nothing can start without", () => {
    expect(all(script, /^ {2}"([A-Z_\d]+)\|/gm)).toEqual(all(compose, /\$\{([A-Z_\d]+):\?/g));
  });
});

describe("the runbook", () => {
  /** What service.sh does itself, and what it hands on to the app. */
  const own = all(script.match(/HELP='([\s\S]*?)'\n/)![1], /^ {2}([a-z-]+)/gm), app = all(HELP, /^ {2}([a-z-]+)/gm);

  it("names only commands that exist, and every one of them", () => {
    const named = all(guide, /\.\/service\.sh ([a-z-]+)/g);
    expect(named.filter(name => ![...own, ...app].includes(name))).toEqual([]);
    // In the table for letters from customers they stand without the script in front.
    const short = all(guide, /`([a-z-]+)(?: [^`]*)?`/g);
    expect([...own, ...app].filter(name => !named.includes(name) && !short.includes(name))).toEqual([]);
  });

  it("says how much memory each part gets, as it is set", () => {
    const rows = guide.split("\n").filter(line => /`[A-Z]+_MEMORY`|^\| \d+ GB \|/.test(line)).map(line => line.split("|").slice(2, -1).map(cell => cell.trim().replaceAll("`", "")));
    for (const [at, name] of rows[0].entries()) { expect(compose).toContain(`\${${name}:-${rows[1][at]}}`); expect(example).toContain(`#${name}=${rows[1][at]}\n`); }
  });
});

it("has scripts that can be read", () => {
  for (const name of ["service.sh", "setup.sh", "ready.sh", "server.sh", "postgres/init.sh", "postgres/backup.sh"]) execFileSync("bash", ["-n", join(root, "deploy/hosted", name)]);
  execFileSync(process.execPath, ["--check", join(root, "deploy/hosted/views.mjs")]);
});
// It reads "at= b=" as a slip, and here it is meant.
it.skipIf(spawnSync("shellcheck", ["--version"]).status !== 0)("has scripts in which shellcheck finds nothing to warn about", () => {
  const { stdout } = spawnSync("shellcheck", ["-x", "-a", "-S", "warning", "-e", "SC1007", "-f", "gcc", "service.sh", "server.sh", "postgres/init.sh", "postgres/backup.sh"], { cwd: join(root, "deploy/hosted"), encoding: "utf8" });
  expect(stdout).toBe("");
});
