import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { openNames, type Lines, type NameServer } from "./nameserver.ts";
import { docker, type Rig } from "./pad-docker.ts";

// The way through all of it is a thousand small programs. On a machine that is busy with other things that takes minutes.
vi.setConfig({ testTimeout: 900_000 });

/** A question as it is expected, and what is typed as the answer, or done to the program in place of one. `said` is all that was printed so far. */
export type Talk = (readonly [question: RegExp, answer: string | ((program: ChildProcess, said: string) => void)])[];
/** What ends everything on a terminal. */
export const CTRL_C = "\x03";
export interface Heard { code: number; /** All that was printed, errors too. */ said: string }
export interface Pad {
  /** Where service.sh lies. */ folder: string; rig: Rig; names: NameServer;
  /** What a setting is, as Docker would read it. */ value(name: string): string; /** The file itself. */ env: string;
  /** What a program of the server itself says, such as "free", or that it is not there. */ says(program: string, text: string | undefined): void;
  /** Every program that ran, with its words, as others on the server see it in the list of what runs. */ programs(): string[];
  /** Runs service.sh. It has to ask exactly these questions in this order. When the last one is answered, nobody is there any more. With `columns` all of it happens on a terminal of that width, and what the terminal is like afterwards stands at the end. */
  run(words: string[], talk?: Talk, columns?: number): Promise<Heard>;
  close(): Promise<void>;
}

