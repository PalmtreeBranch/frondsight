import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openCompany, TOKENS, type Company, type Exchange, type Trouble } from "./server-company.ts";

/** The program that makes a server at Hetzner Cloud, against a made-up company. It was never tried with a real account. */
const root = join(import.meta.dirname, ".."), script = join(root, "deploy/hosted/make-server.mjs"), cloud = readFileSync(join(root, "deploy/hosted/cloud-init.yml"), "utf8"), guide = readFileSync(join(root, "docs/service.md"), "utf8");
const HALF = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ8Kc0m0mA0uJ2v3o5p6q7r8s9t0u1v2w3x4y5z6A7B8";
const NAME = "stats.example.com", SMALL = ["--name", NAME, "--place", "hel1", "--type", "cpx22"], ALL = [...SMALL, "--grow-to", "cpx32"];
/** What it asks for the first time, in this order. */
const STEPS = ["/ssh_keys", "/firewalls", "/primary_ips", "/servers", "/servers/{id}/actions/change_type", "/servers/{id}/actions/poweron", "/primary_ips/{id}/actions/change_dns_ptr", "/servers/{id}/actions/change_protection", "/primary_ips/{id}/actions/change_protection"];
/** The pauses of the script are a hundred times shorter here. */
const QUICK = "data:text/javascript,const real=setTimeout;globalThis.setTimeout=(run,ms,...more)=>real(run,ms/100,...more)";
// Each step starts a program of its own, which takes a while on a machine that is busy with other things.
vi.setConfig({ testTimeout: 120_000 });
let home: string;
beforeAll(() => { home = mkdtempSync(join(tmpdir(), "fs-server-")); mkdirSync(join(home, ".ssh")); writeFileSync(join(home, ".ssh/id_ed25519.pub"), `${HALF} somebody@laptop\n`); });
afterAll(() => { rmSync(home, { recursive: true, force: true }); });

interface Answer { code: number | null; out: string; wrong: string; /** What stands behind the name of a step. */ step(name: string): string | undefined }
interface Desk { company: Company; /** With `until`, somebody presses Ctrl-C as soon as that stands there. */ run(args: string[], env?: Record<string, string>, until?: string): Promise<Answer>; /** What was made or changed. */ made(): Exchange[]; /** There is one of each, and all of it is as it should be. */ complete(size?: string): void }
async function open(): Promise<Desk> {
  const company = await openCompany();
  return {
    company, made: () => company.seen.filter(one => one.method !== "GET" && one.status < 300),
    async run(args, env = {}, until) {
      const child = spawn(process.execPath, ["--import", QUICK, script, ...args], { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, HCLOUD_ENDPOINT: company.url, HCLOUD_TOKEN: TOKENS.full, ...env } as unknown as NodeJS.ProcessEnv });
      let out = "", wrong = ""; child.stdout.on("data", part => { out += part; if (until && out.includes(until)) child.kill("SIGINT"); }); child.stderr.on("data", part => { wrong += part; });
      const code = await new Promise<number | null>(done => child.on("close", done));
      for (const token of [TOKENS.full, TOKENS.read, env.HCLOUD_TOKEN].filter(Boolean)) expect(out + wrong).not.toContain(token);
      return { code, out, wrong, step: name => out.split("\n").find(line => line.startsWith(name.padEnd(22)))?.slice(22) };
    },
    complete(size = "cpx32") {
      expect([company.keys, company.firewalls, company.addresses, company.servers].map(kind => kind.length)).toEqual([1, 1, 1, 1]);
      const [server] = company.servers, [address] = company.addresses, [firewall] = company.firewalls;
      expect(server).toMatchObject({ name: NAME, status: "running", server_type: { name: size }, primary_disk_size: 80, location: { name: "hel1" }, image: { name: "debian-13" }, protection: { delete: true, rebuild: true }, labels: { "made-by": "frondsight" }, public_net: { ipv4: { ip: address.ip }, ipv6: null, firewalls: [{ id: firewall.id }] } });
      expect(address).toMatchObject({ name: NAME, assignee_id: server.id, auto_delete: false, protection: { delete: true }, dns_ptr: [{ ip: address.ip, dns_ptr: NAME }], labels: { "made-by": "frondsight" } });
    },
  };
}
const test = it.extend<{ desk: Desk }>({ desk: async ({ task: _task }, use) => { const desk = await open(); await use(desk); await desk.company.close(); } });

