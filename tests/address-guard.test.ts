import { randomBytes } from "node:crypto";
import { Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import tls from "node:tls";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { admin, hostedOn, inDays, makeSite, own, reset, stop, workspaceIn } from "./helpers.ts";
import { isPublicAddress, plainAddress } from "../lib/core/public-address.ts";
import type { Site } from "../lib/core/sites.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { asReader, describeAddress, pooled, readAddress, writeAddress } from "../lib/sync/address.ts";
import { checkSource, exploreSource, userOf } from "../lib/sync/check.ts";
import { awaited, explain, openSource, readerLogin, sourceNames, type Reader } from "../lib/sync/connection.ts";
import { isFault } from "../lib/sync/faults.ts";
import { Guard } from "../lib/sync/guard.ts";
import { grantSql, parseMapping } from "../lib/sync/mapping.ts";
import { at, certificate, columns, done, encrypted, failure, front, int16, int32, leave, liar, listen, network, questions, READY, row, say, SELF_SIGNED, signIn, WELCOME } from "./strangers.ts";

const ADDRESS = "postgres://reader:the-password@db.example.com:5432/app", SECRET = "secret-from-a-strange-server";
beforeEach(() => { vi.stubEnv("HOSTED", "true"); vi.stubEnv("SUPPORT_EMAIL", "help@example.com"); });
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await leave(); vi.unstubAllEnvs(); });
afterAll(stop);

const failed = (work: Promise<unknown>) => work.then(() => { throw new Error("This should not have worked."); }, error => error as Error & { code?: string });
/** What a customer reads when this address does not work. */
async function told(address = ADDRESS, ask: (reader: Reader) => Promise<unknown> = async () => {}): Promise<string> {
  let reader: Reader | undefined;
  try { reader = await openSource({ address }); await ask(reader); return "worked"; }
  catch (error) {
    expect(isFault(error), String((error as Error).stack)).toBe(true);
    const text = explain(error, { address });
    expect(text).not.toContain(SECRET); expect(text).not.toContain("the-password");
    return text;
  } finally { await reader?.end(); }
}
const asks = (reader: Reader) => reader.read("select 1");

describe("which addresses are on the internet", () => {
  // From the registries of IANA for IPv4 and IPv6. The first and the last of a range, and their neighbours when those are free.
  const special4 = [["0.0.0.0", "0.255.255.255"], ["10.0.0.0", "10.255.255.255"], ["100.64.0.0", "100.127.255.255"], ["127.0.0.0", "127.255.255.255"], ["169.254.0.0", "169.254.255.255"], ["172.16.0.0", "172.31.255.255"], ["192.0.0.0", "192.0.0.255"], ["192.0.2.0", "192.0.2.255"],
    ["192.31.196.0", "192.31.196.255"], ["192.52.193.0", "192.52.193.255"], ["192.88.99.0", "192.88.99.255"], ["192.168.0.0", "192.168.255.255"], ["192.175.48.0", "192.175.48.255"], ["198.18.0.0", "198.19.255.255"], ["198.51.100.0", "198.51.100.255"], ["203.0.113.0", "203.0.113.255"], ["224.0.0.0", "239.255.255.255"], ["240.0.0.0", "255.255.255.255"]];
  const next = (ip: string, by: number) => { const number = ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0) + by; return number < 0 || number > 0xffffffff ? null : [24, 16, 8, 0].map(bits => Math.floor(number / 2 ** bits) % 256).join("."); };
  test("every special range of IPv4 is refused to its edges, and what lies next to it is not", () => {
    const inside = (ip: string) => special4.some(([from, to]) => { const n = (text: string) => text.split(".").reduce((sum, part) => sum * 256 + Number(part), 0); return n(ip) >= n(from) && n(ip) <= n(to); });
    for (const [from, to] of special4) {
      expect([from, isPublicAddress(from)]).toEqual([from, false]); expect([to, isPublicAddress(to)]).toEqual([to, false]);
      for (const ip of [next(from, -1), next(to, 1)]) if (ip && !inside(ip)) expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
    }
    // Where clouds tell a machine its secrets, and where Azure answers its own machines.
    expect(["169.254.169.254", "168.63.129.16"].filter(isPublicAddress)).toEqual([]);
    expect(["1.1.1.1", "8.8.8.8", "168.63.129.15", "223.255.255.255"].filter(ip => !isPublicAddress(ip))).toEqual([]);
  });
  test("IPv6 is public only where addresses are given out", () => {
    const no = ["::", "::1", "::2", "::ffff:0:1", "64:ff9b:1::1", "100::1", "100:0:0:1::1", "2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:1::1", "2001:2::1", "2001:4:112::1", "2001:10::1", "2001:20::1", "2001:1ff:ffff::1", "2001:db8::1", "2001:db8:ffff:ffff::1", "2002::1", "2002:7f00:1::", "2002:ffff:ffff::1", "2620:4f:8000::1", "3fff::1", "3fff:fff:ffff::1", "4000::1", "5f00::1", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1", "fe80::1%eth0", "2606:4700::1111%eth0"];
    expect(no.filter(isPublicAddress)).toEqual([]);
    expect(["2001:200::1", "2001:4860:4860::8888", "2606:4700:4700::1111", "2620:4f:7fff::1", "2a01:4f8::1", "3ffe:ffff::1"].filter(ip => !isPublicAddress(ip))).toEqual([]);
  });
  test("an IPv4 address inside of an IPv6 address counts as what it is, however it is written", () => {
    const inside = (ip: string) => { const [a, b, c, d] = ip.split(".").map(Number); return [`::ffff:${ip}`, `::FFFF:${ip}`, `0:0:0:0:0:ffff:${ip}`, `::ffff:${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`, `64:ff9b::${ip}`, `0064:ff9b:0::${ip}`]; };
    for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "0.0.0.0"]) expect(inside(ip).filter(isPublicAddress)).toEqual([]);
    expect(inside("8.8.8.8").filter(ip => !isPublicAddress(ip))).toEqual([]);
    expect(new Set(inside("8.8.8.8").map(plainAddress))).toEqual(new Set(["8.8.8.8"]));
    expect(plainAddress("2606:4700:0:0:0:0:0:1")).toBe(plainAddress("2606:4700::1"));
  });
  test("what is no address at all is refused", () => { expect(["", "localhost", "8.8.8", "8.8.8.8 ", "08.8.8.8", "8.8.8.8/32", "2130706433", "[::1]", ":::", "db.example.com"].filter(isPublicAddress)).toEqual([]); });
});

