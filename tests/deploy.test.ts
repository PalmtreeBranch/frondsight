import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHORES } from "../lib/chores/list.ts";
import { hostedProblems } from "../lib/operator.ts";
import { config } from "../proxy.ts";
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

  it("knows all small work in the background, and none that is gone", () => {
    expect(all(guide.split("\n### Small work in the background\n")[1].split("\n### ")[0], /^\| `([a-z-]+)` \|/gm)).toEqual(CHORES.map(({ id }) => id).sort());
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

it("asks about the names of customers where the app answers, and lets nobody else ask", () => {
  const caddy = read("deploy/hosted/caddy/Caddyfile"), path = /^\s*ask http:\/\/\{\$APP:web:3000\}(\/\S+)$/m.exec(caddy)![1];
  expect(existsSync(join(root, "app", path, "route.ts"))).toBe(true);
  // A `respond` outside of a `handle` comes too late, and then the whole internet can ask.
  expect(caddy.slice(caddy.indexOf("{$DOMAIN} {"))).toMatch(/^\{\$DOMAIN\} \{\n(?:\s*#.*\n)*\s*handle \/internal\/\* \{\n\s*respond 404\n\s*\}/);
  // Without it, Caddy would get a certificate for every name that somebody points at this server.
  expect(caddy.match(/on_demand\b/g)?.length).toBe(1); expect(caddy.match(/^\s*on_demand_tls \{$/gm)?.length).toBe(1);
  // A browser that has the script already asks whether it has changed. "No" is 304, and whoever turns that into 404 loses every visitor who comes back.
  expect(/@nothing \{\n\s*status ([\dx ]+)\n\s*header !X-Frondsight\n/.exec(caddy)?.[1]).toBe("301 302 303 307 308 404");
});

it("keeps the addresses of visitors out of the log of Caddy, also of the one who makes it renew a certificate", () => {
  const caddy = read("deploy/hosted/caddy/Caddyfile"), taken = caddy.split("\n(nobody) {\n")[1].split("\n}\n")[0].split("\n").map(line => line.trim());
  // With a request the address stands inside of it, and with a certificate beside the name.
  expect(taken).toEqual(expect.arrayContaining(["request>remote_ip", "request>remote_port", "request>client_ip", "request>headers", "remote_ip", "remote_port"].map(field => `${field} delete`)));
  expect(caddy.match(/^\s*import nobody$/gm)).toHaveLength(caddy.match(/^\s*log\b.*\{$/gm)!.length);
});

it("answers at the name of a customer for the script and the way in for visits, and for nothing else", () => {
  const names = read("deploy/hosted/caddy/Caddyfile").split("\n(names) {\n")[1].split("\n}\n")[0], ours = new RegExp(/@ours path_regexp file (\S+)\n/.exec(names)![1]);
  const paths = ["/f.js", "/f-more.js", "/api/e", "/", "/login", "/shop", "/shop/settings", "/api/app/shop/status", "/api/mcp", "/internal/ask", "/p/shop.key/e", "/share/x", "/widget/x", "/sdk/frondsight.mjs", "/sw.js", "/api/e/x", "/x/f.js", "/f.js/x"]; expect(paths.filter(path => ours.test(path))).toEqual(["/f.js", "/f-more.js", "/api/e"]);
  // Whatever is outside of the one `handle` for them is a plain 404.
  expect(names.match(/^\t\S.*/gm)).toEqual([expect.stringMatching(/^\t@ours /), "\thandle @ours {", "\t}", "\trespond 404"]);
  // The cookies of a customer's website stay out. And "only with https", which browsers remember, stays in: what runs through proxy.ts says it for our own pages.
  for (const line of ["request_header -Cookie", "request_header -Authorization", "header_down -Strict-Transport-Security"]) expect(names.split("\n").map(one => one.trim())).toContain(line);
  const pages = new RegExp(`^${config.matcher[0]}$`), passes = ["/f.js", "/api/e", "/p/shop.key/f.js", "/internal/ask"]; expect(passes.filter(path => pages.test(path))).toEqual([]); expect(pages.test("/login")).toBe(true);
});