describe.concurrent("the first time", () => {
  test("it makes the key, the firewall, the address and the server, and nothing starts before it has its size", async ({ desk: { company, run, made, complete } }) => {
    const { code, out, wrong } = await run(ALL);
    expect([code, wrong]).toEqual([0, ""]); complete(); expect(made().map(one => one.path)).toEqual(STEPS);
    const body = (path: string) => made().find(one => one.path === path)!.body!;
    // The words behind the key name its owner, and nobody needs them there.
    expect(body("/ssh_keys").public_key).toBe(HALF);
    expect(body("/servers")).toMatchObject({ start_after_create: false, user_data: cloud, ssh_keys: [company.keys[0].name], public_net: { ipv4: company.addresses[0].id, enable_ipv6: false } });
    expect(body("/servers/{id}/actions/change_type")).toEqual({ server_type: "cpx32", upgrade_disk: false });
    for (const path of STEPS.slice(0, 4)) expect(body(path).labels).toEqual({ "made-by": "frondsight" });
    expect(company.firewalls[0].rules.map((rule: { protocol: string; port: string | null }) => [rule.protocol, rule.port])).toEqual([["tcp", "22"], ["tcp", "80"], ["tcp", "443"], ["icmp", null]]);
    expect(out).toContain("ssh root@203.0.113.7"); expect(out).toContain(`type A for ${NAME}, with the value 203.0.113.7`); expect(out).toContain("Delete the token");
    expect(out).toContain("Hetzner asks 3.50 EUR a month for a cpx32 in hel1 and 0.50 EUR for the address");
  });
  test("it goes on as well when a server starts by itself after it has grown", async ({ desk: { company, run, complete } }) => {
    company.startsAfterChange = true;
    expect((await run(ALL)).step("Power")).toBe("is on"); complete();
  });
  test("it orders one size when there is no --grow-to, and says when that is too small", async ({ desk: { run, complete } }) => {
    const { code, out, step } = await run(SMALL);
    expect(code).toBe(0); complete("cpx22"); expect(step("Size")).toBeUndefined();
    expect(out).toContain("This server would have 4 GB of memory and a disk of 80 GB. The service wants 8 and 80");
  });
  test("it wants what the runbook wants", () => {
    const [, memory, disk] = readFileSync(script, "utf8").match(/MEMORY = (\d+), DISK = (\d+)/)!;
    expect(guide).toContain(`${memory} GB of memory, a fast disk of ${disk} GB or more`);
  });
});

describe.concurrent("with --dry", () => {
  test("it makes nothing, says what it would make and what is there, and gets along with a token that may only read", async ({ desk: { company, run } }) => {
    const first = await run([...ALL, "--dry"], { HCLOUD_TOKEN: TOKENS.read });
    expect(first.code).toBe(0); expect(first.step("Server")).toBe("would be made, a cpx22 in hel1 with debian-13 and cloud-init.yml"); expect(first.step("Size")).toBe("would be grown to cpx32, with the disk of a cpx22"); expect(first.out).toContain("3.50 EUR");
    expect(company.seen.filter(one => one.method !== "GET")).toEqual([]);
    await run(ALL); company.seen.length = 0;
    const second = await run([...ALL, "--dry"], { HCLOUD_TOKEN: TOKENS.read });
    expect(second.out).not.toContain("would be"); expect(second.out).toContain("Nothing is left to do."); expect(company.seen.filter(one => one.method !== "GET")).toEqual([]);
  });
  test("it needs no token to say what it is going to do, and then asks nobody", async ({ desk: { company, run } }) => {
    const { code, out, step } = await run([...ALL, "--dry"], { HCLOUD_TOKEN: "" });
    expect(code).toBe(0); expect(out).toContain("HCLOUD_TOKEN is not set"); expect(step("Address")).toBe("would be made, and stays when the server goes"); expect(company.seen).toEqual([]);
  });
});