describe("a pasted address", () => {
  const simple = { user: "app", password: "p", host: "db.example.com", port: 5432, database: "shop", sslmode: "require", binding: "prefer" };
  test.each<[string, Partial<ReturnType<typeof readAddress>>]>([
    ["postgres://app:p@db.example.com/shop", {}], ["postgresql://app:p@db.example.com:5432/shop", {}], ["POSTGRES://app:p@DB.Example.COM/shop", {}], ["  postgres://app:p@db.example.com/shop  \n", {}],
    // The ways in which people copy it.
    ["DATABASE_URL=postgres://app:p@db.example.com/shop", {}], ['DATABASE_URL="postgres://app:p@db.example.com/shop"', {}], ["psql 'postgres://app:p@db.example.com/shop?sslmode=require&channel_binding=require'", { binding: "require" }], ["\u201cpostgres://app:p@db.example.com/shop\u201d", {}],
    ["postgres://app:p@db.example.com:/shop", {}], ["postgres://app:p@db.example.com./shop/", {}], ["postgres://app:p@db.example.com", { database: "app" }], ["postgres://app:p@db.example.com/", { database: "app" }],
    ["postgres://app:p%40ss%2F%23@db.example.com/shop", { password: "p@ss/#" }], ["postgres://app:p@ss/w#r?d@db.example.com/shop", { password: "p@ss/w#r?d" }], ["postgres://app:100%@db.example.com/shop", { password: "100%" }], ["postgres://app:a:b@db.example.com/shop", { password: "a:b" }],
    ["postgres://postgres.abcd:p@aws-0-eu-central-1.pooler.example.com:6543/shop?pgbouncer=true", { user: "postgres.abcd", host: "aws-0-eu-central-1.pooler.example.com", port: 6543 }],
    ["postgres://app:p@db.example.com/shop?sslmode=verify-full&application_name=x&connect_timeout=10&schema=public", { sslmode: "verify-full" }], ["postgres://app:p@db.example.com/shop?sslmode=verify-ca", { sslmode: "verify-ca" }], ["postgres://app:p@db.example.com/shop?sslrootcert=system", { sslmode: "verify-full" }],
    // Never in the clear, whatever is asked for.
    ...["disable", "allow", "prefer", "no-verify", "nonsense"].map((mode): [string, object] => [`postgres://app:p@db.example.com/shop?sslmode=${mode}`, { sslmode: "require" }]),
    ["postgres://app:p@db.example.com/shop?options=endpoint%3Dep-cool-name", { options: "endpoint=ep-cool-name" }], ["postgres://app:p@db.example.com/shop?options=project%3Dabc%20-c%20search_path%3Dx", { options: "project=abc" }], ["postgres://app:p@db.example.com/shop?options=-c%20statement_timeout%3D0", {}], ["postgres://app:p@db.example.com/shop?options=endpoint%3Da%2Fb", {}],
    ["postgres://app:p@8.8.8.8:5433/shop", { host: "8.8.8.8", port: 5433 }], ["postgres://app:p@[2606:4700::1111]:5432/shop", { host: "2606:4700::1111" }], ["postgres://app:p@0x08.8.8.8/shop", { host: "8.8.8.8" }], ["postgres://app:p@b\u00fccher.example/shop", { host: "xn--bcher-kva.example" }],
  ])("%s", (text, more) => {
    const address = readAddress(text);
    expect(address).toEqual({ ...simple, ...more });
    expect(readAddress(writeAddress(address))).toEqual(address);
    expect(describeAddress(address)).not.toContain(address.password.length > 3 ? address.password : ":p@");
  });
  test.each([
    ["", /starts with postgres:\/\//], ["db.example.com", /starts with postgres:\/\//], ["mysql://app:p@db.example.com/shop", /starts with postgres:\/\//], ["jdbc:postgresql://db.example.com/shop?user=app&password=p", /user name and a password/], ["postgresql+asyncpg://app:p@db.example.com/shop", /starts with postgres:\/\//], ["xpostgres://app:p@db.example.com/shop", /starts with postgres:\/\//],
    ["postgres://db.example.com/shop", /user name and a password/], ["postgres://app@db.example.com/shop", /user name and a password/], ["postgres://app:@db.example.com/shop", /user name and a password/], ["postgres://:p@db.example.com/shop", /user name and a password/],
    ...["[YOUR-PASSWORD]", "****", "your_password", "<password>", "${DB_PASSWORD}", "\u2022\u2022\u2022\u2022\u2022"].map((password): [string, RegExp] => [`postgres://app:${password}@db.example.com/shop`, /only a placeholder/]),
    ["postgres://app:p@db.example.com:5432,other.example.com:5432/shop", /several hosts/], ["postgres://app:p@%2Fvar%2Frun%2Fpostgresql/shop", /no host name/], ["postgres://app:p@/shop", /no host name/], ["postgres://app:p@/shop?host=/var/run/postgresql", /no host name/],
    ...["host=/var/run", "host=db.example.com", "hostaddr=10.0.0.1", "port=5433", "service=mine"].map((part): [string, RegExp] => [`postgres://app:p@db.example.com/shop?${part}`, /says once more after the question mark/]),
    ...["sslcert=/a.pem", "sslkey=/a.key", "sslrootcert=/ca.pem", "sslcrl=/x", "passfile=/etc/passwd", "sslrootcert=system&sslcert=x"].map((part): [string, RegExp] => [`postgres://app:p@db.example.com/shop?${part}`, /names a file on a computer/]),
    ...["db", "localhost", "postgres.railway.internal", "db.local", "my-db.flycast", "host.docker.internal", "app.svc"].map((host): [string, RegExp] => [`postgres://app:p@${host}/shop`, /only works on one computer or inside one network/]),
    ...[22, 25, 80, 443, 1023, 0].map((port): [string, RegExp] => [`postgres://app:p@db.example.com:${port}/shop`, /cannot be used/]), ["postgres://app:p@db.example.com:65536/shop", /cannot be used/], ["postgres://app:p@db.example.com:99999/shop", /cannot be used/],
    ["postgres://app:p@db.example.com:123456/shop", /not a valid one/], ["postgres://app:p@exa mple.com/shop", /user name and a password|not a valid one|only works on one/], ["postgres://app:p@256.1.1.1/shop", /not a valid one/], ["postgres://app:p@[::1/shop", /not a valid one/], ["postgres://app:p@db.example.com%00.evil.example/shop", /not a valid one/],
    ["postgres://app:p%00x@db.example.com/shop", /a character in it/], ["postgres://app:p@db.example.com/shop%0Ax", /a character in it/], [`postgres://app:p@db.example.com/${"x".repeat(3_000)}`, /too long/],
  ])("%s is refused", (text, reason) => {
    let said = "";
    try { said = `not refused: ${JSON.stringify(readAddress(text))}`; } catch (error) { said = (error as Error).message; }
    expect(said).toMatch(reason);
    expect(said).not.toMatch(/[\u2013\u2014!]/);
  });
  test("an address that nobody can finish reading costs no time", () => {
    const from = performance.now();
    for (const text of ["postgres://", "postgres://" + "a:@".repeat(100_000), "postgres://" + "%41".repeat(600) + ":p@x", " postgres://a:" + "@".repeat(1_990), "postgres".repeat(100_000)]) expect(() => readAddress(text)).toThrow();
    expect(performance.now() - from).toBeLessThan(1_000);
  });
  test("goes on as the user who can only read, also behind a pooler that many share", () => {
    expect(describeAddress(readAddress(asReader(ADDRESS, "n/w")))).toBe("frondsight_reader@db.example.com:5432/app");
    const shared = asReader("postgres://postgres.abcd:p@eu.pooler.example.com:6543/postgres?sslmode=verify-full", "n@w");
    expect(readAddress(shared)).toEqual({ user: "frondsight_reader.abcd", password: "n@w", host: "eu.pooler.example.com", port: 6543, database: "postgres", sslmode: "verify-full", binding: "prefer" });
    // A dot in a name means nothing without a pooler.
    expect(readAddress(asReader("postgres://first.last:p@db.example.com/app", "x")).user).toBe("frondsight_reader");
    expect([["db.example.com", 5432], ["ep-x-pooler.example.com", 5432], ["db.example.com", 6543], ["db.example.com", 6432]].map(([host, port]) => pooled({ host: String(host), port: Number(port) }))).toEqual([false, true, true, true]);
  });
});

describe("the way to a database", () => {
  const answer = Buffer.concat([columns("one"), row("1"), done(), READY]);
  test("leads to the address that was checked, also when the name leads elsewhere a moment later", async () => {
    let times = 0;
    const seen = network({ "db.example.com": () => (times++ ? ["127.0.0.1"] : ["8.8.8.8"]) }, { "8.8.8.8 5432": await liar(answer) });
    const reader = await openSource({ address: ADDRESS });
    expect(await asks(reader)).toEqual([{ one: "1" }]);
    await reader.end();
    expect(seen).toEqual({ asked: ["db.example.com"], opened: ["8.8.8.8 5432"] });
    expect(await told()).toMatch(/leads to a private address/);
    expect(seen.opened).toHaveLength(1);
  });
  test("leads nowhere when one of its addresses is private, or is this server", async () => {
    for (const addresses of [["10.0.0.5"], ["127.0.0.1"], ["::1"], ["169.254.169.254"], ["fd00::5"], ["::ffff:192.168.0.1"], ["8.8.8.8", "10.0.0.5"], ["2606:4700::1111", "::1"], ["not an address"], []]) {
      const seen = network({ "db.example.com": addresses }, {});
      expect([addresses, await told()]).toEqual([addresses, "db.example.com leads to a private address, which cannot be reached from here. Let the database take connections from outside, and use its public address."]);
      expect(seen.opened).toEqual([]);
    }
    vi.stubEnv("OUTGOING_IP", "8.8.4.4");
    const seen = network({ "db.example.com": ["8.8.4.4"] }, {});
    expect(await told()).toMatch(/leads to a private address/);
    expect(await told("postgres://u:p@[::ffff:8.8.4.4]/app")).toMatch(/leads to a private address/);
    for (const host of ["127.0.0.1", "0x7f.1", "2130706433", "[::1]", "[::ffff:7f00:1]", "0.0.0.0", "10.1.1.1"]) expect([host, await told(`postgres://u:p@${host}/app`)]).toEqual([host, expect.stringMatching(/leads to a private address/)]);
    expect(seen.opened).toEqual([]);
  });
  test("tries the next address of a host when one does not answer, IPv4 first", async () => {
    const seen = network({ "db.example.com": ["2606:4700::1111", "8.8.8.8", "8.8.4.4"] }, { "8.8.4.4": await liar(answer) });
    expect(await told()).toBe("worked");
    expect(seen.opened).toEqual(["8.8.8.8 5432", "8.8.4.4 5432"]);
  });
  test("says what is wrong when nobody answers, and who to let through", async () => {
    network({ "db.example.com": ["8.8.8.8"] }, {});
    expect(await told()).toBe("Nothing answers at db.example.com, port 5432. Check both in the address, and that the database takes connections from outside.");
    at(await listen(socket => socket.destroy()));
    expect(await told()).toBe("No answer came from db.example.com, port 5432. Check both in the address, and that the database takes connections from outside. If only some addresses may connect to it, write to help@example.com for the one to let through.");
    vi.stubEnv("OUTGOING_IP", "203.0.113.7");
    expect(await told()).toMatch(/If only some addresses may connect to it, let 203\.0\.113\.7 through\.$/);
  });
  test("asks the real names of the internet, and says so when one is not there", async () => {
    // Nobody ever answers for this ending, with or without the internet.
    expect(await told("postgres://u:p@no-such-host.invalid/app")).toMatch(/^The host no-such-host\.invalid (was not found\. Check its name|could not be looked up right now)/);
  });
  test("needs nothing but what is in the address, whatever is set for this server", async () => {
    for (const [name, value] of Object.entries({ PGHOST: "10.0.0.1", PGPORT: "1", PGUSER: "root", PGPASSWORD: "x", PGDATABASE: "own", PGOPTIONS: "-c role=owner", PGAPPNAME: "own", PGSSLMODE: "disable", PGSSLNEGOTIATION: "direct", PGREPLICATION: "true", PGCLIENT_ENCODING: "latin1", PGCONNECT_TIMEOUT: "1" })) vi.stubEnv(name, value);
    const starts: unknown[] = [];
    const port = await encrypted(line => questions(line, (question, startup) => { if (question === "startup") { starts.push(startup); line.write(WELCOME); } else if (question.startsWith("Q")) line.write(Buffer.concat([done("BEGIN"), done("SET"), READY])); }));
    at(port);
    for (const address of [ADDRESS, "postgres://u:p@db.example.com?options=endpoint%3Dep-x"]) { const reader = await openSource({ address }); await reader.look(async () => {}); await reader.end(); }
    expect(starts).toEqual([{ user: "reader", database: "app", application_name: "frondsight", client_encoding: "UTF8" }, { user: "u", database: "u", application_name: "frondsight", client_encoding: "UTF8", options: "endpoint=ep-x" }]);
  });
});

describe("encryption", () => {
  const answer = Buffer.concat([columns("one"), row("1"), done(), READY]);
  test("nothing is sent before it, and nothing goes on without it", async () => {
    const heard: Buffer[] = [];
    at(await listen(socket => socket.on("data", data => { heard.push(data as Buffer); socket.write("N"); })));
    expect(await told()).toBe("The database does not offer an encrypted connection, and nothing is read without one. Turn on SSL in the database, or use an address of your provider that offers it.");
    expect(Buffer.concat(heard).toString("hex")).toBe("0000000804d2162f");
  });
  test("what answers is no Postgres, or already says more than it may", async () => {
    // Bytes behind the yes would come from somebody in between, before anything is encrypted.
    for (const words of ["HTTP/1.1 400 Bad Request\r\n\r\n", "SSH-2.0-OpenSSH_9.6\r\n", failure("08P01", SECRET), Buffer.concat([Buffer.from("S"), WELCOME]), "Nope"].map(words => Buffer.from(words as string))) {
      at(await listen(socket => socket.once("data", () => socket.write(words))));
      expect(await told()).toBe("What answers at db.example.com, port 5432, does not speak like Postgres. Check the address, above all the port.");
    }
    // Not random ones: one time in a thousand they would look like the beginning of a long record, and the rest of it would be waited for.
    at(await listen(socket => socket.once("data", () => { socket.write("S"); socket.once("data", () => socket.write(Buffer.alloc(500, 0x99))); })));
    expect(await told()).toMatch(/^No encrypted connection came about/);
  });
  test("any certificate will do, unless the address asks for more", async () => {
    const authority = certificate(["Some authority"], { authority: true }), signed = certificate(["db.example.com", "8.8.8.8"], { by: authority }), elsewhere = certificate(["other.example.com"], { by: authority });
    for (const one of [SELF_SIGNED, certificate(["db.example.com"], { days: -1 }), certificate(["other.example.com"]), signed]) {
      at(await liar(answer, { certificate: one }));
      expect(await told()).toBe("worked");
      expect(await told(`${ADDRESS}?sslmode=verify-full`)).toBe("The certificate of the database could not be confirmed for db.example.com, and the address asks for that with sslmode=verify-full. With sslmode=require the connection is encrypted, and the certificate is not checked.");
      expect(await told(`${ADDRESS}?sslmode=verify-ca`)).toMatch(/^The certificate of the database could not be confirmed/);
    }
    // Only newer versions of Node can be told to trust one more authority while they run.
    if (!("setDefaultCACertificates" in tls)) return;
    const before = tls.getCACertificates("default");
    try {
      tls.setDefaultCACertificates([...before, authority.cert]);
      at(await liar(answer, { certificate: signed }));
      expect(await told(`${ADDRESS}?sslmode=verify-full`)).toBe("worked");
      expect(await told("postgres://u:p@8.8.8.8/app?sslmode=verify-full")).toBe("worked");
      at(await liar(answer, { certificate: elsewhere }));
      expect(await told(`${ADDRESS}?sslmode=verify-full`)).toMatch(/could not be confirmed/);
      expect(await told(`${ADDRESS}?sslmode=verify-ca`)).toBe("worked");
      at(await liar(answer, { certificate: certificate(["db.example.com"], { by: authority, days: -1 }) }));
      expect(await told(`${ADDRESS}?sslmode=verify-ca`)).toMatch(/could not be confirmed/);
    } finally { tls.setDefaultCACertificates(before); }
  });
  test("a password can be asked for in every way, unless the address wants it tied to this connection", async () => {
    const welcome = Buffer.concat([signIn(0), READY]), way = (step: number, ...rest: Buffer[]) => encrypted(line => { let asked = false; questions(line, question => { if (question === "startup") line.write(signIn(step, ...rest)); else if (question.startsWith("p") && !asked) { asked = true; line.write(welcome); } }); });
    for (const [step, ...rest] of [[3], [5, randomBytes(4)]] as [number, ...Buffer[]][]) {
      at(await way(step, ...rest));
      expect(await told()).toBe("worked");
      expect(await told(`${ADDRESS}?channel_binding=require`)).toBe("The address asks for channel_binding=require, and the database does not offer that. Take it out of the address, or write channel_binding=prefer.");
    }
    at(await liar(answer));
    expect(await told(`${ADDRESS}?channel_binding=require`)).toMatch(/channel_binding=require/);
    at(await liar(answer, { welcome: signIn(10, "SCRAM-SHA-256\0\0") }));
    expect(await told(`${ADDRESS}?channel_binding=require`)).toMatch(/channel_binding=require/);
  });
});

describe("a server that lies", () => {
  const STRANGE = "What answers at db.example.com, port 5432, does not speak like Postgres. Check the address, above all the port.", MUCH = "The database sent more at once than is read here. Leave out columns that hold long texts.";
  const scram = signIn(10, "SCRAM-SHA-256\0\0");
  test.each<[string, Buffer, string | RegExp]>([
    ["nothing after yes", failure("28000", `no pg_hba.conf entry for host ${SECRET}`), "The database does not let reader in from here. Allow it in pg_hba.conf or at your provider."],
    ["a rule that keeps it out", failure("28000", `pg_hba.conf rejects connection for host ${SECRET}`), "The database does not let reader in from here. Allow it in pg_hba.conf or at your provider."],
    ["a wrong password", failure("28P01", `password authentication failed for user "${SECRET}"`), "The user name or the password is wrong."],
    ["another database", failure("3D000", SECRET), "There is no database called app. Check the end of the address."],
    ["too many", failure("53300", SECRET), /^The database has no free connections right now/],
    ["a pooler with other customers", failure("XX000", `Tenant or user not found ${SECRET}`), /^The connection pooler does not know this user/], ["the same in other words", failure("XX000", `(ENOTFOUND) tenant/user ${SECRET} not found`), /^The connection pooler does not know this user/],
    // PgBouncer has one code for everything, so only its words tell.
    ["a wrong password behind a pooler", failure("08P01", "SASL authentication failed"), "The user name or the password is wrong."], ["another database behind a pooler", failure("08P01", `no such database: ${SECRET}`), "There is no database called app. Check the end of the address."],
    ["a pooler that is full", failure("08P01", `no more connections allowed (max_client_conn) ${SECRET}`), /^The database has no free connections right now/], ["the pooler of Supabase when it is full", failure("XX000", `(EMAXCONN) max client connections reached, limit: ${SECRET}`), /^The database has no free connections right now/], ["a list of who may come", failure("XX000", `Address not in tenant allow_list: ${SECRET}`), /^The database does not let reader in from here/],
    ["an error that nobody knows", failure("XX000", SECRET, `D${SECRET}`, `H${SECRET}`), "The database answered with the error XX000. Its own log says more about it."],
    ["an error with a code that is none", failure(SECRET, SECRET), "The database answered with the error XX000. Its own log says more about it."],
    ["an error without an end", say("E", "SERROR"), STRANGE], ["an error that is empty", say("E"), /XX000/], ["an error without a last zero", say("E", "SERROR\0C28P01\0Mx\0"), "The user name or the password is wrong."],
    ["ready before the way in", READY, STRANGE], ["rows before the way in", Buffer.concat([columns("a"), row("1")]), STRANGE],
    ["a way in that nobody has", signIn(99), STRANGE], ["Kerberos", signIn(7), /^The database asks for a way to sign in that does not work from here/], ["a ticket", signIn(9), /^The database asks for a way to sign in/], ["a way in without a number", say("R", "ab"), STRANGE],
    ["salt that is too short", signIn(5, "ab"), STRANGE], ["ways in without an end", signIn(10, "SCRAM-SHA-256"), STRANGE], ["ways in that nobody knows", signIn(10, "OTHER\0\0"), /^The database asks for a way to sign in/], ["no way in", signIn(10, "\0\0"), /^The database asks for a way to sign in/],
    ["the way in without its proof", Buffer.concat([scram, signIn(0), READY]), STRANGE], ["the second step first", signIn(11, "r=1,s=1,i=1"), STRANGE], ["the last step first", signIn(12, "v=1"), STRANGE], ["the same step twice", Buffer.concat([scram, scram]), STRANGE],
    ["a second step that says nothing", Buffer.concat([scram, signIn(11, "hello")]), STRANGE], ["a message that is shorter than its head", Buffer.from("R\0\0\0\x03"), STRANGE], ["a message of two gigabytes", Buffer.concat([Buffer.from("N"), int32(2_000_000_000)]), STRANGE], ["a message that no protocol knows", say("?", "x"), STRANGE], ["a function call", say("V", int32(-1)), STRANGE],
  ])("while signing in: %s", async (_, words, expected) => {
    at(await liar(READY, { welcome: words }));
    const text = await told();
    if (typeof expected === "string") expect(text).toBe(expected); else expect(text).toMatch(expected);
  });
  test("a password that takes a thousand years to prove is not worked on", async () => {
    // The driver answers with a number of its own, and the server has to begin with it.
    const port = await encrypted(line => questions(line, question => { if (question === "startup") line.write(scram); else if (question.startsWith("p")) line.write(signIn(11, `r=${/r=([^,]+)/.exec(question)![1]}x,s=${Buffer.from("salt").toString("base64")},i=2000000000`)); }));
    at(port);
    const from = performance.now();
    expect(await told()).toBe(STRANGE);
    expect(performance.now() - from).toBeLessThan(1_500);
  });

  const cell = (length: number, body: string | Buffer = "") => [int32(length), body];
  test.each<[string, Buffer, string | RegExp]>([
    ["rows that nobody announced", row("1"), STRANGE], ["fewer values than columns", Buffer.concat([columns("a", "b"), row("1")]), STRANGE], ["more values than columns", Buffer.concat([columns("a"), row("1", "2")]), STRANGE],
    ["a value that is longer than its row", Buffer.concat([columns("a"), say("D", int16(1), ...cell(50, "ab"))]), STRANGE], ["a value of a negative length", Buffer.concat([columns("a"), say("D", int16(1), ...cell(-2, "ab"))]), STRANGE], ["a row with something behind it", Buffer.concat([columns("a"), say("D", int16(1), ...cell(1, "abc"))]), STRANGE], ["a row that ends in a length", Buffer.concat([columns("a"), say("D", int16(1), "\0\0")]), STRANGE],
    ["less than no values", Buffer.concat([columns("a"), say("D", int16(-1))]), STRANGE], ["an empty row message", Buffer.concat([columns("a"), say("D")]), STRANGE], ["a zero in a text", Buffer.concat([columns("a"), row("a\0b")]), STRANGE],
    ["less than no columns", say("T", int16(-1)), STRANGE], ["a column without an end", say("T", int16(1), "name"), STRANGE], ["a column without its type", say("T", int16(1), "name\0ab"), STRANGE], ["columns twice", Buffer.concat([columns("a"), columns("a")]), STRANGE], ["more columns than there can be", columns(...Array(1_665).fill("a")), STRANGE],
    ["numbers as bytes", say("T", int16(1), "a\0", Buffer.alloc(16), int16(1)), STRANGE], ["an end without an end", Buffer.concat([columns("a"), say("C", "SELECT 1")]), STRANGE], ["an end that never ends", Buffer.concat([columns("a"), done("S".repeat(300))]), STRANGE], ["signing in once more", signIn(0), STRANGE], ["a file to fill", say("G", "\0", int16(0)), STRANGE], ["a file to read", say("H", "\0", int16(0)), STRANGE],
    ["a value of a hundred kilobytes", Buffer.concat([columns("a"), row("x".repeat(100_000))]), MUCH], ["a row of a hundred megabytes", Buffer.concat([columns("a"), Buffer.from("D"), int32(100_000_000)]), MUCH],
    ["an error with a secret", failure("22P02", SECRET, `W${SECRET}`), "The database answered with the error 22P02. Its own log says more about it."], ["a right that is missing", failure("42501", SECRET), "reader is not allowed to read this. Run the SQL from the preview in your database once more."],
  ])("as the answer to a question: %s", async (_, words, expected) => {
    at(await liar(Buffer.concat([words, READY])));
    const text = await told(ADDRESS, asks);
    if (typeof expected === "string") expect(text).toBe(expected); else expect(text).toMatch(expected);
  });

  /** Sends the same again and again, as fast as it is taken. */
  const endless = (chunk: Buffer) => (line: TLSSocket) => { const more = () => { while (!line.destroyed && line.write(chunk)); }; line.on("drain", more); more(); };
  test.each<[string, () => Promise<number>, string, number]>([
    ["rows", () => liar(line => { line.write(columns("a")); endless(Buffer.concat(Array<Buffer>(500).fill(row("x".repeat(100)))))(line); }), MUCH, 33_000_000],
    ["rows with nothing in them", () => liar(line => { line.write(columns()); endless(Buffer.concat(Array<Buffer>(5_000).fill(row())))(line); }), MUCH, 5_000_000],
    ["one row, a little at a time", () => liar(line => { line.write(Buffer.concat([columns("a"), Buffer.from("D"), int32(31_000_000)])); endless(Buffer.alloc(50_000, "x"))(line); }), STRANGE, 33_000_000],
    ["notices", () => liar(line => endless(Buffer.concat(Array<Buffer>(1_000).fill(say("N", "SNOTICE\0\0"))))(line)), MUCH, 2_000_000],
    ["ends", () => liar(line => { line.write(columns("a")); endless(Buffer.concat(Array<Buffer>(1_000).fill(done())))(line); }), MUCH, 2_000_000],
    ["notices before the way in", () => encrypted(endless(say("N", "x".repeat(1_000)))), STRANGE, 3_000_000],
    ["half a message before the way in", () => encrypted(line => { line.write(Buffer.concat([Buffer.from("E"), int32(1_900_000)])); endless(Buffer.alloc(20_000, "x"))(line); }), STRANGE, 3_000_000],
  ])("without an end: %s", async (_, serve, expected, most) => {
    at(await serve());
    const sent: number[] = [], end = Guard.prototype._destroy;
    const spy = vi.spyOn(Guard.prototype, "_destroy").mockImplementation(function (this: Guard, ...args) { sent.push(this.received); return end.apply(this, args); });
    try { expect(await told(ADDRESS, asks)).toBe(expected); expect(sent.length).toBeGreaterThan(0); expect(Math.max(...sent)).toBeLessThan(most * 1.1); } finally { spy.mockRestore(); }
  });
  test("what is only wrapping counts as well", async () => {
    vi.useFakeTimers();
    const socket = { bytesRead: 0, destroy() {} }, guard = new Guard(new Duplex({ read() {}, write(_a, _b, next) { next(); } }) as never, socket as never, "prefer"), ended = new Promise<Error>(done => guard.on("error", done));
    socket.bytesRead = 3_900_000; vi.advanceTimersByTime(1_000); expect(guard.destroyed).toBe(false);
    socket.bytesRead = 4_100_000; vi.advanceTimersByTime(1_000); expect(guard.destroyed).toBe(true);
    expect(isFault(await ended)).toBe(true);
  });

  /** Waits for real, and lets the time of the timers pass. */
  const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms), quick = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  test("that stays silent is left after a while, wherever it does so", async () => {
    let heard = Promise.withResolvers<void>();
    const open = () => { heard = Promise.withResolvers(); return failed(openSource({ address: ADDRESS })); };
    quick();
    // It takes the call and says nothing.
    at(await listen(socket => socket.once("data", () => heard.resolve())));
    let waiting = open(); await heard.promise; await passes(12_000);
    expect((await waiting).code).toBe("silent");
    // It says yes, and nothing more.
    at(await listen(socket => socket.once("data", () => { socket.write("S"); socket.once("data", () => heard.resolve()); })));
    waiting = open(); await heard.promise; await passes(12_000);
    expect((await waiting).code).toBe("silent");
    // It never lets us in.
    at(await encrypted(line => questions(line, () => heard.resolve())));
    waiting = open(); await heard.promise; await passes(10_000);
    expect((await waiting).code).toBe("silent");
  });
  test("that never answers a question is left at the end of its time, and not asked again", async () => {
    let heard = Promise.withResolvers<void>();
    const lines: TLSSocket[] = [];
    at(await liar((line, question) => { if (!question.includes("$1::text")) return; lines.push(line); heard.resolve(); }));
    const reader = await openSource({ address: ADDRESS }, 20_000);
    quick();
    const waiting = failed(reader.read("select $1::text", ["x"]));
    await heard.promise; await passes(24_000);
    let over = false; void waiting.then(() => { over = true; });
    await passes(500); expect(over).toBe(false);
    await passes(1_000);
    expect((await waiting).code).toBe("late");
    vi.useRealTimers();
    const from = performance.now();
    expect((await failed(reader.read("select 1"))).code).toBe("late");
    await reader.end();
    expect(performance.now() - from).toBeLessThan(500);
    await vi.waitFor(() => expect(lines[0].destroyed).toBe(true));
  });
  test("gets so much time for all questions together", async () => {
    const heard = Promise.withResolvers<void>();
    at(await liar((line, question) => { if (question.startsWith("Qselect 1")) line.write(Buffer.concat([columns("a"), row("1"), done(), READY])); else heard.resolve(); }));
    quick();
    const reader = await openSource({ address: ADDRESS }, 20_000, Date.now() + 30_000);
    await reader.read("select 1");
    vi.setSystemTime(Date.now() + 25_000);
    const waiting = failed(reader.read("select 2"));
    await heard.promise; await passes(5_100);
    expect((await waiting).code).toBe("late");
    vi.useRealTimers();
    await reader.end();
  });
  test("that hangs up in the middle is said to have done so, and nothing goes on", async () => {
    at(await liar(line => { line.write(Buffer.concat([columns("a"), row("1")])); line.end(); }));
    expect(await told(ADDRESS, asks)).toMatch(/^The database broke off the connection/);
    at(await liar(line => line.destroy()));
    expect(await told(ADDRESS, asks)).toMatch(/^The database broke off the connection/);
    // Between two questions, while nobody waits for anything.
    const lines: TLSSocket[] = [];
    at(await liar(line => { lines.push(line); line.write(Buffer.concat([columns("a"), row("1"), done(), READY])); }));
    const reader = await openSource({ address: ADDRESS });
    await asks(reader); lines[0].destroy();
    await vi.waitFor(async () => expect((await failed(asks(reader))).code).toMatch(/^(cut|silent)$/));
    await reader.end();
  });
  test("that never hangs up is left after two seconds", async () => {
    // It holds the line open from its side, whatever comes.
    at(await listen(socket => { socket.once("data", () => { const line = new tls.TLSSocket(socket, { isServer: true, allowHalfOpen: true, secureContext: tls.createSecureContext({ cert: SELF_SIGNED.cert, key: SELF_SIGNED.key }) } as tls.TLSSocketOptions); line.on("error", () => {}); questions(line, question => { if (question === "startup") line.write(WELCOME); }); socket.write("S"); }); }));
    const reader = await openSource({ address: ADDRESS }), from = performance.now();
    await reader.end();
    expect(performance.now() - from).toBeLessThan(3_000);
  });
  test("breaks one question, and the next one works when the database only said no", async () => {
    at(await liar((line, question) => line.write(question.includes("wrong") ? Buffer.concat([failure("42P01", SECRET), READY]) : Buffer.concat([columns("a"), row("1"), done(), READY]))));
    const reader = await openSource({ address: ADDRESS });
    expect((await failed(reader.read("wrong"))).code).toBe("42P01");
    expect(await reader.read("right")).toEqual([{ a: "1" }]);
    await reader.end();
  });
});

