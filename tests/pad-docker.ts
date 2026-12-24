import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What the made-up Docker knows, and what else a test can say about its server. */
export interface Rig {
  images: Record<string, string>; /** What stood behind each "build". */ built: string[]; containers: { id: string; part: string; hash: string; image: string; env: Record<string, string> }[]; count: number;
  /** Whether there is a database on its disk. */ database: boolean; /** The seconds at which each backup was done. */ backups: number[]; /** Rows of customers at Stripe. */ billing: number;
  /** Whether the address answers with a certificate. */ front: boolean; /** What others say the address of this server is. */ ip?: string; /** Whether every check of an answer finds it right at once, for a test about something else. */ fine?: boolean; /** What else stands in the environment of whoever types. */ shell?: Record<string, string>; /** What it cannot do. */ broken?: "build" | "up"; /** What "docker ps" says is open. */ published: string;
  /** What happens while "views" sends page views. */ meanwhile?: () => void;
  /** Whether a copy from "rehearse" is there. */ copied?: boolean; /** What came along of daily_salts, which is in no backup. */ salts?: number;
  /** The life of the database that each backup was made in, when it is not the first one. */ made?: number[];
  /** The lives after the first one. A restore begins one: the second at which that was, and the life and the second to which it went back. */ lives?: Record<number, { began: number; from: number; until: number; /** Its file is not in this storage. */ lost?: boolean }>;
  /** The words of every restore that the tool for the backups has taken. */ restored?: string[][];
  /** Whether the tool for the backups cannot reach the storage. */
  deaf?: boolean;
  /** Whether the folder in the storage belongs to a database that was never backed up. */ taken?: boolean;
  /** Settings that every program of the app gets besides, such as where the made-up Stripe is. */ app: Record<string, string>;
}
/** What was typed behind "docker", and where. Of the environment it gets what compose.yml asks for. */
export interface Call { words: string[]; folder: string; env: Record<string, string> }
/** What it says, or the program that has to run in its place, with all of its environment. */
export type Answer = { code: number; text?: string; error?: string } | { program: string[]; env: Record<string, string> };

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function settings(folder: string): Record<string, string> {
  if (!existsSync(join(folder, ".env"))) return {};
  return Object.fromEntries(readFileSync(join(folder, ".env"), "utf8").split("\n").flatMap(line => {
    const [, name, text] = /^\s*([A-Z_0-9]+)=(.*)$/.exec(line) ?? [];
    return name ? [[name, text.startsWith('"') ? text.slice(1, -1).replace(/\\([\\"$])/g, "$1") : text.replace(/\s#.*$/, "").trim()]] : [];
  }));
}

const hex = (life: number) => life.toString(16).toUpperCase().padStart(8, "0");
/** What the tool for the backups says, as far as service.sh asks it. */
function keeps(rig: Rig, [what, ...words]: string[]): Answer {
  const lives = rig.lives ?? {}, of = (at: number) => rig.made?.[at] ?? 1, newest = Math.max(1, ...Object.keys(lives).map(Number)), now = Math.floor(Date.now() / 1000);
  if (what === "repo-ls") return { code: 0, text: JSON.stringify({ ".": { type: "path" }, ...Object.fromEntries(Object.entries(lives).filter(([, { lost }]) => !lost).map(([life, { began }]) => [`${hex(Number(life))}.history`, { type: "file", size: 64, time: began }])) }) };
  if (what !== "restore" && rig.deaf) return { code: 0, text: JSON.stringify([{ archive: [], backup: [], name: "main", repo: [{ key: 1, status: { code: 99, message: "[HostConnectError] unable to get address for 's3.eu-1.example.com': [-2] Name or service not known" } }], status: { code: 99, message: "other" } }]) };
  if (what !== "restore") return { code: 0, text: JSON.stringify([{ archive: [{ database: { id: 1 }, id: "17-1" }], backup: rig.backups.map((stop, i) => ({ archive: { start: `${hex(of(i))}0000000000000001`, stop: `${hex(of(i))}0000000000000002` }, info: { size: 1_000 }, label: `backup-${i}`, lsn: { start: "0/1", stop: "0/2" }, timestamp: { start: stop - 5, stop } })), status: { code: rig.backups.length ? 0 : rig.taken ? 2 : 1 } }]) };
  const word = (name: string) => words.find(one => one.startsWith(`--${name}=`))?.slice(name.length + 3), at = word("target") ? Date.parse(word("target")!) / 1000 : now, set = word("set") ? Number(word("set")!.slice(7)) : rig.backups.findLastIndex(stop => stop < at), wish = word("target-timeline"), life = wish === "current" ? of(set) : Number(wish ?? newest);
  (rig.restored ??= []).push(words);
  // Only what was not taken back by a later life leads there.
  let one = life, until = Infinity; while (one !== of(set) && lives[one]) { until = Math.min(until, lives[one].until); one = lives[one].from; }
  if (one !== of(set) || rig.backups[set] > until) return { code: 58, text: `ERROR: [058]: backup timeline ${of(set)}, lsn 0/1 is not in the history of target timeline ${life}\nHINT: was the target timeline created by promoting from a timeline < latest?` };
  rig.lives = { ...lives, [newest + 1]: { began: now, from: life, until: at } };
  return { code: 0 };
}

/**
 * A Docker that only remembers what it was told, for tests of deploy/hosted/service.sh. What it would run in a container of the app
 * runs here, with the settings that the container would get. How the real one reads .env is tested in launch-env.test.ts.
 */
export function docker(rig: Rig, { words: args, folder, env }: Call): Answer {
  const end = (code = 0, text = "", error = ""): Answer => ({ code, text, error });
  /** What stands in the environment counts more than .env for what compose.yml names, and only .env goes to the app as a whole. */
  const file = settings(folder), named: Record<string, string> = { ...file, ...env }, compose = readFileSync(join(folder, "compose.yml"), "utf8");
  const backups = () => ({ PGBACKREST_REPO1_PATH: `/${named.BACKUP_S3_FOLDER || "frondsight"}`, PGBACKREST_REPO1_S3_ENDPOINT: named.BACKUP_S3_ENDPOINT, PGBACKREST_REPO1_S3_REGION: named.BACKUP_S3_REGION, PGBACKREST_REPO1_S3_BUCKET: named.BACKUP_S3_BUCKET, PGBACKREST_REPO1_S3_KEY: named.BACKUP_S3_KEY, PGBACKREST_REPO1_S3_KEY_SECRET: named.BACKUP_S3_SECRET, PGBACKREST_REPO1_S3_URI_STYLE: named.BACKUP_S3_STYLE || "path" });
  const app = () => ({ ...file, HOSTED: "on", PUBLIC_URL: `https://${named.DOMAIN}`, BACKUP_DAYS: named.BACKUP_DAYS || "35", BACKUP_KEY: "", BACKUP_S3_KEY: "", BACKUP_S3_SECRET: "" });
  const PARTS: Record<string, () => Record<string, string>> = { web: app, worker: app, db: backups, backup: backups, caddy: () => ({ DOMAIN: named.DOMAIN }) }, hash = (part: string) => sha(JSON.stringify(PARTS[part]())), image = (part: string) => rig.images[`frondsight-service-${part === "db" || part === "backup" ? "db" : "app"}`];
  const start = (part: string) => { rig.containers.push({ id: `${part}${++rig.count}`, part, hash: hash(part), image: image(part), env: part === "web" ? app() : {} }); };

  /** What a container of the app does. */
  const works = ([program, ...rest]: string[]): Answer => {
    if (program === "printenv") { const web = rig.containers.find(one => one.part === "web"); return end(web?.env[rest[0]] ? 0 : 1, web?.env[rest[0]]); }
    if (program !== "node") return end();
    // Nobody can be reached here at an address that looks like one. How that is found out is tested in launch-front.test.ts.
    if (rest[0] === "scripts/setup.ts" && rest[1] === "front") return rig.front ? end(0, `https://${named.DOMAIN} answers.`) : end(1, `There is no certificate for ${named.DOMAIN} yet.`);
    if (rest[0] === "scripts/setup.ts" && rest[1] === "ip") return rig.ip ? end(0, `offer ip ${rig.ip}`) : end(1, "checkip.amazonaws.com did not say it.");
    // Whoever hands something in waits until it is read.
    if (rest[0] === "scripts/setup.ts" && rig.fine) return rest[1] === "storage" ? { program: ["sh", "-c", "cat > /dev/null"], env: { PATH: process.env.PATH! } } : end();
    // Whether each page view arrives can only be seen with a service that answers.
    if (rest[0] === "--input-type=module") { rig.meanwhile?.(); return end(0, "Sent 1 page view, and every one is stored."); }
    if (rest[1]?.startsWith("fetch(")) return end(rig.front ? 0 : 1);
    // What brings the tables up to date would begin another life of the database that the tests share.
    if (rest.join(" ") === "scripts/frondsight.ts migrate") return end();
    return { program: ["node", ...rest], env: { PATH: process.env.PATH!, ...app(), ...rig.app } };
  };

  if (args[0] === "version") return end(0, "29.0.0");
  if (args[0] === "tag") { rig.images[args[2]] = rig.images[args[1]]; return end(); }
  if (args[0] === "image") { if (args[1] !== "inspect") return end(); const id = rig.images[args.at(-1)!]; return end(id ? 0 : 1, id); }
  if (args[0] === "inspect") {
    const found = rig.containers.find(({ id }) => id === args.at(-1)); if (!found) return end(1, "", "No such object");
    return end(0, args[args.indexOf("-f") + 1].replace('{{index .Config.Labels "com.docker.compose.config-hash"}}', found.hash).replace("{{.Image}}", found.image).replace("{{.State.Health.Status}}", "healthy").replace("{{.State.Running}}", "true").replace("{{.RestartCount}}", "0"));
  }
  if (args[0] === "rm") { rig.containers = rig.containers.filter(({ id }) => !args.includes(id)); return end(); }
  if (args[0] === "ps") return end(0, rig.published);
  if (args[0] === "info") return end(0, "/");
  if (args[0] === "volume") return end(0, rig.copied && args.includes("label=com.docker.compose.project=frondsight-service-rehearsal") ? "frondsight-service-rehearsal_db" : "");
  if (args[0] !== "compose") return end();

  const [what, ...rest] = args.slice(args[1] === "--progress" ? 3 : 1);
  if (what === "version") return end(0, "2.40.0");
  if (named.COMPOSE_PROJECT_NAME === "frondsight-service-rehearsal") { if (what === "down") { rig.copied = false; return end(); } if (what === "run" || what === "up") rig.copied = true; }
  for (const [, name, says] of compose.matchAll(/\$\{([A-Z0-9_]+):\?([^}]*)\}/g)) if (!named[name]) return end(1, "", `error while interpolating: required variable ${name} is missing a value: ${says}`);
  if (what === "config") {
    if (rest[0] === "--hash") return end(0, (rest[1] === "*" ? Object.keys(PARTS) : [rest[1]]).map(part => `${part} ${hash(part)}`).join("\n"));
    if (rest[0] === "--format") return end(0, JSON.stringify({ name: "frondsight-service", services: { backup: { environment: Object.fromEntries(Object.entries(backups()).map(([name, value]) => [name, value.replaceAll("$", "$$$$")])) } } }));
    return end(0, "name: frondsight-service");
  }
  if (what === "build") { rig.built.push(rest.join(" ")); if (rig.broken === "build") return end(17, "", "failed to solve: no such file"); for (const part of rest.filter(word => PARTS[word])) rig.images[`frondsight-service-${part === "db" ? "db" : "app"}`] ??= `sha256:${part}`; return end(); }
  if (what === "ps") return end(0, rig.containers.filter(({ part }) => rest.includes(part) || !rest.some(word => PARTS[word])).map(({ id }) => id).join("\n"));
  // It takes away only those that have ended, and here they are gone at once.
  if (what === "rm") return end();
  if (what === "stop") { rig.containers = rig.containers.filter(({ part }) => !rest.includes(part)); return end(); }
  if (what === "up") {
    if (rig.broken === "up") return end(1, "", "dependency failed to start");
    const many = Number(/web=(\d+)/.exec(rest.join(" "))?.[1] ?? 0), parts = rest.filter(word => PARTS[word]);
    for (const part of parts.length ? parts : Object.keys(PARTS)) {
      if (many && part === "web") { while (rig.containers.filter(one => one.part === "web").length < many) start("web"); continue; }
      const there = rig.containers.find(one => one.part === part); if (there?.hash === hash(part) && there.image === image(part)) continue;
      rig.containers = rig.containers.filter(one => one.part !== part); start(part);
    }
    if (rest.includes("db") || !parts.length) rig.database = true;
    return end();
  }
  if (what === "exec") {
    const part = rest.find(word => PARTS[word])!, inside = rest.slice(rest.indexOf(part) + 1), text = inside.at(-1)!;
    if (!rig.containers.some(one => one.part === part)) return end(1, "", `service "${part}" is not running`);
    if (part !== "db") return works(inside);
    if (/count\(\*\) from frondsight\.billing/.test(text)) return end(0, String(rig.billing));
    if (/^delete from frondsight\.billing/.test(text)) { rig.billing = 0; return end(); }
    if (/pg_walfile_name/.test(text)) return end(0, hex(Math.max(1, ...Object.keys(rig.lives ?? {}).map(Number))));
    return end(0, /pg_is_in_recovery/.test(text) ? "f" : /count\(\*\) from frondsight\.daily_salts/.test(text) ? String(rig.salts ?? 0) : "");
  }
  if (what === "run") {
    const part = rest.find((word, i) => PARTS[word] && rest[i - 1] !== "--name")!, inside = rest.slice(rest.indexOf(part) + 1), entry = rest[rest.indexOf("--entrypoint") + 1];
    if (rest.includes("-d")) { rig.containers.push({ id: rest[rest.indexOf("--name") + 1], part: "trial", hash: "", image: image("web"), env: {} }); return end(); }
    if (part === "web") return works(inside);
    if (part === "db" && entry === "test") return end(rig.database ? 0 : 1);
    if (part === "db" && entry === "sh" && /PG_VERSION/.test(inside.at(-1)!)) return end(0, rig.database ? "" : "none");
    if (part === "backup" && entry === "pgbackrest") return keeps(rig, inside);
    if (part === "backup" && inside[0] === "check" && rig.deaf) return end(82, "", "ERROR: [082]: WAL segment 000000010000000000000001 was not archived before the 60000ms timeout");
  }
  return end();
}