describe.concurrent("the second time", () => {
  test("it makes nothing twice", async ({ desk: { company, run, made, complete } }) => {
    await run(ALL); company.seen.length = 0;
    const { code, step } = await run(ALL);
    expect(code).toBe(0); expect(made()).toEqual([]); complete();
    expect(["Firewall", "Address", "Server", "Size", "Power", "Name of the address", "Protection"].map(step)).toEqual(["is there", "is there, 203.0.113.7", "is there, in hel1", "is cpx32", "is on", "is right", "is there"]);
  });
  test("it gives a new server the address of the one that is gone, and takes a key that is there under another name", async ({ desk: { company, run, made, complete } }) => {
    await run(ALL); company.servers.length = 0; Object.assign(company.addresses[0], { assignee_id: null, assignee_type: "unassigned" }); Object.assign(company.keys[0], { name: "My laptop", labels: {} }); company.seen.length = 0;
    const { code, step } = await run(ALL);
    expect(code).toBe(0); complete(); expect([step("Key for signing in"), step("Address")]).toEqual(["is there", "is there, 203.0.113.7"]); expect(made()[0].body!.ssh_keys).toEqual(["My laptop"]);
  });
  test("it puts a firewall in front of the server again when there is none", async ({ desk: { company, run, complete } }) => {
    await run(ALL); company.firewalls.length = 0; company.servers[0].public_net.firewalls = [];
    expect((await run(ALL)).code).toBe(0); complete();
    // Somebody can have a reason to take it away. So it is said, and not changed.
    company.servers[0].public_net.firewalls = []; expect((await run(ALL)).step("Firewall")).toBe("is there, but the server is not behind it. Its page in the console can change that"); expect(company.servers[0].public_net.firewalls).toEqual([]);
  });
  // An answer that is lost on the way back is the hard case, because the thing is there and nobody was told.
  it.each<[string, Trouble]>([["refused", { status: 503, code: "unavailable" }], ["lost on the way there", "lost before"], ["lost on the way back", "lost after"]])("it goes on where it stopped, whichever request was %s", async (_words, trouble) => {
    await Promise.all(STEPS.map(async (_path, place) => {
      const { company, run, complete } = await open(); let count = 0;
      company.trouble = method => (method === "POST" && count++ === place ? trouble : undefined);
      const { code, out, wrong } = await run(ALL);
      expect([code, count]).toEqual([1, place + 1]); expect(out).toMatch(/ not done\n$/); expect(wrong).toContain("The same line goes on from there, and makes nothing twice.");
      expect((await run(ALL)).code).toBe(0); complete(); await company.close();
    }));
  });
});

