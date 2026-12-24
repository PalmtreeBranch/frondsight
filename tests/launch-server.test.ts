import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** The file that is pasted when a server is made, and the script that it fetches and runs. What they do to a server was tried by hand, in containers that boot. */
const folder = join(import.meta.dirname, "../deploy/hosted"), read = (name: string) => readFileSync(join(folder, name), "utf8");
const cloud = read("cloud-init.yml"), server = read("server.sh"), compose = read("compose.yml"), guide = readFileSync(join(import.meta.dirname, "../docs/service.md"), "utf8");
/** The files that it writes, as they lie on the server. */
const files = [...cloud.matchAll(/ {2}- path: (\S+)\n {4}permissions: "(\d+)"\n {4}content: \|\n((?: {6}.*\n|\n)+)/g)].map(([, path, mode, text]) => ({ path, mode, text: text.replace(/^ {6}/gm, "") }));

describe("cloud-init.yml", () => {
  it("is read as what it is, and is short enough for every company", () => {
    expect(cloud.startsWith("#cloud-config\n")).toBe(true);
    expect(Buffer.byteLength(cloud)).toBeLessThan(16_384);
    expect(cloud).not.toContain("\t");
  });
  it("writes two scripts that can be read, and runs the first", () => {
    expect(files.map(file => [file.path, file.mode])).toEqual([["/usr/local/sbin/frondsight-server", "0755"], ["/etc/update-motd.d/99-frondsight", "0755"]]);
    for (const { text } of files) execFileSync(text.startsWith("#!/bin/bash\n") ? "bash" : "sh", ["-n"], { input: text });
    expect(cloud.match(/^runcmd:\n {2}- (\S+)\n$/m)?.[1]).toBe(files[0].path);
    expect(files[1].text).toContain(files[0].path.split("/").pop());
  });
  it("has no place for a secret, because every program on the server can read it", () => {
    const names = [...read(".env.example").matchAll(/^#?([A-Z_\d]+)=/gm)].map(match => match[1]);
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter(name => cloud.includes(name))).toEqual([]);
    expect(cloud).not.toMatch(/passwd|chpasswd|ssh_authorized_keys|token/i);
  });
  it("fetches FrondSight from where the runbook does, and to the same place", () => {
    const [, from, to] = files[0].text.match(/^from=(\S+) to=(\S+)$/m)!;
    expect(guide).toContain(`git clone ${from} ${to}\n`); expect(guide).toContain(`cd ${to}/deploy/hosted\n`);
    expect(files[0].text).toContain("$to/deploy/hosted/server.sh"); expect(statSync(join(folder, "server.sh")).mode & 0o111).toBe(0o111);
  });
  it("says at which hour the server may start again, which is not that of the backup", () => {
    const backup = Number(compose.match(/BACKUP_HOUR:-(\d+)/)![1]), after = Number(server.match(/BACKUP_HOUR|hour:-\d+} \+ (\d+)/g)!.at(-1)!.match(/\+ (\d+)/)![1]);
    expect(server).toContain(`\${hour:-${backup}}`);
    expect(cloud).toContain(`at ${String(backup + after).padStart(2, "0")}:30 UTC`);
  });
});

describe("the firewall", () => {
  it("lets in what the service publishes, and nothing else is published", () => {
    const published = [...compose.matchAll(/^ +ports: \[(.*)\]$/gm)].flatMap(match => match[1].split(", "));
    // Without a word behind it, Docker takes TCP.
    expect(published).toEqual(['"0.0.0.0:80:80"', '"0.0.0.0:443:443"']);
    expect(server).toMatch(/for port in \$\{ports:-22\} .* 80 443; do/);
    expect(cloud).toContain("ports 22, 80 and 443 over TCP");
    expect(read("caddy/Caddyfile")).toContain("protocols h1 h2\n");
  });
  it("is not needed for the copy of a rehearsal", () => { expect(read("rehearsal.yml")).toMatch(/ports: \["127\.0\.0\.1:/); });
});

it("asks for the same versions of Docker as the service", () => {
  const versions = (text: string) => [...text.matchAll(/newer ([\d.]+) /g)].map(match => match[1]);
  expect(versions(server)).toEqual(versions(read("service.sh")));
});

// It looks into the system, so what lies there is put into a folder.
describe.skipIf(process.platform !== "linux")("what a server says at sign-in", () => {
  let home = "", script = "";
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "frondsight-server-")); mkdirSync(join(home, "hosted")); script = join(home, "hosted/server.sh");
    const text = server.replace(/^STATE=.*$/m, `STATE=${home}/state LOCK=${home}/lock LOG=/var/log/of-a-try.log WELCOME=${home}/welcome`);
    expect(text).not.toContain("/var/lib/frondsight"); writeFileSync(script, text); chmodSync(script, 0o755);
  });
  afterAll(() => rmSync(home, { recursive: true }));
  const next = () => { const { status, stdout, stderr } = spawnSync(script, ["next"], { encoding: "utf8" }); expect([status, stderr]).toEqual([0, ""]); return stdout; };
  const state = (text: string) => writeFileSync(join(home, "state"), `${text}\n`), confirmed = (text: string) => writeFileSync(join(home, "hosted/confirmed"), text);

  it("names the step at which it is, as long as it is at work", async () => {
    state("Docker (5 of 6)");
    const work = spawn("flock", [join(home, "lock"), "sh", "-c", "echo there; read line"], { stdio: ["pipe", "pipe", "inherit"] });
    await new Promise(done => work.stdout.once("data", done));
    try { const text = next(); expect(text).toContain("still being made ready"); expect(text).toContain("Docker (5 of 6)"); expect(text).toContain("tail -f /var/log/of-a-try.log"); expect(text).not.toContain("setup"); }
    finally { work.stdin.end("\n"); await new Promise(done => work.once("exit", done)); }
  });
  it("names the step at which it stopped, and the command that goes on", () => {
    state("Docker (5 of 6)");
    const text = next(); expect(text).toContain("stopped at this step: Docker (5 of 6)"); expect(text).toContain(`\n  ${script}\n`); expect(text).not.toContain("setup");
  });
  it("leads to the settings, then to what is still missing, and then says nothing", () => {
    state("done"); expect(next()).toContain(`\n  cd ${home}/hosted\n  ./service.sh setup\n`);
    confirmed("start 2026-05-20 -\n"); expect(next()).toContain(`\n  cd ${home}/hosted\n  ./service.sh ready\n`);
    confirmed("start 2026-05-20 -\nready 2026-05-21 -\n"); expect(next()).toBe("");
  });
  it("does nothing for a wrong word, and nothing for anybody but root", () => {
    const wrong = spawnSync(script, ["nxt"], { encoding: "utf8" }); expect([wrong.status, wrong.stdout]).toEqual([1, ""]); expect(wrong.stderr).toContain("./server.sh");
    if (process.getuid!() !== 0) { const { status, stderr } = spawnSync(script, { encoding: "utf8" }); expect(status).toBe(1); expect(stderr).toContain("Only root"); }
  });
});
