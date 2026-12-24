/**
 * Makes the server for FrondSight as a service at Hetzner Cloud: your key for signing in, a firewall, an address that outlives the server,
 * the server itself with cloud-init.yml, the name that its address leads back to, and a protection against deleting it by mistake.
 *
 *   node make-server.mjs --name stats.example.com --place hel1 --type cpx22 --grow-to cpx32 --dry
 *
 * It runs on your own computer with Node 20 or newer, and needs nothing else. docs/service.md says where the token comes from.
 * It looks for each thing by its name before it makes it. So running it twice makes nothing twice, and after a failure the same line goes on
 * with what is missing. Everything that it makes carries the label made-by=frondsight, and it changes nothing that somebody else has made.
 *
 * NOT TRIED WITH A REAL ACCOUNT YET. It follows https://docs.hetzner.cloud/reference/cloud, and tests/make-server.test.ts tries it against a
 * made-up company that answers as it is written there. So begin with --dry, and look at the page of the company afterwards.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";

const HELP = `Usage: node make-server.mjs --name <name> --place <place> --type <type> [--grow-to <type>] [--key <file>] [--system <name>] [--dry]

  --name     The address of your service, such as stats.example.com. The server and what belongs to it get this name.
  --place    Where the server stands, such as hel1, which is Helsinki.
  --type     The type that is ordered, such as cpx22. The server keeps the disk of this one.
  --grow-to  A larger type, such as cpx32. The server becomes one before its first start, and keeps the smaller disk. So it can
             go back to a smaller type at any time. A server whose disk has grown never can.
  --key      The half of your key that everybody may see. Without this it is ~/.ssh/id_ed25519.pub
  --system   debian-12, debian-13 or ubuntu-24.04. Without this it is debian-13.
  --dry      Only says what would happen, and makes nothing. A token that may only read is enough for it.

The token of Hetzner Cloud comes from the environment, as HCLOUD_TOKEN. It is never shown. docs/service.md says more about all of this,
under "Letting a program make the server".`;
const NO_TOKEN = `HCLOUD_TOKEN is not set. At console.hetzner.com, open a project that holds nothing else, and there Security and API tokens.
Make a token with "Read & Write". Then type this, paste the token, and press Enter.${process.platform === "win32" ? "" : " Nothing is shown while you paste."}

  ${process.platform === "win32" ? "$env:HCLOUD_TOKEN = Read-Host" : "read -rs HCLOUD_TOKEN && export HCLOUD_TOKEN"}`;
/** What to do about a refusal, where somebody can do something. */
const WAYS_OUT = {
  unauthorized: "Hetzner does not know this token. Copy it again, or make a new one.",
  forbidden: 'This token may only read. Making something takes one with "Read & Write".',
  resource_limit_exceeded: "Your account may not have more of these yet. Its limits stand in the console, and there you can ask for more.",
};
const LABELS = { "made-by": "frondsight" };
/** What the service wants, in GB. docs/service.md says the same. */
const MEMORY = 8, DISK = 80;
// The program of the company takes the same two names.
const api = (process.env.HCLOUD_ENDPOINT || "https://api.hetzner.cloud/v1").replace(/\/$/, ""), token = (process.env.HCLOUD_TOKEN ?? "").trim();

class Stop extends Error { constructor(text, code) { super(text); this.code = code; } }
const stop = (text, code) => { throw new Stop(text, code); }, wait = ms => new Promise(done => setTimeout(done, ms));
const list = names => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(""));
/** Whatever is shown goes through here, because an error of Node itself can have the token in it. */
const clean = text => (token ? String(text).replaceAll(token, "[token]") : String(text));
/** Whether a line on the screen still waits for its end, and whether something was made, or may have been. */
let begun = false, made = false;
const say = text => { console.log(clean(text)); begun = false; };

