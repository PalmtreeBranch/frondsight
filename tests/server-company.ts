import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/* A company that rents out servers, on this computer. It answers as https://docs.hetzner.cloud/reference/cloud describes Hetzner Cloud, as far as deploy/hosted/make-server.mjs asks for it. */
type Thing = Record<string, any>;
export interface Exchange { method: string; path: string; body?: Thing; status: number; answer: Thing }
/** What goes wrong with a request: a refusal, or an answer that gets lost, before or after what was asked for is done. */
export type Trouble = { status: number; code: string; message?: string } | "lost before" | "lost after" | undefined;
export interface Company {
  url: string; keys: Thing[]; firewalls: Thing[]; addresses: Thing[]; servers: Thing[]; types: Thing[];
  /** Everything that was asked, in its order, and what was answered. */
  seen: Exchange[]; trouble: (method: string, path: string) => Trouble;
  /** What an action ends with, by its name. Without a word here it goes well. */
  failing: Record<string, { code: string; message: string }>;
  /** Whether a server starts by itself after it has become another type. The documentation can be read both ways. */
  startsAfterChange: boolean; close(): Promise<void>;
}
export const TOKENS = { full: "a".repeat(32) + "B7".repeat(16), read: "r".repeat(64) };
const PLACES = [["fsn1", "Falkenstein DC Park 1", "DE", "Falkenstein"], ["hel1", "Helsinki DC Park 1", "FI", "Helsinki"], ["nbg1", "Nuremberg DC Park 1", "DE", "Nuremberg"]].map(([name, description, country, city], at) => ({ id: at + 1, name, description, country, city, latitude: 50, longitude: 12, network_zone: "eu-central" }));
const money = (net: string) => ({ net, gross: (Number(net) * 1.19).toFixed(4) }), day = "2026-01-30T23:55:00Z";
const type = (id: number, name: string, cores: number, memory: number, disk: number, places = ["fsn1", "hel1", "nbg1"], architecture = "x86", storage_type = "local"): Thing => ({
  id, name, description: name.toUpperCase(), cores, memory, disk, storage_type, cpu_type: "shared", category: "Shared vCPU", architecture, deprecation: null,
  prices: places.map(location => ({ location, price_hourly: money("0.0100"), price_monthly: money(`${id}.5000`), included_traffic: 1, price_per_tb_traffic: money("1.0000") })),
  locations: PLACES.filter(one => places.includes(one.name)).map(({ id, name }) => ({ id, name, deprecation: null, recommended: true, available: true })),
});
/** What each request may hold. A name with a star has to be there. */
const FIELDS: Record<string, string> = {
  "/ssh_keys": "name* public_key* labels", "/firewalls": "name* labels rules apply_to", "/primary_ips": "name* type* location labels auto_delete assignee_type assignee_id",
  "/servers": "name* location server_type* start_after_create image* placement_group ssh_keys volumes networks firewalls user_data labels automount public_net",
  "/servers/{id}/actions/change_type": "upgrade_disk* server_type*", "/servers/{id}/actions/poweron": "", "/servers/{id}/actions/change_protection": "delete rebuild",
  "/primary_ips/{id}/actions/change_protection": "delete*", "/primary_ips/{id}/actions/change_dns_ptr": "ip* dns_ptr*",
};
class Refusal extends Error { status = 0; code = ""; details: Thing = {}; }
const refuse = (status: number, code: string, message: string, details: Thing = {}): never => { throw Object.assign(new Refusal(message), { status, code, details }); };