describe("a real database behind it", () => {
  const url = () => { const { username, password, pathname } = new URL(process.env.TEST_DATABASE_URL!); return `postgres://${username}:${password}@db.example.com:5432${pathname}`; };
  test("answers as it always does, with every letter where it belongs", async () => {
    at(await front());
    const reader = await openSource({ address: url() }), long = "å€😀".repeat(5_000);
    expect(await reader.read("select $1::text as a, null::text as b, ''::text as c, array[1,2]::text as d, 7 as e, true as f", [long])).toEqual([{ a: long, b: null, c: "", d: "{1,2}", e: "7", f: "t" }]);
    expect((await reader.read<{ n: string }>("select n::text from generate_series(1, 20000) n")).reduce((sum, row) => sum + Number(row.n), 0)).toBe(200_010_000);
    expect(await reader.look(async read => [await read("select 1 as a"), await read("select 2 as a where false"), await read("select 3 as a")])).toEqual([[{ a: "1" }], [], [{ a: "3" }]]);
    expect((await failed(reader.read("create table frondsight_never (a int)"))).code).toBe("25006");
    expect((await failed(reader.read("select pg_sleep(0.01), * from nothing_there"))).code).toBe("42P01");
    expect(reader.low()).toBe(false);
    await reader.end();
  });
  test("stops a question that takes too long, and goes on with the next", async () => {
    at(await front());
    const reader = await openSource({ address: url() }, 100);
    expect((await failed(reader.read("select pg_sleep(20)"))).code).toBe("57014");
    expect(await reader.read("select 1 as a")).toEqual([{ a: "1" }]);
    await reader.end();
  });
});