const hosted = join(import.meta.dirname, "../deploy/hosted"), OUTSIDE = ["awk", "cat", "chown", "cut", "date", "df", "fold", "grep", "head", "id", "ln", "mv", "od", "paste", "readlink", "rm", "sed", "sha256sum", "sort", "stat", "stty", "tail", "tr", "wc", "xargs", "flock"];
/** A server as deploy/hosted/server.sh leaves it. */
const SERVER: Record<string, string> = { sshd: "port 22\npasswordauthentication no\nkbdinteractiveauthentication no", "apt-config": 'APT::Periodic::Unattended-Upgrade "1";', free: "Mem: 8000000000 1 1\nSwap: 4294967296 0 4294967296", ufw: "Status: active\nDefault: deny (incoming), allow (outgoing), deny (routed)", ss: "" };
/** The program "docker". It asks the test what to say, because a program of its own for each of the hundred questions would take most of the time. */
const DOCKER = `exec 7<>"/dev/tcp/127.0.0.1/$PAD_DOCKER"
{ printf '%s\\0' "$#" "$@" "$PWD"; for name in $PAD_NAMED; do [ -z "\${!name:-}" ] || printf '%s\\0' "$name=\${!name}"; done; printf '\\0'; } >&7
said=(); while IFS= read -r -d '' -u 7 word; do said+=("$word"); done; exec 7>&-
if [ "\${said[0]}" = run ]; then cd "$PAD_ROOT"; exec env -i "\${said[@]:1}"; fi
[ -z "\${said[1]}" ] || printf '%s\\n' "\${said[1]}"; [ -z "\${said[2]}" ] || printf '%s\\n' "\${said[2]}" >&2; exit "\${said[0]}"`;
/** A server on this computer with nothing on it but the real service.sh, and a Docker that only remembers what it was told. `own` is the address that it finds on itself. */
export async function openPad(lines: Lines = {}, own = "203.0.113.7"): Promise<Pad> {
  const base = mkdtempSync(join(tmpdir(), "frondsight-pad-")), folder = join(base, "frondsight/deploy/hosted"), bin = join(base, "bin"), log = join(base, "programs"), names = await openNames(lines);
  mkdirSync(bin);
  for (const name of ["service.sh", "setup.sh", "ready.sh", "compose.yml", ".env.example", "views.mjs", "postgres", "../../.dockerignore", "../../lib/legal/texts.ts"]) cpSync(join(hosted, name), join(folder, name), { recursive: true });
  const program = (name: string, text: string) => { writeFileSync(join(bin, name), `#!/bin/bash\n{ printf '%s ' ${name} "$@"; printf '\\n'; } >> "$PAD_PROGRAMS"\n${text}\n`); chmodSync(join(bin, name), 0o755); };
  for (const name of OUTSIDE) { const real = ["/usr/bin", "/bin", "/usr/sbin"].map(part => join(part, name)).find(existsSync); if (real) program(name, `exec ${real} "$@"`); }
  // To write a file down for good takes long on a busy disk.
  program("sync", ""); program("docker", DOCKER);
  program("ip", `case "$*" in *route*) echo "1.1.1.1 via 203.0.113.1 dev eth0 src ${own} uid 0" ;; *) echo "2: eth0    inet ${own}/32 brd ${own} scope global eth0" ;; esac`);
  mkdirSync(join(base, "server")); for (const [name, text] of Object.entries(SERVER)) { writeFileSync(join(base, "server", name), `${text}\n`); program(name, `exec cat "${join(base, "server", name)}"`); }
  writeFileSync(log, "");
  const rig: Rig = { images: {}, built: [], containers: [], count: 0, database: false, backups: [], billing: 0, front: false, published: "", app: {} }, settings = join(folder, ".env"), env = () => readFileSync(settings, "utf8");
  const engine = createServer(socket => {
    let heard = "";
    socket.setEncoding("utf8").on("error", () => {}).on("data", chunk => {
      heard += chunk; if (!heard.endsWith("\0\0")) return;
      const [count, ...parts] = heard.slice(0, -2).split("\0"), at = Number(count), given = parts.slice(at + 1).map(one => [one.slice(0, one.indexOf("=")), one.slice(one.indexOf("=") + 1)]);
      const answer = docker(rig, { words: parts.slice(0, at), folder: parts[at], env: Object.fromEntries(given) });
      socket.end(("program" in answer ? ["run", ...Object.entries(answer.env).map(([name, value]) => `${name}=${value}`), ...answer.program] : [String(answer.code), answer.text ?? "", answer.error ?? ""]).map(word => `${word}\0`).join(""));
    });
  });
  await new Promise<void>(done => engine.listen(0, "127.0.0.1", done));
  const named = ["COMPOSE_PROJECT_NAME", ...new Set([...readFileSync(join(folder, "compose.yml"), "utf8").matchAll(/\$\{([A-Z0-9_]+)/g)].map(match => match[1]))].join(" ");
  return {
    folder, names, rig,
    get env() { return env(); }, set env(text) { writeFileSync(settings, text, { mode: 0o600 }); },
    value(name) { const text = [...env().matchAll(new RegExp(`^${name}=(.*)$`, "gm"))].at(-1)?.[1] ?? ""; return text.startsWith('"') ? text.slice(1, -1).replace(/\\([\\"$])/g, "$1") : text; },
    says(name, text) { if (text === undefined) rmSync(join(base, "server", name)); else writeFileSync(join(base, "server", name), `${text}\n`); },
    programs: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    run: (words, talk = [], columns) => new Promise((done, failed) => {
      const env = { PATH: `${bin}:${process.env.PATH}`, HOME: base, SHELL: "/bin/bash", LC_ALL: "C.UTF-8", PAD_PROGRAMS: log, PAD_ROOT: join(import.meta.dirname, ".."), PAD_DOCKER: String((engine.address() as AddressInfo).port), PAD_NAMED: named, ...rig.shell } as unknown as NodeJS.ProcessEnv, at = join(folder, "service.sh");
      const child = columns ? spawn("script", ["-qfec", `trap : INT; stty cols ${columns}; bash '${at}' ${words.join(" ")}; echo "ended with $?"; stty -a`, "/dev/null"], { cwd: base, env }) : spawn("bash", [at, ...words], { cwd: base, env }), open = [...talk];
      let said = "", from = 0;
      const give = (why: string) => { child.kill("SIGKILL"); failed(new Error(`${why}\n${said}`)); }, late = setTimeout(give, 240_000, "It did not come to an end:");
      const heard = (chunk: string) => {
        said += chunk.replaceAll("\r", "");
        if (!/(> |Write yes to go on: )$/.test(said) || said.length === from) return;
        const asked = said.slice(from, -2).split("\n\n").at(-1)!.replace(/\n\(what you type is not shown\) $/, "").replaceAll("\n", columns ? "" : "\n").trim(), next = open.shift();
        from = said.length;
        if (!next) child.stdin!.end();
        else if (!next[0].test(asked)) give(`Expected a question like ${next[0]}, and this was asked:`);
        else if (typeof next[1] === "function") next[1](child, said);
        else child.stdin!.write(next[1] === CTRL_C ? CTRL_C : `${next[1]}\n`);
      };
      for (const stream of [child.stdout!, child.stderr!]) stream.setEncoding("utf8").on("data", heard); child.stdin!.on("error", () => {});
      child.on("close", code => { clearTimeout(late); if (open.length) failed(new Error(`Nobody asked ${open[0][0]}:\n${said}`)); else done({ code: code ?? -1, said }); });
    }),
    close: async () => { await names.close(); await new Promise(done => engine.close(done)); rmSync(base, { recursive: true, force: true }); },
  };
}
