import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { signed, tryStorage, type How, type Storage } from "../lib/launch/storage.ts";
import { openStorage, type MadeUpStorage } from "./bucket.ts";

let made: MadeUpStorage;
beforeEach(async () => { made = await openStorage(); });
afterEach(() => made.close());
const given = (over: Partial<Storage> = {}): Storage => ({ endpoint: made.endpoint, region: "eu-1", bucket: "backups", key: "key-of-acme", secret: "secret/of+acme=", folder: "frondsight", style: "path", ...over });
async function look(over: Partial<Storage> = {}, how: How = {}) {
  const settings = given(over), found = await tryStorage(settings, { ca: made.ca, lookup: made.lookup, ...how }), said = found.text.join("\n");
  // Whatever the storage repeats, neither of the two comes out.
  expect(said).not.toContain(settings.secret); expect(said).not.toContain(settings.key);
  return { ...found, said };
}
const left = () => [...made.buckets.backups.files.keys()];

it("signs a request as Amazon shows it", () => {
  // From "Authenticating Requests: Using the Authorization Header", in two pieces, because it looks like a real one.
  const example: Storage = { endpoint: "s3.amazonaws.com", region: "us-east-1", bucket: "examplebucket", key: "AKIAIOSF" + "ODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG" + "/bPxRfiCYEXAMPLEKEY", folder: "", style: "host" }, at = new Date("2013-05-24T00:00:00Z");
  expect(signed(example, { query: { lifecycle: "" } }, at)).toMatchObject({ host: "examplebucket.s3.amazonaws.com", path: "/?lifecycle=", headers: { authorization: expect.stringMatching(/Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/) } });
  expect(signed(example, { query: { prefix: "J", "max-keys": "2" } }, at).headers.authorization).toMatch(/Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
});

describe("a storage that is in order", () => {
  it("is written, read, listed and cleared, and nothing stays behind", async () => {
    const found = await look();
    expect(found).toMatchObject({ fine: true, said: 'A small file was written into the bucket "backups", read, listed and deleted. Without the key, nobody can read there.' });
    expect(found.set).toBeUndefined(); expect(left()).toEqual([]);
    // Both ways to delete are tried, or the second only where the first is not known. And a stranger was let in nowhere.
    expect(made.asked.filter(line => /^(PUT|POST)|stranger/.test(line)).map(line => line.replace(/setup-\w+/, "setup-x"))).toEqual(["PUT frondsight/setup-x", "stranger GET frondsight/setup-x", "stranger GET list-type=2", "POST delete="]);
  });
  it("is found out to want the name of the bucket in front", async () => {
    made.styles = ["host"];
    expect(await look()).toMatchObject({ fine: true, set: { BACKUP_S3_STYLE: "host" }, said: expect.stringContaining("in front of its address") });
    expect((await look({ style: "host" })).set).toBeUndefined();
    made.styles = ["path"];
    expect(await look({ style: "host" })).toMatchObject({ fine: true, set: { BACKUP_S3_STYLE: "path" }, said: expect.stringContaining("behind its address") });
  });
  it("says in which region it is, and is tried there", async () => {
    expect(await look({ region: "eu-2" })).toMatchObject({ fine: true, set: { BACKUP_S3_REGION: "eu-1" }, said: expect.stringContaining("lies in the region eu-1, and not in eu-2") });
  });
  it("is found when its address was copied with the name of the bucket in front, as many pages show it", async () => {
    for (const styles of [["path"], ["host"], ["path", "host"]] as MadeUpStorage["styles"][]) {
      made.styles = styles;
      expect(await look({ endpoint: `backups.${made.endpoint}` }), styles.join()).toMatchObject({ fine: true, set: { BACKUP_S3_ENDPOINT: made.endpoint }, said: expect.stringContaining(`The address of the storage is ${made.endpoint}, without the name of the bucket in front of it.`) });
    }
    // Whatever else is wrong is said. And a bucket can be called like the beginning of the address.
    expect((await look({ endpoint: `backups.${made.endpoint}`, secret: "secret/of+others=" })).said).toMatch(/^The secret does not belong to this key/);
    made.buckets.s3 = made.buckets.backups; const alike = await look({ bucket: "s3" }); expect(alike.fine).toBe(true); expect(alike.set).toBeUndefined();
    expect(await look({ endpoint: `backups.${made.endpoint}`, region: "eu-2" })).toMatchObject({ fine: true, set: { BACKUP_S3_ENDPOINT: made.endpoint, BACKUP_S3_REGION: "eu-1" } });
  });
  it("says when old versions of the files stay", async () => {
    made.buckets.backups.versions = true;
    expect(await look()).toMatchObject({ fine: true, said: expect.stringContaining("keeps old versions of its files") });
  });
  it("takes a folder with slashes around it, and names that need another way of writing", async () => {
    expect((await look({ folder: "/our backups/ä+b/" })).fine).toBe(true); expect(left()).toEqual([]);
  });
});

describe("a storage that is not in order", () => {
  it.each<[string, Partial<Storage>, RegExp]>([
    ["no such bucket", { bucket: "backup" }, /^There is no bucket called "backup" at s3\.eu-1\.example\.com:\d+\. Make it there first, as a private one/],
    ["a key that nobody knows", { key: "key-of-nobody" }, /^The storage does not know this key\./],
    ["a secret of another key", { secret: "secret/of+others=" }, /^The secret does not belong to this key, or eu-1 is not the region of the bucket\./],
    ["an address with a typing mistake", { endpoint: "s3.eu-l.example.com" }, /^There is no host called s3\.eu-l\.example\.com\./],
  ])("is told as %s", async (_, over, text) => { const found = await look(over); expect(found).toMatchObject({ fine: false }); expect(found.said).toMatch(text); expect(found.text).toHaveLength(1); expect(left()).toEqual([]); });

  it("is not said to be nowhere when the DNS is silent", async () => {
    const { fine, said } = await look({}, { lookup: (host, _, done) => done(Object.assign(new Error(`getaddrinfo EAI_AGAIN ${host}`), { code: "EAI_AGAIN" }), "") });
    expect(fine).toBe(false); expect(said).toMatch(/^The DNS did not answer for s3\.eu-1\.example\.com:\d+\. Try again in a moment\.$/);
  });
  it("is asked in the region that it names before anything else is said about it", async () => {
    const wrong = { region: "eu-2" }, there = /^s3\.eu-1\.example\.com:\d+ is in the region eu-1, and not in eu-2\.\n/;
    for (const [over, text] of [[{ bucket: "backup" }, /\nThere is no bucket called "backup" at/], [{ key: "key-of-nobody" }, /\nThe storage does not know this key\./], [{ secret: "secret/of+others=" }, /\nThe secret does not belong to this key/]] as const) {
      const found = await look({ ...wrong, ...over }); expect(found).toMatchObject({ fine: false, set: { BACKUP_S3_REGION: "eu-1" } }); expect(found.said).toMatch(there); expect(found.said).toMatch(text); expect(found.text).toHaveLength(2);
    }
    made.keys["key-of-acme"].may = ["write", "read", "delete"];
    const found = await look(wrong); expect(found).toMatchObject({ fine: false, set: { BACKUP_S3_REGION: "eu-1" } }); expect(found.said).toMatch(/^The bucket lies in the region eu-1, and not in eu-2\.\nThe key may not list in the bucket "backups"\./); expect(left()).toEqual([]);
  });
  it("names every right that the key lacks, and what follows from it", async () => {
    const may = made.keys["key-of-acme"];
    may.may = ["write", "read", "list"];
    let found = await look();
    expect(found.fine).toBe(false); expect(found.said).toMatch(/^The key may not delete in the bucket "backups"\. Old backups would then stay for ever, .* s3:DeleteObject\.\nA small file is still in the bucket, so delete it by hand: frondsight\/setup-\w{16}$/);
    expect(left()).toHaveLength(1); made.buckets.backups.files.clear();
    may.may = ["write", "read", "delete"];
    expect((await look()).said).toMatch(/^The key may not list in the bucket/); expect(left()).toEqual([]);
    may.may = ["write", "list", "delete"];
    expect((await look()).said).toMatch(/^The key may not read in the bucket/); expect(left()).toEqual([]);
    may.may = ["write"];
    expect((await look()).said).toMatch(/^The key may not list, read or delete in the bucket/); made.buckets.backups.files.clear();
    may.may = ["list", "read"];
    expect((await look()).said).toMatch(/^The key may look into the bucket "backups", but not write into it\. It needs the rights to write, read, list and delete\./);
    may.may = [];
    expect((await look()).said).toMatch(/^The storage does not let this key into the bucket "backups"\. Either the key lacks a right, or the bucket belongs to somebody else\. It says: Access Denied$/);
  });

  it("is refused when everybody can read it, and nothing starts with it", async () => {
    const bucket = made.buckets.backups;
    bucket.open = ["read"];
    expect(await look()).toMatchObject({ fine: false, set: { BACKUP_S3_BUCKET: "" }, said: expect.stringMatching(/^Everybody on the internet can read the files in the bucket "backups", so no backup goes into it\./) });
    bucket.open = ["list"];
    expect(await look()).toMatchObject({ fine: false, said: expect.stringMatching(/can see the names of the files in/) });
    bucket.open = ["read", "list"];
    expect(await look()).toMatchObject({ fine: false, said: expect.stringMatching(/can read the files and see the names of the files in/) });
    expect(left()).toEqual([]);
  });

  it("names as its region what is none, and nothing of it counts", async () => {
    for (const region of ["eu-9\nset APP_SECRET=0", "eu 9", "x.example.org/", "eu-9#", "<b>", "é", "e".repeat(61)]) {
      made.instead = { status: 400, body: `<Error><Code>AuthorizationHeaderMalformed</Code><Message>no</Message><Region>${region}</Region></Error>` };
      const found = await look(); expect(found, region).toMatchObject({ fine: false, said: "The storage does not take the region eu-1. It says: no" }); expect(found.set, region).toBeUndefined();
    }
  });

  it("repeats the key and the secret in what it says, and neither is shown", async () => {
    made.instead = { status: 403, body: "<Error><Code>Odd</Code><Message>key-of-acme with secret/of+acme= and secret%2Fof%2Bacme%3D has no place here.</Message></Error>" };
    expect(await look()).toMatchObject({ fine: false, said: 'The storage does not let this key into the bucket "backups". Either the key lacks a right, or the bucket belongs to somebody else. It says: (left out) with (left out) and (left out) has no place here.' });
  });
  it("changes files on their way", async () => {
    const { files } = made.buckets.backups; files.set = (name, body) => Map.prototype.set.call(files, name, body.replaceAll("\n", "\r\n")) as typeof files;
    expect(await look()).toMatchObject({ fine: false, said: "What was read is not what was written. A storage that changes files on their way is of no use for backups." }); expect(left()).toEqual([]);
  });
  it("does not know how to delete many files at once", async () => {
    made.many = false;
    expect(await look()).toMatchObject({ fine: false, said: "This storage deletes single files, but not many at once, which is how old backups are cleared away. Take another storage." });
    expect(left()).toEqual([]);
  });

  it("says that the clock of this server is wrong, and by how much", async () => {
    made.ahead = 47 * 60_000;
    expect(await look()).toMatchObject({ fine: false, said: "The clock of this server is 47 minutes off, and the storage takes nothing with a wrong time on it. This sets it right: timedatectl set-ntp true" });
    made.ahead = -5 * 3_600_000;
    expect((await look()).said).toContain("is 5 hours off");
  });

  it("is no storage at all, does not answer, or shows a certificate for another name", async () => {
    made.instead = { status: 200, body: "<!doctype html><title>Welcome</title>", headers: { "content-type": "text/html" } };
    expect((await look()).said).toMatch(/answers, but not like a storage that speaks S3 \(status 200\)/);
    made.instead = { status: 503, body: "<Error><Code>SlowDown</Code><Message>Please reduce your request rate.</Message></Error>" };
    expect((await look()).said).toBe("The storage refused with status 503. It says: Please reduce your request rate.");
    made.instead = undefined;
    expect((await look({}, { ca: undefined })).said).toMatch(/^This server does not trust the certificate at s3\.eu-1/);
    const { lookup } = made;
    expect((await look({ endpoint: `other.example.org:${made.endpoint.split(":")[1]}` }, { lookup: (_, options, done) => lookup("s3.eu-1.example.com", options, done) })).said).toMatch(/is made for another name/);
    await made.close();
    expect((await look()).said).toMatch(/^s3\.eu-1\.example\.com:\d+ does not answer \(ECONNREFUSED\)\./);
    made = await openStorage();
  });
  it("is slow, and nobody waits for ever", async () => {
    const { lookup } = made;
    expect((await look({}, { timeout: 300, lookup: (host, options, done) => void setTimeout(() => lookup(host, options, done), 2_000) })).said).toMatch(/ does not answer\. Check the address/);
  });
});