describe.concurrent("what gets in the way", () => {
  test("whoever stops it hears that something is there by now, and costs money", async ({ desk: { company, run, complete } }) => {
    expect(await run(ALL, {}, "Firewall")).toMatchObject({ code: 130, wrong: expect.stringContaining("What was made so far is there, and a server or an address costs money from the first hour.") });
    company.trouble = (_method, path) => (path.endsWith("/change_type") ? { status: 423, code: "locked" } : undefined);
    const { code, out, wrong } = await run(ALL, {}, "Size"); expect(code).toBe(130); expect(out).toMatch(/\nSize {18}stopped\n$/); expect(wrong).toContain("The same line goes on from there, and makes nothing twice."); expect(company.servers).toHaveLength(1);
    company.trouble = () => undefined; expect((await run(ALL)).code).toBe(0); complete();
  });
  test("it waits for something that is busy, and asks again when an answer got lost and asking changes nothing", async ({ desk: { company, run, complete } }) => {
    let busy = 0, lost = 0;
    company.trouble = (method, path) => (path.endsWith("/change_type") && busy++ < 3 ? { status: 423, code: "locked" } : method === "GET" && path === "/firewalls" && lost++ < 2 ? "lost before" : undefined);
    expect((await run(ALL)).code).toBe(0); expect([busy, lost]).toEqual([4, 3]); complete();
  });
  test("a place is full, and it says that the address belongs there", async ({ desk: { company, run, complete } }) => {
    company.trouble = (method, path) => (method === "POST" && path === "/servers" ? { status: 412, code: "resource_unavailable", message: "no room" } : undefined);
    const { code, wrong, step } = await run(ALL);
    expect([code, step("Server")]).toEqual([1, "not done"]); expect(wrong).toContain("no room (resource_unavailable)");
    expect(wrong).toContain("hel1 has no room for a cpx22 at the moment. Try it again in some hours. If you take another --place, delete the address 203.0.113.7 in the console first");
    company.trouble = () => undefined; expect((await run(ALL.with(3, "fsn1"))).wrong).toContain("belongs to hel1, so a server in fsn1 cannot have it. Say --place hel1");
    expect((await run(ALL)).code).toBe(0); complete();
  });
  test("the larger type cannot be had, and without it the server starts as it is", async ({ desk: { company, run, complete } }) => {
    company.failing.change_server_type = { code: "resource_unavailable", message: "no room" };
    const { code, wrong } = await run(ALL);
    expect(code).toBe(1); expect(wrong).toContain("The server is there as a cpx22, and could not grow to cpx32. Try it again later, or leave out --grow-to, and it starts as it is.");
    company.servers[0].status = "off"; for (const place of company.types.find(one => one.name === "cpx32")!.locations) place.available = false;
    expect((await run(ALL)).wrong).toContain("cpx32 cannot be ordered in hel1 at the moment. Without --grow-to, the server starts as it is. These can be ordered in hel1:\n\n  ccx13 ");
    expect((await run(SMALL)).code).toBe(0); complete("cpx22");
  });
  test("a server runs in another size, and nobody but its owner switches it off for that", async ({ desk: { company, run, made, complete } }) => {
    await run(SMALL); company.seen.length = 0;
    const { code, wrong } = await run(ALL);
    expect(code).toBe(1); expect(wrong).toContain("The server is a cpx22 and runs."); expect(made()).toEqual([]);
    company.servers[0].status = "off"; expect((await run(ALL)).code).toBe(0); complete();
  });
  test("an old server was switched off, and stays so, because the service may have moved", async ({ desk: { company, run, made } }) => {
    await run(ALL); Object.assign(company.servers[0], { status: "off", created: "2026-01-30T23:55:00Z" }); company.seen.length = 0;
    const { code, wrong } = await run(ALL);
    expect(code).toBe(1); expect(wrong).toContain("is from 2026-01-30 and switched off"); expect(made()).toEqual([]);
  });
  for (const [kind, what] of [["servers", "a server"], ["firewalls", "a firewall"], ["addresses", "an address"]] as const) test(`somebody else has made ${what} with this name`, async ({ desk: { company, run, made } }) => {
    await run(ALL); company[kind][0].labels = { team: "other" }; if (kind === "addresses") company.servers.length = 0;
    company.seen.length = 0; const { code, wrong } = await run(ALL);
    expect(code).toBe(1); expect(wrong).toContain(`there is ${what} called ${NAME}, which this program did not make`); expect(made()).toEqual([]);
  });
  test("another server has the address, or the server stands in another place", async ({ desk: { company, run, made } }) => {
    await run(ALL); company.seen.length = 0;
    expect((await run(ALL.with(3, "fsn1"))).wrong).toContain("stands in hel1. Say --place hel1, or choose another --name.");
    company.servers[0].name = "other.example.com"; expect((await run(ALL)).wrong).toContain("another server has it"); expect(made()).toEqual([]);
  });
});

