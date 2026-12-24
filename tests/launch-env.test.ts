import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe as suite, expect, it } from "vitest";

/** The scripts are for a server with Linux, and use what is there. */
const describe = suite.skipIf(process.platform !== "linux");
/** The way of a value from somebody's keyboard through .env to what Docker gives to the parts. */
const hosted = join(import.meta.dirname, "../deploy/hosted");
/** What people have as passwords and keys, and what could go wrong with it. */
const VALUES = ["plain", "", "a$b", "$HOME", "${HOME}", "$$", "a$", "a#b", "a #b", "#a", "it's", 'say "a"', "'quoted'", '"quoted"', "a\\b", "a\\", "a\\\\", "a\\'b", 'a\\"b', "a\\$b", "a\\nb", "a b", " a", "a ", "a=b", "=", "a&b", "&", "\\&", "a`b`", "!!", "*", "~", "a;b|c>d", "{a,b}", "%41%", "Örnsköld ÅÄÖ", "日本語", "…", "aÅ$ö#\"'\\ x=", "none"];
let folder = "";
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "frondsight-env-")); for (const name of ["compose.yml", ".env.example", "setup.sh"]) copyFileSync(join(hosted, name), join(folder, name)); copyFileSync(join(hosted, ".env.example"), join(folder, ".env")); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const env = () => readFileSync(join(folder, ".env"), "utf8");
/** Words of the script itself. What a test gives them comes over the environment, so this file quotes nothing for bash. */
const bash = (words: string, given: Record<string, string> = {}) => execFileSync("bash", ["-c", `set -euo pipefail; umask 077; fail() { printf '%s\\n' "$@" >&2; exit 1; }; cd "$FOLDER"; . ./setup.sh; ${words}`], { env: { PATH: process.env.PATH, LC_ALL: "C.UTF-8", ...given, FOLDER: folder } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
const compose = spawnSync("docker", ["compose", "version"]).status === 0;

describe("a value in .env", () => {
  it("is read again as it was written", () => {
    const names = VALUES.map((_, at) => `V${at}`), given = Object.fromEntries(VALUES.map((value, at) => [names[at], value]));
    const read = bash(`for name in ${names.join(" ")}; do keep "$name" "\${!name}"; done; for name in ${names.join(" ")}; do value "$name"; done`, given);
    expect(read.split("\n").slice(0, -1)).toEqual(VALUES);
  });

  it.skipIf(!compose)("comes out of Docker as it was typed, for the app and for the backups", () => {
    const needs = ["DOMAIN", "APP_SECRET", "POSTGRES_PASSWORD", "BACKUP_KEY", "BACKUP_S3_ENDPOINT", "BACKUP_S3_REGION", "BACKUP_S3_BUCKET", "BACKUP_S3_KEY"], docker = { PATH: process.env.PATH, HOME: process.env.HOME } as unknown as NodeJS.ProcessEnv;
    const values = VALUES.filter(Boolean), names = values.map((_, at) => `V${at}`), hard = "aÅ$ö#\"'\\ x=";
    bash(`for name in ${needs.join(" ")}; do keep $name there; done; for name in ${names.join(" ")} BACKUP_S3_SECRET; do keep "$name" "\${!name}"; done`, { ...Object.fromEntries(values.map((value, at) => [names[at], value])), BACKUP_S3_SECRET: hard });
    // The app gets the whole file, and the backups what is named for them. Each value shows whether the quotes of the one above it ended where they should.
    writeFileSync(join(folder, "compose.override.yml"), JSON.stringify({ services: { backup: { environment: Object.fromEntries(names.map(name => [name, `\${${name}}`])) } } }));
    const { services } = JSON.parse(execFileSync("docker", ["compose", "config", "--format", "json"], { cwd: folder, env: docker, encoding: "utf8" })), of = (part: string, name: string): string => services[part].environment[name].replaceAll("$$", "$");
    for (const part of ["web", "backup"]) expect(names.map(name => of(part, name)), part).toEqual(values);
    expect(of("backup", "PGBACKREST_REPO1_S3_KEY_SECRET")).toBe(hard);
  });

  it("is read as others write it", () => {
    writeFileSync(join(folder, ".env"), ["A=one", "A=two", "  B = three # a comment", "export C='it is $5'", 'D="a \\"b\\" \\$c \\\\"  # more', "E= # nothing", "#F=off", "G='a#b' # c", "H=a#b", "I=last\r"].join("\n"));
    expect(bash("for name in A B C D E F G H I NONE; do value $name; done").split("\n")).toEqual(["two", "three", "it is $5", 'a "b" $c \\', "", "", "a#b", "a#b", "last", "", ""]);
  });
});

describe("the file .env", () => {
  it("keeps its comments and its order", () => {
    const before = env().split("\n"); bash("keep DOMAIN stats.example.com; keep BACKUP_S3_STYLE host; keep NEW 1; keep DOMAIN stats.example.org");
    const after = env().split("\n"), changed = after.flatMap((line, at) => (line === before[at] ? [] : [line]));
    expect(changed).toEqual(["DOMAIN=stats.example.org", "BACKUP_S3_STYLE=host", "NEW=1", ""]); expect(after.length).toBe(before.length + 1);
  });
  it("can be read by its owner only, also when it is a link to another place", () => {
    chmodSync(join(folder, ".env"), 0o644); bash("keep DOMAIN a.example.com"); expect(statSync(join(folder, ".env")).mode & 0o777).toBe(0o600);
    const other = mkdtempSync(join(tmpdir(), "frondsight-env-"));
    try {
      copyFileSync(join(folder, ".env"), join(other, "settings")); rmSync(join(folder, ".env")); symlinkSync(join(other, "settings"), join(folder, ".env"));
      bash("keep DOMAIN b.example.com"); expect(readFileSync(join(other, "settings"), "utf8")).toContain("DOMAIN=b.example.com\n"); expect(readdirSync(other)).toEqual(["settings"]); expect(readdirSync(folder).sort()).toEqual([".env", ".env.example", "compose.yml", "setup.sh"]);
    } finally { rmSync(other, { recursive: true, force: true }); }
  });
  it("stays as it was when the new one cannot be written", () => {
    const before = env();
    expect(() => bash('sync() { return 1; }; keep DOMAIN "$VALUE"', { VALUE: "stats.example.com" })).toThrow(/could not be written, and is as it was/);
    expect(env()).toBe(before); expect(readdirSync(folder).sort()).toEqual([".env", ".env.example", "compose.yml", "setup.sh"]);
  });
});

describe("an answer", () => {
  /** What each check makes of what was typed. Undefined where it asks again. */
  const takes = (check: string, ...typed: string[]) => { const said = bash(`for name in ${typed.map((_, at) => `T${at}`).join(" ")}; do ANSWER=\${!name}; if ${check} > /dev/null; then printf '%s\\n' "=$ANSWER"; else echo -; fi; done`, Object.fromEntries(typed.map((text, at) => [`T${at}`, text]))); return said.split("\n").slice(0, -1).map(line => (line === "-" ? undefined : line.slice(1))); };
  it("is an address on the internet only when others can reach it there", () => {
    expect(takes("is_ip", "203.0.113.7", "8.8.8.8", "255.1.0.99")).toEqual(["203.0.113.7", "8.8.8.8", "255.1.0.99"]);
    expect(takes("is_ip", "203.0.113.700", "999.1.1.1", "203.0.113", "203.0.113.7.1", "10.0.0.5", "192.168.1.2", "100.64.0.1", "2001:db8::7", "a.b.c.d", "203.0.113.7;id")).toEqual(Array(10).fill(undefined));
  });
});
