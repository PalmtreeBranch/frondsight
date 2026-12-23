import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Rig } from "./pad.ts";

/**
 * A Docker that only remembers what it was told, for tests of deploy/hosted/service.sh. What it would run in a container of the app
 * runs here, with the settings that the container would get. How the real one reads .env is tested in launch-env.test.ts.
 */
const root = process.env.PAD_ROOT!, at = process.env.PAD!, rig: Rig = JSON.parse(readFileSync(at, "utf8")), args = process.argv.slice(2), save = () => { writeFileSync(`${at}.${process.pid}`, JSON.stringify(rig)); renameSync(`${at}.${process.pid}`, at); };
const end = (code = 0, text = "", error = "") => { save(); if (text) console.log(text); if (error) console.error(error); process.exit(code); }, sha = (text: string) => createHash("sha256").update(text).digest("hex");

function settings(): Record<string, string> {
  if (!existsSync(".env")) return {};
  return Object.fromEntries(readFileSync(".env", "utf8").split("\n").flatMap(line => {
    const [, name, text] = /^\s*([A-Z_0-9]+)=(.*)$/.exec(line) ?? [];
    return name ? [[name, text.startsWith('"') ? text.slice(1, -1).replace(/\\([\\"$])/g, "$1") : text.replace(/\s#.*$/, "").trim()]] : [];
  }));
}
/** What stands in the environment counts more than .env for what compose.yml names, and only .env goes to the app as a whole. */
const file = settings(), named = { ...file, ...Object.fromEntries(Object.entries(process.env).filter(([, value]) => value)) } as Record<string, string>, compose = readFileSync("compose.yml", "utf8");
function complete() { for (const [, name, says] of compose.matchAll(/\$\{([A-Z0-9_]+):\?([^}]*)\}/g)) if (!named[name]) end(1, "", `error while interpolating: required variable ${name} is missing a value: ${says}`); }
const backups = () => ({ PGBACKREST_REPO1_PATH: `/${named.BACKUP_S3_FOLDER || "frondsight"}`, PGBACKREST_REPO1_S3_ENDPOINT: named.BACKUP_S3_ENDPOINT, PGBACKREST_REPO1_S3_REGION: named.BACKUP_S3_REGION, PGBACKREST_REPO1_S3_BUCKET: named.BACKUP_S3_BUCKET, PGBACKREST_REPO1_S3_KEY: named.BACKUP_S3_KEY, PGBACKREST_REPO1_S3_KEY_SECRET: named.BACKUP_S3_SECRET, PGBACKREST_REPO1_S3_URI_STYLE: named.BACKUP_S3_STYLE || "path" });
const app = () => ({ ...file, HOSTED: "on", PUBLIC_URL: `https://${named.DOMAIN}`, BACKUP_DAYS: named.BACKUP_DAYS || "35", BACKUP_KEY: "", BACKUP_S3_KEY: "", BACKUP_S3_SECRET: "" });
const PARTS: Record<string, () => Record<string, string>> = { web: app, worker: app, db: backups, backup: backups, caddy: () => ({ DOMAIN: named.DOMAIN }) }, hash = (part: string) => sha(JSON.stringify(PARTS[part]())), image = (part: string) => rig.images[`frondsight-service-${part === "db" || part === "backup" ? "db" : "app"}`];
const start = (part: string) => { const id = `${part}${++rig.count}`; rig.containers.push({ id, part, hash: hash(part), image: image(part), env: part === "web" ? app() : {} }); return id; };

/** What a container of the app does. */
function works(words: string[]): never {
  const [program, ...rest] = words;
  if (program === "printenv") { const web = rig.containers.find(one => one.part === "web"); return end(web?.env[rest[0]] ? 0 : 1, web?.env[rest[0]]); }
  if (program !== "node") return end();
  // Nobody can be reached here at an address that looks like one. How that is found out is tested in launch-front.test.ts.
  if (rest[0] === "scripts/setup.ts" && rest[1] === "front") return rig.front ? end(0, `https://${named.DOMAIN} answers.`) : end(1, `There is no certificate for ${named.DOMAIN} yet.`);
  if (rest[0] === "scripts/setup.ts" && rest[1] === "ip") return rig.ip ? end(0, `offer ip ${rig.ip}`) : end(1, "checkip.amazonaws.com did not say it.");
  if (rest[1]?.startsWith("fetch(")) return end(rig.front ? 0 : 1);
  // What brings the tables up to date would begin another life of the database that the tests share.
  if (rest.join(" ") === "scripts/frondsight.ts migrate") return end();
  save();
  const { status } = spawnSync("node", rest, { cwd: root, stdio: "inherit", env: { PATH: process.env.PATH, ...app(), ...rig.app } as unknown as NodeJS.ProcessEnv });
  process.exit(status ?? 1);
}

const inspect = () => {
  const found = rig.containers.find(({ id }) => id === args.at(-1)); if (!found) return end(1, "", "No such object");
  const what = args[args.indexOf("-f") + 1];
  return end(0, what.replace('{{index .Config.Labels "com.docker.compose.config-hash"}}', found.hash).replace("{{.Image}}", found.image).replace("{{.State.Health.Status}}", "healthy").replace("{{.State.Running}}", "true").replace("{{.RestartCount}}", "0"));
};
if (args[0] === "version") end(0, "29.0.0");
if (args[0] === "tag") { rig.images[args[2]] = rig.images[args[1]]; end(); }
if (args[0] === "image") { if (args[1] !== "inspect") end(); const id = rig.images[args.at(-1)!]; end(id ? 0 : 1, id); }
if (args[0] === "inspect") inspect();
if (args[0] === "rm") { rig.containers = rig.containers.filter(({ id }) => !args.includes(id)); end(); }
if (args[0] === "ps") end(0, rig.published);
if (args[0] === "info") end(0, "/");
if (args[0] !== "compose") end();

const words = args.slice(1); if (words[0] === "--progress") words.splice(0, 2);
const [what, ...rest] = words;
if (what === "version") end(0, "2.40.0");
complete();
if (what === "config") {
  if (rest[0] === "--hash") end(0, (rest[1] === "*" ? Object.keys(PARTS) : [rest[1]]).map(part => `${part} ${hash(part)}`).join("\n"));
  if (rest[0] === "--format") end(0, JSON.stringify({ name: "frondsight-service", services: { backup: { environment: Object.fromEntries(Object.entries(backups()).map(([name, value]) => [name, value.replaceAll("$", "$$$$")])) } } }));
  end(0, "name: frondsight-service");
}
if (what === "build") { if (rig.broken === "build") end(17, "", "failed to solve: no such file"); for (const part of rest.filter(word => PARTS[word])) rig.images[`frondsight-service-${part === "db" ? "db" : "app"}`] ??= `sha256:${part}`; end(); }
if (what === "ps") end(0, rig.containers.filter(({ part }) => rest.includes(part) || !rest.some(word => PARTS[word])).map(({ id }) => id).join("\n"));
// It takes away only those that have ended, and here they are gone at once.
if (what === "rm") end();
if (what === "stop") { rig.containers = rig.containers.filter(({ part }) => !rest.includes(part)); end(); }
if (what === "up") {
  if (rig.broken === "up") end(1, "", "dependency failed to start");
  const many = Number(/web=(\d+)/.exec(rest.join(" "))?.[1] ?? 0), parts = rest.filter(word => PARTS[word]);
  for (const part of parts.length ? parts : Object.keys(PARTS)) {
    if (many && part === "web") { while (rig.containers.filter(one => one.part === "web").length < many) start("web"); continue; }
    const there = rig.containers.find(one => one.part === part); if (there?.hash === hash(part) && there.image === image(part)) continue;
    rig.containers = rig.containers.filter(one => one.part !== part); start(part);
  }
  if (rest.includes("db") || !parts.length) rig.database = true;
  end();
}
if (what === "exec") {
  const part = rest.find(word => PARTS[word])!, inside = rest.slice(rest.indexOf(part) + 1), text = inside.at(-1)!;
  if (!rig.containers.some(one => one.part === part)) end(1, "", `service "${part}" is not running`);
  if (part !== "db") works(inside);
  if (/count\(\*\) from frondsight\.billing/.test(text)) end(0, String(rig.billing));
  if (/^delete from frondsight\.billing/.test(text)) { rig.billing = 0; end(); }
  end(0, /pg_is_in_recovery/.test(text) ? "f" : /count\(\*\) from frondsight\.daily_salts/.test(text) ? "0" : "");
}
if (what === "run") {
  const part = rest.find((word, i) => PARTS[word] && rest[i - 1] !== "--name")!, inside = rest.slice(rest.indexOf(part) + 1), entry = rest[rest.indexOf("--entrypoint") + 1];
  if (rest.includes("-d")) { const id = rest[rest.indexOf("--name") + 1]; rig.containers.push({ id, part: "trial", hash: "", image: image("web"), env: {} }); end(); }
  if (part === "web") works(inside);
  if (part === "db" && entry === "test") end(rig.database ? 0 : 1);
  if (part === "backup" && entry === "pgbackrest") end(0, JSON.stringify([{ status: { code: rig.backups.length ? 0 : 1 }, backup: rig.backups.map(stop => ({ info: { size: 1_000 }, timestamp: { stop } })) }]));
  end();
}
end();