describe.concurrent("what is typed wrong", () => {
  test("it is found before anything is made, with what can be had instead", async ({ desk: { company, run } }) => {
    const instead = async (at: number, value: string) => (await run(ALL.with(at, value))).wrong;
    const table = "\n  cpx22   2 cores, 4 GB of memory, 80 GB of disk\n  ccx13   2 cores, 8 GB of memory, 80 GB of disk\n  cpx32   4 cores, 8 GB of memory, 160 GB of disk\n";
    expect(await instead(5, "cpx21")).toBe(`Hetzner has no type called cpx21. These can be ordered in hel1:\n${table}`);
    expect(await instead(5, "cpx42")).toContain("cpx42 cannot be ordered in hel1 at the moment. It can in fsn1 and nbg1.");
    expect(await instead(5, "cax21")).toContain("has an ARM processor");
    expect(await instead(7, "cx23")).toContain("A cpx22 cannot become a cx23, because no disk ever gets smaller. The one with the smaller disk belongs behind --type.");
    expect(await instead(3, "hel2")).toBe("Hetzner has no place called hel2. There are fsn1, hel1 and nbg1.\n");
    expect((await run([...ALL, "--system", "fedora-44"])).wrong).toContain("FrondSight wants debian-12, debian-13 or ubuntu-24.04");
    // A type that is no longer sold, and one that is only announced to go.
    const place = company.types.find(one => one.name === "cpx32")!.locations[1], ends = (unavailable_after: string) => { place.deprecation = { announced: "2026-01-01T00:00:00Z", unavailable_after }; };
    ends("2026-02-01T00:00:00Z"); expect(await instead(1, NAME)).toContain("cpx32 cannot be ordered in hel1");
    expect(company.seen.filter(one => one.method !== "GET")).toEqual([]);
    ends("2999-02-01T00:00:00Z"); expect((await run(ALL)).code).toBe(0);
  });
  test("a name is only the name", async ({ desk: { company, run } }) => {
    for (const name of ["https://stats.example.com", "stats", "stats.example.com/", "203.0.113.7", "stats_1.example.com", "stats-.example.com", " "]) expect((await run(ALL.with(1, name))).wrong).toContain("is not a name such as stats.example.com");
    expect(company.seen).toEqual([]);
  });
  test("it shows all options when one of them does not exist or is missing", async ({ desk: { run } }) => {
    const none = await run([]), odd = await run([...ALL, "--size", "9"]), help = await run(["--help"]);
    expect([none.code, odd.code, help.code]).toEqual([1, 1, 0]);
    expect(none.wrong).toMatch(/^--name, --place and --type are missing\.\n\nUsage: /); expect(odd.wrong).toMatch(/^Unknown option '--size'\.\n\nUsage: /); expect(help.out).toMatch(/^Usage: /);
  });
});

describe.concurrent("the secrets", () => {
  test("it asks for the token in a way that does not show it", async ({ desk: { company, run } }) => {
    const { code, wrong } = await run(ALL, { HCLOUD_TOKEN: "" });
    expect(code).toBe(1); expect(wrong).toContain("read -rs HCLOUD_TOKEN && export HCLOUD_TOKEN"); expect(company.seen).toEqual([]);
  });
  test("it does not show a token that is wrong, or that may only read", async ({ desk: { run, made } }) => {
    expect((await run(ALL, { HCLOUD_TOKEN: "secret-but-old" })).wrong).toContain("Hetzner does not know this token.");
    // Node names the header in its own error, with all that is in it.
    expect((await run(ALL, { HCLOUD_TOKEN: "secret\nin two lines" })).wrong).toBe("HCLOUD_TOKEN holds something that is not a token. Copy it again.\n");
    const { wrong } = await run(ALL, { HCLOUD_TOKEN: TOKENS.read });
    expect(wrong).toContain('This token may only read. Making something takes one with "Read & Write".'); expect(wrong).not.toContain("What was made so far"); expect(made()).toEqual([]);
  });
  test("it never sends the other half of the key", async ({ desk: { company, run } }) => {
    // In pieces, or somebody takes it for a real one.
    const file = join(home, ".ssh/id_ed25519"); writeFileSync(file, `-----BEGIN OPENSSH ${"PRIVATE"} KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH ${"PRIVATE"} KEY-----\n`);
    const { code, wrong } = await run([...ALL, "--key", "~/.ssh/id_ed25519"]);
    expect(code).toBe(1); expect(wrong).toContain(`${file} does not hold the half of a key that everybody may see.`); expect(company.seen).toEqual([]);
    expect((await run([...ALL, "--key", "/nowhere.pub"])).wrong).toContain("There is no key in /nowhere.pub.");
  });
});