describe("looking at the database of a customer, and testing it", () => {
  const ROLE = own("test_looks"), SHOP = "shop_of_a_customer", PASSWORD = "a-password-of-the-test";
  const mapping = parseMapping({ accounts: [{ name: "orgs", table: `${SHOP}.orgs`, id: "id", cursor: "created_at", account: "id", created_at: "created_at", props: { plan: "plan" } }], events: [{ name: "orders", table: `${SHOP}.orders`, id: "id", cursor: "created_at", event: "order_placed", time: "created_at", account: "org_id", props: { note: "note" } }] });
  const as = (user: string, password: string) => `postgres://${user}:${password}@db.example.com:5432${new URL(process.env.TEST_DATABASE_URL!).pathname}`;
  const { username, password } = new URL(process.env.TEST_DATABASE_URL!), OWNER = as(username, password), READER = as(ROLE, PASSWORD);
  let site: Site, port: number, back: () => void;

  beforeAll(async () => {
    await admin(`drop schema if exists ${SHOP} cascade; create schema ${SHOP};
      create table ${SHOP}.orgs (id text primary key, plan text, created_at timestamptz);
      create table ${SHOP}.orders (id int primary key, org_id text, note text, created_at timestamptz);
      create table ${SHOP}.wide_open (id int); grant insert, update on ${SHOP}.wide_open to public;
      insert into ${SHOP}.orgs values ('o1', 'pro', now() - interval '2 days');
      insert into ${SHOP}.orders values (1, 'o1', repeat('long ', 200000), now() - interval '1 day');
      do $$ begin if exists (select 1 from pg_roles where rolname = '${ROLE}') then execute 'drop owned by ${ROLE}'; else create role ${ROLE} login; end if; end $$; alter role ${ROLE} password '${PASSWORD}';`);
  });
  afterAll(() => admin(`drop schema ${SHOP} cascade; drop owned by ${ROLE}; drop role ${ROLE}`));
  beforeEach(async () => {
    vi.unstubAllEnvs(); back = hostedOn({ OUTGOING_IP: "203.0.113.7" });
    await reset(); site = await makeSite(); port = await front(); at(port);
    await admin(`drop owned by ${ROLE}; grant usage on schema ${SHOP} to ${ROLE}; grant select on ${SHOP}.orgs, ${SHOP}.orders to ${ROLE}`);
  });
  afterEach(() => back());

  test("shows its tables, and what the newest row becomes, without the rest of a long text", async () => {
    const { tables } = await exploreSource({ address: OWNER }, site);
    expect(tables.find(table => table.name === `${SHOP}.orders`)).toMatchObject({ key: ["id"], columns: [{ name: "id", type: "integer", allowed: true }, { name: "org_id" }, { name: "note" }, { name: "created_at" }] });
    const check = await checkSource({ address: READER }, mapping, site);
    expect(check).toMatchObject({ ok: true, problems: [], user: ROLE, mighty: false, counts: [{ stream: "orgs", rows: 1 }, { stream: "orders", rows: 1 }], examples: [{ stream: "orgs" }, { stream: "orders", row: { name: "order_placed", account: "o1" } }] });
    expect(JSON.stringify(check).length).toBeLessThan(3_000);
  });
  test("says who could change something, and leaves out what is not theirs to say", async () => {
    const who = async () => { const { mighty, warnings } = await checkSource({ address: READER }, mapping, site); return { mighty, open: warnings.some(text => text.includes("wide_open")) }; };
    expect(await userOf({ address: OWNER }, site)).toMatchObject({ user: username, mighty: true });
    // Everybody may write there, so it says nothing about this user. It is worth a word all the same.
    expect(await who()).toEqual({ mighty: false, open: true });
    for (const [give, take] of [
      [`grant update (plan) on ${SHOP}.orgs to ${ROLE}`, `revoke update (plan) on ${SHOP}.orgs from ${ROLE}`],
      [`grant truncate on ${SHOP}.orders to ${ROLE}`, `revoke truncate on ${SHOP}.orders from ${ROLE}`],
      [`alter table ${SHOP}.orders owner to ${ROLE}`, `alter table ${SHOP}.orders owner to ${username}; grant select on ${SHOP}.orders to ${ROLE}`],
      [`alter role ${ROLE} createrole`, `alter role ${ROLE} nocreaterole`],
      // Whoever owns a table can give the right to themselves again, and a view can lead into a table.
      [`alter table ${SHOP}.orders owner to ${ROLE}; revoke all on ${SHOP}.orders from ${ROLE}; grant select on ${SHOP}.orders to ${ROLE}`, `alter table ${SHOP}.orders owner to ${username}; grant select on ${SHOP}.orders to ${ROLE}`],
      [`create view ${SHOP}.names as select id from ${SHOP}.orgs; grant insert on ${SHOP}.names to ${ROLE}`, `drop view ${SHOP}.names`],
    ]) { await admin(give); const said = await who(); await admin(take); expect([give, said.mighty]).toEqual([give, true]); }
    expect((await who()).mighty).toBe(false);
    // One column that everybody may change is like a table that everybody may change.
    await admin(`grant update (plan) on ${SHOP}.orgs to public`); const { mighty, warnings } = await checkSource({ address: READER }, mapping, site); await admin(`revoke update (plan) on ${SHOP}.orgs from public`);
    expect([mighty, warnings.some(text => text.startsWith("Everybody who can sign in to this database may change rows in") && text.includes(`${SHOP}.orgs`))]).toEqual([false, true]);
    // An extension brings this along, or the user cannot even enter the schema.
    await admin(`create table ${SHOP}.brought (id int); grant delete on ${SHOP}.brought to ${ROLE}; alter extension plpgsql add table ${SHOP}.brought; create schema if not exists ${SHOP}_shut; create table ${SHOP}_shut.away (id int); grant insert on ${SHOP}_shut.away to ${ROLE}`);
    const said = await who();
    await admin(`alter extension plpgsql drop table ${SHOP}.brought; drop table ${SHOP}.brought; drop schema ${SHOP}_shut cascade`);
    expect(said.mighty).toBe(false);
  });
  test("tells what is missing, and the SQL for it names nobody but the user it makes", async () => {
    await admin(`revoke select on ${SHOP}.orders from ${ROLE}`);
    const check = await checkSource({ address: READER }, mapping, site);
    expect(check).toMatchObject({ ok: false, denied: true, user: ROLE }); expect(check.problems[0]).toMatch(/no right to read/);
    expect(grantSql(mapping)).not.toContain(ROLE);
    expect(readerLogin({ address: READER })).toBe("frondsight_reader");
    expect(readerLogin({ address: "postgres://postgres.abcd:x@aws-0-eu.pooler.example.com:6543/postgres" })).toBe("frondsight_reader.abcd");
    expect((await checkSource({ address: as(ROLE, "wrong") }, mapping, site)).problems).toEqual(["The user name or the password is wrong."]);
  });
  test("takes an address only where addresses are kept, and a setting only where those belong to the reader", async () => {
    vi.stubEnv("SOURCE_OTHER_URL", process.env.TEST_DATABASE_URL);
    for (const ask of [() => exploreSource("SOURCE_OTHER_URL", site), () => checkSource({ env: "SOURCE_OTHER_URL" }, mapping, site), () => userOf({ env: "SOURCE_OTHER_URL" }, site)]) expect((await failed(ask())).message).toBe("Paste the address of your database.");
    expect(sourceNames()).toEqual([]);
    back();
    expect(sourceNames()).toContain("SOURCE_OTHER_URL");
    for (const ask of [() => exploreSource({ address: OWNER }, site), () => checkSource({ address: OWNER }, mapping, site)]) expect((await failed(ask())).message).toMatch(/^Put the address of the database into .env/);
    expect((await exploreSource("SOURCE_OTHER_URL")).tables.length).toBeGreaterThan(1);
  });
  test("knocks nowhere for a workspace that takes nothing in, without a site, or for an address that cannot be right", async () => {
    const seen = at(port), look = (site?: Site, address = OWNER) => failed(exploreSource({ address }, site));
    expect((await look()).message).toMatch(/only opened for one of their sites/);
    expect((await look(site, "mysql://a:b@db.example.com/x")).message).toMatch(/postgres/);
    const over = await makeSite("s2", { workspace_id: await workspaceIn("ended", { ended_at: inDays(-20) }) }), banned = await makeSite("s3", { workspace_id: await workspaceIn("suspended") });
    expect((await look(over)).message).toBe("The trial of this workspace has ended, so nothing is taken in any more. An admin can choose a plan.");
    expect((await look(banned)).message).toMatch(/^This workspace is suspended, so nothing is taken in\./);
    expect(seen).toEqual({ asked: [], opened: [] });
  });
  test("lets one workspace look so many times a minute, whichever of its sites it is for, and others all the same", async () => {
    const seen = at(port), second = await makeSite("s2", { workspace_id: site.workspace_id }), other = await makeSite("s3");
    for (let i = 0; i < 20; i++) expect(limits.connect.allow(site.workspace_id)).toBe(true);
    expect((await failed(exploreSource({ address: READER }, second))).message).toBe("Too many tries. Wait a minute and try again.");
    expect(seen.opened).toEqual([]);
    expect((await exploreSource({ address: READER }, other)).tables.map(table => table.name)).toContain(`${SHOP}.orgs`);
  });
  test("lets nobody wait behind a long line, and holds nothing up once it is gone", async () => {
    const answers = Promise.allSettled(Array.from({ length: 6 }, () => exploreSource({ address: READER }, site)));
    await vi.waitFor(() => expect(awaited(site)).toBe(true));
    // One looks, three wait, and the rest hears it at once. Which of them comes to the line first is chance.
    expect((await answers).map(answer => (answer.status === "rejected" ? (answer.reason as Error).message : "looked")).sort()).toEqual([...Array(2).fill("There is a lot going on right now. Try again in a few seconds."), ...Array(4).fill("looked")]);
    expect(awaited(site)).toBe(false);
  });
  test("believes nothing that a catalog says about itself", async () => {
    for (const list of ["{", "7", "[1]", '[["a"]]', '{"length":1}']) {
      at(await liar((line, question) => {
        const answer = (names: string[], ...rows: (string | null)[][]) => line.write(Buffer.concat([columns(...names), ...rows.map(values => row(...values)), done(), READY]));
        if (question.includes("pg_index")) answer(["oid", "main", "single", "columns"], ["1", "true", "true", list]);
        else if (question.includes("row_security_active")) answer(["oid", "name", "view", "rows", "guarded", "policy"], ["1", "public.t", "false", "1", "false", "true"]);
        else if (question.includes("has_column_privilege")) answer(["oid", "name", "type", "allowed", "empty", "labels"], ["1", "id", "text", "true", "false", null]);
        else answer(["a"]);
      }));
      expect([list, (await failed(exploreSource({ address: OWNER }, site))).message]).toEqual([list, expect.stringMatching(/does not speak like Postgres/)]);
    }
  });
});