async function call(method, path, body) {
  for (let tries = 1, end = Date.now() + 5 * 60_000; ; tries++) {
    let answer, said, lost;
    try {
      answer = await fetch(api + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
      said = await answer.json().catch(() => null);
    } catch (error) { lost = error.cause?.code ?? error.cause?.message ?? error.message; }
    if (method !== "GET" && (lost || answer.ok || answer.status >= 500)) made = true;
    if (answer?.ok && said) return said;
    const { code, message } = said?.error ?? {};
    // What is busy with something else is free again soon. What got lost is only asked for again when asking changes nothing.
    const busy = ["locked", "conflict", "rate_limit_exceeded"].includes(code) && Date.now() < end, again = method === "GET" && tries < 5 && (lost || answer.status >= 500);
    if (busy || again) { await wait(Math.min(tries, 10) * 1_000); continue; }
    if (!code) stop(`Hetzner did not answer as it should (${lost ?? answer.status}). Try it again in a while.`);
    stop([WAYS_OUT[code], `Hetzner says: ${message} (${code})`].filter(Boolean).join(" "), code);
  }
}
/** Everything of one kind. The answer comes in pages. */
async function all(kind) {
  const found = [];
  for (let page = 1; page; ) { const said = await call("GET", `/${kind}?per_page=50&page=${page}`); found.push(...said[kind]); page = said.meta?.pagination?.next_page; }
  return found;
}
/** Asks until there is an answer to go on with. */
async function until(ask) {
  for (const end = Date.now() + 30 * 60_000; ; await wait(1_500)) {
    const found = await ask();
    if (found) return found;
    if (Date.now() > end) stop("This takes Hetzner longer than half an hour. Look at the console, and go on when it is through.");
  }
}
/** What is asked for goes on after the answer. This waits for the end of it. */
async function through(...actions) {
  for (const { id } of actions.filter(Boolean)) await until(async () => {
    const { action } = await call("GET", `/actions/${id}`);
    if (action.status === "error") stop(`Hetzner has begun with it, and then it went wrong. It says: ${action.error?.message} (${action.error?.code})`, action.error?.code);
    return action.status === "success";
  });
}
/** The server, as soon as it is neither coming nor going. */
const moving = ({ status }) => ["initializing", "starting", "stopping", "migrating", "rebuilding"].includes(status);
const settled = id => until(async () => { const { server } = await call("GET", `/servers/${id}`); return !moving(server) && server; });

/** What was typed, and what lies on this computer. */
function options() {
  const text = { type: "string" };
  let values;
  try { ({ values } = parseArgs({ options: { name: text, place: text, type: text, "grow-to": text, key: text, system: text, dry: { type: "boolean" }, help: { type: "boolean", short: "h" } } })); } catch (error) { stop(`${error.message.split(/\.\s/)[0]}.\n\n${HELP}`); }
  if (values.help) return;
  const missing = ["name", "place", "type"].filter(one => !values[one]).map(one => `--${one}`);
  if (missing.length) stop(`${list(missing)} ${missing.length > 1 ? "are" : "is"} missing.\n\n${HELP}`);
  const name = values.name.toLowerCase(), { place, type, dry = false, system = "debian-13", "grow-to": size = type } = values;
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$/.test(name)) stop(`"${values.name}" is not a name such as stats.example.com. Leave out https:// and what stands behind the name.`);
  const file = (values.key ?? "~/.ssh/id_ed25519.pub").replace(/^~(?=[\\/])/, () => homedir());
  let lines;
  try { lines = readFileSync(file, "utf8").trim().split(/\r?\n/); } catch { stop(`There is no key in ${file}. ssh-keygen -t ed25519 makes one, and --key says where another one lies.`); }
  // The words behind the key mostly name its owner, and nobody needs them there.
  const [, kind, half] = (lines.length === 1 && lines[0].match(/^((?:sk-)?(?:ssh|ecdsa)-[a-z0-9@.-]+) ([A-Za-z0-9+/]+=*)(?: |$)/)) || stop(`${file} does not hold the half of a key that everybody may see. That one is a single line, and its file ends with .pub.`);
  const print = createHash("md5").update(Buffer.from(half, "base64")).digest("hex").replace(/..(?!$)/g, "$&:");
  if (!token && !dry) stop(NO_TOKEN);
  if (!/^[\x21-\x7e]*$/.test(token)) stop("HCLOUD_TOKEN holds something that is not a token. Copy it again.");
  // Git on Windows can have changed the ends of the lines.
  return { name, place, type, size, system, dry, file, key: `${kind} ${half}`, print, cloud: readFileSync(new URL("./cloud-init.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n") };
}

/** What is there already, and whether the rest can be had. Nothing is made before all of this is right. */
async function look({ name, place, type, size, system, print }) {
  const named = async (kind, what) => {
    const [found] = (await call("GET", `/${kind}?name=${encodeURIComponent(name)}`))[kind];
    if (found && found.labels?.["made-by"] !== LABELS["made-by"]) stop(`In this project there is ${what} called ${name}, which this program did not make. Choose another --name, or delete it in the console first.`);
    return found;
  };
  let server = await named("servers", "a server"), address;
  const right = () => size === type || server.server_type.name === size;
  if (server) {
    if (server.status === "deleting") stop(`The server ${name} is being deleted at this moment. Try it again in a minute.`);
    if (server.location.name !== place) stop(`The server ${name} stands in ${server.location.name}. Say --place ${server.location.name}, or choose another --name.`);
    if (!server.public_net.ipv4) stop(`The server ${name} has no IPv4 address, and the service answers on nothing else. Switch it off in the console, and give it one there.`);
    if (moving(server)) say(`The server ${name} is ${server.status}. This waits until that is through. If it never is, delete the server in the console.\n`);
    server = await settled(server.id); address = (await call("GET", `/primary_ips?ip=${server.public_net.ipv4.ip}`)).primary_ips[0] ?? stop(`Hetzner does not find the address of the server ${name}. Look at it in the console.`);
    // The old server of a service that has moved is switched off for good. Two at once would write to every customer twice.
    if (right() && server.status === "off" && Date.now() - Date.parse(server.created) > 86_400_000) stop(`The server ${name} is from ${server.created.slice(0, 10)} and switched off. If the service still belongs there, switch it on in the console.`);
    if (!right() && server.status !== "off") stop(`The server is a ${server.server_type.name} and runs. Its size changes only while it is switched off, and that takes some minutes. Type poweroff on the server, and then the same line here again. It starts by itself afterwards.`);
  } else if ((address = await named("primary_ips", "an address"))) {
    if (address.assignee_id) stop(`The address ${address.ip} is called ${name}, and another server has it. Choose another --name, or take it from that server in the console first.`);
    if (address.location.name !== place) stop(`The address ${address.ip} is called ${name} and belongs to ${address.location.name}, so a server in ${place} cannot have it. Say --place ${address.location.name}, or delete the address in the console first.`);
  }
  const found = { server, address, firewall: await named("firewalls", "a firewall") };
  if (!server) [found.key] = (await call("GET", `/ssh_keys?fingerprint=${encodeURIComponent(print)}`)).ssh_keys;
  if (server && right()) return found;

  const types = await all("server_types"), at = one => one.locations.find(where => where.name === place), places = [...new Set(types.flatMap(one => one.locations.map(where => where.name)))];
  if (!places.includes(place)) stop(`Hetzner has no place called ${place}. There are ${list(places)}.`);
  const sold = one => one.architecture === "x86" && at(one)?.available && !(Date.parse(at(one).deprecation?.unavailable_after) <= Date.now());
  /** The type of this name. If it cannot be had, it says what can. */
  const choose = (wanted, fits, why) => {
    const one = types.find(({ name }) => name === wanted);
    if (one && sold(one) && fits(one)) return one;
    const elsewhere = one?.locations.filter(where => where.available && where.name !== place).map(where => where.name) ?? [];
    const reason = !one ? `Hetzner has no type called ${wanted}.` : one.architecture !== "x86" ? `${wanted} has an ARM processor, and FrondSight was never tried on one.` : sold(one) ? why : `${wanted} cannot be ordered in ${place} at the moment.${elsewhere.length ? ` It can in ${list(elsewhere)}.` : ""}`;
    const others = types.filter(other => sold(other) && fits(other) && other.disk >= DISK).sort((a, b) => a.disk - b.disk || a.memory - b.memory).map(other => `  ${other.name.padEnd(8)}${other.cores} cores, ${other.memory} GB of memory, ${other.disk} GB of disk`);
    stop(`${reason}${server ? " Without --grow-to, the server starts as it is." : ""} ${others.length ? `These can be ordered in ${place}:\n\n${others.join("\n")}` : `Nothing else that would do can be ordered in ${place} now. Try it again in some hours, or take another --place.`}`);
  };
  const first = server?.server_type ?? choose(type, () => true), last = size === first.name ? first : choose(size, one => one.name !== first.name && one.disk >= first.disk && one.storage_type === first.storage_type, `A ${first.name} cannot become a ${size}, because no disk ever gets smaller. The one with the smaller disk belongs behind --type.`);
  if (last.memory < MEMORY || first.disk < DISK) say(`This server would have ${last.memory} GB of memory and a disk of ${first.disk} GB. The service wants ${MEMORY} and ${DISK}, so another --type or --grow-to is better.\n`);
  if (server) return found;
  if (!(await call("GET", `/images?type=system&architecture=x86&name=${encodeURIComponent(system)}`)).images.length) stop(`Hetzner has no system called ${system}. FrondSight wants debian-12, debian-13 or ubuntu-24.04.`);
  const { pricing } = await call("GET", "/pricing"), monthly = one => Number(one?.prices.find(where => where.location === place)?.price_monthly.net);
  const [forServer, forAddress] = [monthly(pricing.server_types.find(one => one.name === last.name)), monthly(pricing.primary_ips.find(one => one.type === "ipv4"))].map(price => `${price.toFixed(2)} ${pricing.currency}`);
  if (!`${forServer}${forAddress}`.includes("NaN")) say(`Hetzner asks ${forServer} a month for a ${last.name} in ${place} and ${forAddress} for the address, both without VAT.\n`);
  return found;
}

async function main() {
  const asked = options();
  if (!asked) return say(HELP);
  const { name, place, type, size, system, dry, file, print } = asked;
  let { server, address, firewall, key } = token ? await look(asked) : {}, left = 0;
  if (dry) say(`Nothing is made with --dry. ${token ? "This is what would happen:" : "HCLOUD_TOKEN is not set, so nobody has looked what is there and what can be had. In an empty project this would happen:"}\n`);
  /** One line for each step: what is there already, or what would be done, or what was done. */
  const step = async (what, there, will, make) => {
    process.stdout.write(what.padEnd(22)); begun = true;
    if (!there) left++;
    say(there || (dry ? `would be ${will}` : (await make()) ?? will));
  };

  await step("Key for signing in", server ? "stays the one that the server was made with" : key && "is there", `added, from ${file}`, async () => {
    key = (await call("POST", "/ssh_keys", { name: `${name} ${print.slice(0, 11)}`, public_key: asked.key, labels: LABELS })).ssh_key;
  });
  const before = !server || server.public_net.firewalls?.some(({ id }) => id === firewall?.id);
  await step("Firewall", firewall && (before ? "is there" : "is there, but the server is not behind it. Its page in the console can change that"), "made, and lets in 22, 80 and 443 over TCP, and a ping", async () => {
    const rule = (protocol, port, description) => ({ direction: "in", source_ips: ["0.0.0.0/0", "::/0"], protocol, port, description });
    const rules = [rule("tcp", "22", "Signing in"), rule("tcp", "80", "Certificates, and the way to 443"), rule("tcp", "443", "The service"), rule("icmp", undefined, "Ping")];
    const said = await call("POST", "/firewalls", { name, rules, labels: LABELS, ...(server && { apply_to: [{ type: "server", server: { id: server.id } }] }) });
    firewall = said.firewall; await through(...said.actions ?? []);
  });
  await step("Address", address && `is there, ${address.ip}`, "made, and stays when the server goes", async () => {
    address = (await call("POST", "/primary_ips", { name, type: "ipv4", location: place, auto_delete: false, labels: LABELS })).primary_ip;
    return `made, ${address.ip}`;
  });
  await step("Server", server && `is there, in ${place}`, `made, a ${type} in ${place} with ${system} and cloud-init.yml`, async () => {
    try {
      const said = await call("POST", "/servers", {
        name, location: place, server_type: type, image: system, ssh_keys: [key.name], firewalls: [{ firewall: firewall.id }], user_data: asked.cloud, labels: LABELS,
        // The service answers on IPv4 only. And the server does not start before it has the size that it stays with.
        public_net: { enable_ipv4: true, ipv4: address.id, enable_ipv6: false }, start_after_create: false,
      });
      await through(said.action, ...said.next_actions ?? []); server = await settled(said.server.id);
    } catch (error) {
      if (!["resource_unavailable", "placement_error"].includes(error.code)) throw error;
      stop(`${place} has no room for a ${type} at the moment. Try it again in some hours. If you take another --place, delete the address ${address.ip} in the console first, because it belongs to ${place}. ${error.message}`);
    }
  });
  if (size !== type) await step("Size", server?.server_type.name === size && `is ${size}`, `grown to ${size}, with the disk of a ${type}`, async () => {
    try { await through((await call("POST", `/servers/${server.id}/actions/change_type`, { server_type: size, upgrade_disk: false })).action); server = await settled(server.id); } catch (error) {
      if (!error.code) throw error;
      stop(`The server is there as a ${server.server_type.name}, and could not grow to ${size}. Try it again later, or leave out --grow-to, and it starts as it is. ${error.message}`);
    }
  });
  await step("Power", server?.status === "running" && "is on", "switched on", async () => { await through((await call("POST", `/servers/${server.id}/actions/poweron`)).action); });
  await step("Name of the address", address?.dns_ptr.some(one => one.dns_ptr === name) && "is right", `set, so that the address leads back to ${name}`, async () => {
    await through((await call("POST", `/primary_ips/${address.id}/actions/change_dns_ptr`, { ip: address.ip, dns_ptr: name })).action);
  });
  await step("Protection", server?.protection.delete && address.protection.delete && "is there", "set, so that nobody deletes the server or the address by mistake", async () => {
    if (!server.protection.delete) await through((await call("POST", `/servers/${server.id}/actions/change_protection`, { delete: true, rebuild: true })).action);
    if (!address.protection.delete) await through((await call("POST", `/primary_ips/${address.id}/actions/change_protection`, { delete: true })).action);
  });

  if (dry) return say(left ? "\nTo do it, type the same line without --dry." : "\nNothing is left to do.");
  say(`
What is left for you:

1. Where your domain is managed, add a line of the type A for ${name}, with the value ${address.ip}.
2. The server makes itself ready in its first ten minutes. Then sign in, and it says what to type next:
   ssh root@${address.ip}
3. Delete the token in the console. Whoever has it can do everything with this server.`);
}

const LEFT = "\nWhat was made so far is there, and a server or an address costs money from the first hour. The same line goes on from there, and makes nothing twice.";
// Whoever stops it does not see an answer any more, and what was just asked for can be made all the same.
process.on("SIGINT", () => {
  if (begun) { say("stopped"); made = true; }
  if (made) console.error(LEFT);
  process.exit(130);
});
main().catch(error => {
  if (begun) say("not done");
  console.error(clean(error instanceof Stop ? error.message : error.stack));
  if (made) console.error(LEFT);
  process.exitCode = 1;
});