export async function openCompany(): Promise<Company> {
  let ids = 100, addresses = 7;
  const actions: Thing[] = [];
  /** Something that goes on after the answer. The first look at it, or at what it works on, finds it at work, and the second finds it done. */
  const act = (command: string, on: [string, Thing][], done: () => void = () => undefined) => {
    const action = { id: ++ids, command, status: "running", started: day, finished: null, progress: 0, resources: on.map(([type, thing]) => ({ id: thing.id, type })), error: null };
    actions.push({ ...action, looks: 0, on: on.map(([, thing]) => thing), done });
    return action;
  };
  const shown = (one: Thing) => { const { looks: _looks, on: _on, done: _done, ...action } = one; return action; };
  const lookAt = (id: number) => {
    const one = actions.find(action => action.id === id) ?? refuse(404, "not_found", `action with ID '${id}' not found`);
    if (one.status === "running" && ++one.looks > 1) {
      const error = company.failing[one.command]; Object.assign(one, { status: error ? "error" : "success", finished: day, progress: 100, error: error ?? null });
      if (!error) one.done();
    }
    return shown(one);
  };
  const working = (thing: Thing) => actions.filter(one => one.status === "running" && one.on.includes(thing)).map(one => lookAt(one.id)).some(one => one.status === "running");
  const free = (thing: Thing) => { if (working(thing)) refuse(423, "locked", "resource is locked"); };
  const unique = (kind: Thing[], name: string) => { if (kind.some(one => one.name === name)) refuse(409, "uniqueness_error", "name is already used", { fields: [{ name: "name" }] }); };
  const place = (name: string) => PLACES.find(one => one.name === name) ?? refuse(422, "invalid_input", "invalid input in field 'location'", { fields: [{ name: "location", messages: ["unknown"] }] });
  const typed = (name: string) => company.types.find(one => one.name === name) ?? refuse(422, "invalid_input", "invalid input in field 'server_type'", { fields: [{ name: "server_type", messages: ["unknown"] }] });
  const start = (server: Thing) => act("start_server", [["server", server]], () => { server.status = "running"; });
  const IMAGES = ["debian-12", "debian-13", "ubuntu-24.04"].flatMap((name, at) => ["x86", "arm"].map((architecture, more) => ({
    id: 10 + at * 2 + more, type: "system", status: "available", name, description: name, image_size: 2.3, disk_size: 5, created: day, created_from: null, bound_to: null, os_flavor: name.split("-")[0], os_version: name.split("-")[1], rapid_deploy: true, protection: { delete: false }, deprecation: null, deleted: null, labels: {}, architecture,
  })));

  const make: Record<string, (body: Thing, id: number) => Thing> = {
    "/ssh_keys": body => {
      const fingerprint = createHash("md5").update(Buffer.from(body.public_key.split(" ")[1], "base64")).digest("hex").match(/../g)!.join(":");
      if (company.keys.some(one => one.fingerprint === fingerprint)) refuse(409, "uniqueness_error", "SSH key with the same fingerprint already exists", { fields: [{ name: "public_key" }] });
      unique(company.keys, body.name);
      const ssh_key = { id: ++ids, name: body.name, fingerprint, public_key: body.public_key, labels: body.labels ?? {}, created: day }; company.keys.push(ssh_key);
      return { ssh_key };
    },
    "/firewalls": body => {
      unique(company.firewalls, body.name);
      const firewall: Thing = { id: ++ids, name: body.name, labels: body.labels ?? {}, created: day, rules: (body.rules ?? []).map((rule: Thing) => ({ description: null, source_ips: [], destination_ips: [], port: null, ...rule })), applied_to: (body.apply_to ?? []) }; company.firewalls.push(firewall);
      const on = company.servers.filter(server => firewall.applied_to.some((one: Thing) => one.server?.id === server.id));
      return { firewall, actions: [act("set_firewall_rules", [["firewall", firewall]]), ...on.map(server => act("apply_firewall", [["server", server], ["firewall", firewall]], () => { server.public_net.firewalls.push({ id: firewall.id, status: "applied" }); }))] };
    },
    "/primary_ips": body => {
      unique(company.addresses, body.name);
      const ip = `203.0.113.${addresses++}`, primary_ip = { id: ++ids, name: body.name, labels: body.labels ?? {}, created: day, blocked: false, location: place(body.location), ip, dns_ptr: [{ ip, dns_ptr: `static.${ip.split(".").reverse().join(".")}.clients.example.net` }], protection: { delete: false }, type: body.type, auto_delete: body.auto_delete ?? false, assignee_type: "unassigned", assignee_id: null }; company.addresses.push(primary_ip);
      return { primary_ip, action: null };
    },
    "/servers": body => {
      unique(company.servers, body.name);
      if (Buffer.byteLength(body.user_data ?? "") > 32_768) refuse(422, "invalid_input", "invalid input in field 'user_data': is too long", { fields: [{ name: "user_data", messages: ["is too long"] }] });
      const server_type = typed(body.server_type), location = place(body.location), here = server_type.locations.find((one: Thing) => one.name === location.name), { enable_ipv4 = true, enable_ipv6 = true, ipv4 } = body.public_net ?? {};
      if (!here?.available) refuse(412, "resource_unavailable", "server type is not available in this location");
      const image = IMAGES.find(one => one.name === body.image && one.architecture === server_type.architecture) ?? refuse(404, "not_found", "image not found");
      for (const key of body.ssh_keys ?? []) if (!company.keys.some(one => one.name === key || one.id === key)) refuse(404, "not_found", `SSH key '${key}' not found`);
      const walls = (body.firewalls ?? []).map((one: Thing) => company.firewalls.find(({ id }) => id === one.firewall) ?? refuse(404, "not_found", "firewall not found"));
      const address = ipv4 ? company.addresses.find(one => one.id === ipv4) ?? refuse(404, "not_found", "primary IP not found") : undefined;
      if (address?.assignee_id) refuse(422, "primary_ip_assigned", "primary IP is already assigned to a server");
      if (address && address.location.name !== location.name) refuse(422, "primary_ip_datacenter_mismatch", "primary IP is in a different location");
      if (!enable_ipv4 || !address || enable_ipv6) refuse(422, "invalid_input", "this made-up company only knows servers with an IPv4 address that was there before");
      const server: Thing = {
        id: ++ids, name: body.name, status: "initializing", created: new Date().toISOString(), private_net: [], server_type, location, image, iso: null, rescue_enabled: false, locked: false, backup_window: null, outgoing_traffic: null, ingoing_traffic: null, included_traffic: null, protection: { delete: false, rebuild: false }, labels: body.labels ?? {}, volumes: [], load_balancers: [], primary_disk_size: server_type.disk, placement_group: null,
        public_net: { ipv4: { id: address!.id, ip: address!.ip, blocked: false, dns_ptr: address!.dns_ptr[0].dns_ptr }, ipv6: null, floating_ips: [], firewalls: walls.map(({ id }: Thing) => ({ id, status: "applied" })) },
      };
      Object.assign(address!, { assignee_id: server.id, assignee_type: "server" }); company.servers.push(server);
      const starts = body.start_after_create ?? true, action = act("create_server", [["server", server]], () => { server.status = starts ? "starting" : "off"; });
      return { server, action, next_actions: starts ? [start(server)] : [], root_password: body.ssh_keys?.length ? null : "YItygq1v3GYjjMomLaKc" };
    },
    "/servers/{id}/actions/change_type": (body, id) => {
      const server = one(company.servers, id), to = typed(body.server_type); free(server);
      if (server.status !== "off") refuse(422, "server_not_stopped", "server must be stopped");
      if (to.disk < server.primary_disk_size || to.storage_type !== server.server_type.storage_type || to.architecture !== server.server_type.architecture) refuse(422, "invalid_server_type", "server type does not fit");
      if (!to.locations.find((at: Thing) => at.name === server.location.name)?.available) refuse(412, "resource_unavailable", "server type is not available in this location");
      const action = act("change_server_type", [["server", server]], () => { Object.assign(server, { server_type: to, status: company.startsAfterChange ? "running" : "off", ...(body.upgrade_disk && { primary_disk_size: to.disk }) }); });
      server.status = "migrating"; return { action };
    },
    "/servers/{id}/actions/poweron": (_body, id) => { const server = one(company.servers, id); free(server); return { action: start(server) }; },
    "/servers/{id}/actions/change_protection": (body, id) => {
      const server = one(company.servers, id); free(server);
      if (body.delete !== body.rebuild) refuse(422, "invalid_input", "delete and rebuild need to have the same value");
      return { action: act("change_protection", [["server", server]], () => { server.protection = body; }) };
    },
    "/primary_ips/{id}/actions/change_protection": (body, id) => {
      const address = one(company.addresses, id); free(address);
      if (address.auto_delete) refuse(422, "invalid_input", "auto_delete is on");
      return { action: act("change_protection", [["primary_ip", address]], () => { address.protection = body; }) };
    },
    "/primary_ips/{id}/actions/change_dns_ptr": (body, id) => {
      const address = one(company.addresses, id); free(address);
      if (body.ip !== address.ip) refuse(422, "invalid_input", "invalid input in field 'ip'", { fields: [{ name: "ip", messages: ["is not that of this address"] }] });
      return { action: act("change_dns_ptr", [["primary_ip", address]], () => { address.dns_ptr = [body]; }) };
    },
  };
  const one = (kind: Thing[], id: number) => kind.find(thing => thing.id === id) ?? refuse(404, "not_found", `resource with ID '${id}' not found`);

  const get = (path: string, query: URLSearchParams): Thing => {
    const [, kind, id] = path.split("/"), kinds: Record<string, Thing[]> = { ssh_keys: company.keys, firewalls: company.firewalls, primary_ips: company.addresses, servers: company.servers, server_types: company.types, images: IMAGES };
    if (path === "/pricing") {
      const each = (net: string, more = {}) => PLACES.map(({ name }) => ({ location: name, price_hourly: money("0.0010"), price_monthly: money(net), ...more })), gb = { price_per_gb_month: money("0.0100") };
      return { pricing: { currency: "EUR", vat_rate: "19.00", primary_ips: [{ type: "ipv4", prices: each("0.5000") }, { type: "ipv6", prices: each("0.0000") }], floating_ips: [], image: gb, volume: gb, server_backup: { percentage: "20.00" }, server_types: company.types.map(({ id, name, prices }) => ({ id, name, prices })), load_balancer_types: [], floating_ip: { price_monthly: money("3.0000") } } };
    }
    if (kind === "actions" && id) return { action: lookAt(Number(id)) };
    if (!kinds[kind]) refuse(404, "not_found", "not found");
    if (id) { const thing = one(kinds[kind], Number(id)); working(thing); return { [kind.replace(/s$/, "")]: thing }; }
    const page = Number(query.get("page") ?? 1), per_page = Math.min(Number(query.get("per_page") ?? 25), 4), wanted = ["name", "fingerprint", "ip", "type", "architecture"].filter(field => query.has(field));
    const found = kinds[kind].filter(thing => wanted.every(field => thing[field] === query.get(field))), last_page = Math.max(1, Math.ceil(found.length / per_page));
    return { [kind]: found.slice((page - 1) * per_page, page * per_page), meta: { pagination: { page, per_page, previous_page: page > 1 ? page - 1 : null, next_page: page < last_page ? page + 1 : null, last_page, total_entries: found.length } } };
  };

  const http = createServer(async (request, response) => {
    let text = ""; for await (const part of request) text += part;
    const method = request.method!, { pathname, searchParams } = new URL(request.url!, "http://company"), path = pathname.replace(/^\/v1/, ""), form = path.replace(/\/\d+(?=\/|$)/, "/{id}"), body: Thing | undefined = text ? JSON.parse(text) : undefined;
    const trouble = company.trouble(method, form);
    let status = method === "GET" ? 200 : 201, answer: Thing;
    if (trouble === "lost before") return void request.socket.destroy();
    try {
      const token = request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      if (token !== TOKENS.full && token !== TOKENS.read) refuse(401, "unauthorized", "unable to authenticate");
      if (trouble && trouble !== "lost after") refuse(trouble.status, trouble.code, trouble.message ?? "something is wrong");
      if (method === "GET") answer = get(path, searchParams);
      else {
        if (token === TOKENS.read) refuse(403, "forbidden", "insufficient permissions for this request");
        if (method !== "POST" || !make[form]) refuse(404, "not_found", "not found");
        const fields = FIELDS[form].split(" ").filter(Boolean), known = fields.map(field => field.replace("*", "")), given = Object.keys(body ?? {}), wrong = [...given.filter(field => !known.includes(field)), ...fields.filter(field => field.endsWith("*") && !given.includes(field.slice(0, -1)))];
        if (wrong.length) refuse(422, "invalid_input", `invalid input in field '${wrong[0]}'`, { fields: wrong.map(name => ({ name, messages: ["is wrong"] })) });
        if (form === "/servers" && !/^[a-z\d]([a-z\d.-]*[a-z\d])?$/i.test(body!.name)) refuse(422, "invalid_input", "invalid input in field 'name'");
        answer = make[form](body ?? {}, Number(path.match(/\d+/)?.[0]));
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      status = error.status; answer = { error: { code: error.code, message: error.message, details: error.details } };
    }
    answer = structuredClone(answer); company.seen.push({ method, path: form, body, status, answer });
    if (trouble === "lost after") return void request.socket.destroy();
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
  });
  await new Promise<void>(done => http.listen(0, "127.0.0.1", done));
  const company: Company = {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/v1`, keys: [], firewalls: [], addresses: [], servers: [], seen: [], trouble: () => undefined, failing: {}, startsAfterChange: false,
    types: [type(1, "cx23", 2, 4, 40), type(2, "cpx22", 2, 4, 80), type(3, "cpx32", 4, 8, 160), type(4, "cpx42", 8, 16, 320, ["fsn1", "nbg1"]), type(5, "cax21", 4, 8, 80, undefined, "arm"), type(6, "ccx13", 2, 8, 80)],
    close: () => new Promise(done => { http.closeAllConnections(); http.close(() => done()); }),
  };
  return company;
}
