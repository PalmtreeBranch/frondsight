import { createHash, createHmac, randomBytes } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { list, quoted, without, type Found } from "./found.ts";

/**
 * Tries the storage for the backups before anything depends on it. pgBackRest says what is wrong in the words of the storage, and
 * only once there is a database. So this asks for the same things by hand: it writes a small file, reads it, lists it and deletes
 * it in both ways that pgBackRest does.
 */
export interface Storage { endpoint: string; region: string; bucket: string; key: string; secret: string; folder: string; /** Whether the name of the bucket stands behind the address or in front of it. */ style: "path" | "host" }
/** Only tests give any of it. */
export interface How { ca?: string; lookup?: LookupFunction; now?: () => Date; timeout?: number }

interface Ask { method?: "GET" | "PUT" | "POST" | "DELETE"; name?: string; query?: Record<string, string>; body?: string; /** As somebody who has no key. */ stranger?: boolean }
interface Reply { status: number; headers: IncomingHttpHeaders; body: string }

const hash = (text: string) => createHash("sha256").update(text).digest("hex"), mac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, sign => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
const hostOf = ({ endpoint, bucket, style }: Storage) => (style === "host" ? `${bucket}.${endpoint}` : endpoint);

/** Where a request goes, and the headers that show who asks (AWS Signature Version 4). */
export function signed(storage: Storage, { method = "GET", name = "", query = {}, body = "", stranger = false }: Ask, now = new Date()): { host: string; path: string; headers: Record<string, string> } {
  const { region, bucket, key, secret, style } = storage, host = hostOf(storage), at = now.toISOString().replace(/[-:]|\.\d+/g, ""), scope = `${at.slice(0, 8)}/${region}/s3/aws4_request`;
  const path = `${style === "host" ? "" : `/${encode(bucket)}`}/${name.split("/").map(encode).join("/")}`, asked = Object.keys(query).sort().map(one => `${encode(one)}=${encode(query[one])}`).join("&"), full = asked ? `${path}?${asked}` : path;
  const headers: Record<string, string> = { ...(method === "POST" ? { "content-md5": createHash("md5").update(body).digest("base64") } : {}), host };
  if (stranger) return { host, path: full, headers };
  Object.assign(headers, { "x-amz-content-sha256": hash(body), "x-amz-date": at });
  const names = Object.keys(headers).sort(), text = [method, path, asked, ...names.map(one => `${one}:${headers[one]}`), "", names.join(";"), hash(body)].join("\n");
  const signature = mac([at.slice(0, 8), region, "s3", "aws4_request"].reduce<string | Buffer>((from, part) => mac(from, part), `AWS4${secret}`), `AWS4-HMAC-SHA256\n${at}\n${scope}\n${hash(text)}`).toString("hex");
  return { host, path: full, headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${key}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` } };
}
function send(storage: Storage, ask: Ask, { ca, lookup, now = () => new Date(), timeout = 15_000 }: How): Promise<Reply> {
  const { host, path, headers } = signed(storage, ask, now()), { hostname, port } = new URL(`https://${host}`), body = ask.body ?? "";
  return new Promise((resolve, reject) => {
    const call = request({ hostname, port: port || 443, path, method: ask.method ?? "GET", headers: { ...headers, "content-length": String(Buffer.byteLength(body)) }, ca, lookup, agent: false, signal: AbortSignal.timeout(timeout) }, answer => {
      let text = "";
      answer.setEncoding("utf8").on("data", chunk => { if (text.length < 1_000_000) text += chunk; }).on("end", () => resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: text })).on("error", reject);
    });
    call.on("error", reject).end(body);
  });
}

/** Something that did not work: the words for it, whether it was a storage that said so, and the region that it named. */
interface Trouble { text: string; spoken: boolean; code: string; region?: string }
const tag = (body: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1].trim() ?? "";
/** How far the clocks are apart, in words. */
function apart(here: Date, there: string | undefined): string {
  const minutes = Math.round(Math.abs(+here - Date.parse(there ?? "")) / 60_000);
  return !(minutes > 0) ? "is wrong" : `is ${minutes > 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`} off`;
}
function refused({ endpoint, bucket, region }: Storage, { status, headers, body }: Reply, now: Date): Trouble {
  // Its answer goes into .env, and into the address that is asked next. So it only counts when it can be a region.
  const code = tag(body, "Code"), wanted = tag(body, "Region") || String(headers["x-amz-bucket-region"] ?? ""), other = /^[\w-]{1,60}$/.test(wanted) && wanted !== region ? wanted : undefined, said = quoted(tag(body, "Message") || code || `status ${status}`);
  const words = (text: string): Trouble => ({ text, spoken: true, code, region: other });
  if (other) return words(`The bucket "${bucket}" lies in the region ${other}, and not in ${region}. Take the address of the storage for that region as well.`);
  switch (code) {
    case "RequestTimeTooSkewed": return words(`The clock of this server ${apart(now, headers.date)}, and the storage takes nothing with a wrong time on it. This sets it right: timedatectl set-ntp true`);
    case "NoSuchBucket": return words(`There is no bucket called "${bucket}" at ${endpoint}. Make it there first, as a private one, or check its name and the region.`);
    case "InvalidBucketName": return words(`"${bucket}" cannot be the name of a bucket. The page of the storage shows the right one.`);
    case "InvalidAccessKeyId": return words("The storage does not know this key. Was it copied whole, and was it made at this storage?");
    case "SignatureDoesNotMatch": return words(`The secret does not belong to this key, or ${region} is not the region of the bucket. Copy the secret once more. Many companies show it only once, and then you need a new key.`);
    case "AuthorizationHeaderMalformed": case "PermanentRedirect": case "TemporaryRedirect": return words(`The storage does not take the region ${region}. It says: ${said}`);
  }
  if (!code && !/<Error/.test(body) && status !== 403) return { text: `${endpoint} answers, but not like a storage that speaks S3 (status ${status}). Is it the address for programs, which companies call the endpoint, and not that of a web page?`, spoken: false, code };
  if (status === 403) return words(`The storage does not let this key into the bucket "${bucket}". Either the key lacks a right, or the bucket belongs to somebody else. It says: ${said}`);
  return words(`The storage refused with status ${status}. It says: ${said}`);
}
function failed(storage: Storage, error: unknown): Trouble {
  const { code = "", message = "", name = "" } = Object(error) as { code?: string; message?: string; name?: string }, host = hostOf(storage), why = `${code} ${name} ${message}`;
  const text = /EAI_AGAIN/.test(why) ? `The DNS did not answer for ${host}. Try again in a moment.`
    : /ENOTFOUND|ENODATA/.test(why) ? `There is no host called ${host}. Check the address of the storage for typing mistakes.`
    : /ALTNAME/i.test(why) ? `The certificate at ${host} is made for another name. Check the address of the storage.`
    : /CERT|SELF_SIGNED|UNABLE_TO/i.test(why) ? `This server does not trust the certificate at ${host} (${code || quoted(message)}).`
    : /EPROTO|SSL/.test(why) ? `${host} does not speak https.`
    : `${host} does not answer${/ABORT|Timeout/i.test(why) ? "" : ` (${code || quoted(message)})`}. Check the address of the storage, and whether this server reaches the internet.`;
  return { text, spoken: false, code };
}

const TEXT = "FrondSight tries whether this storage can be written, read, listed and cleared. This file is deleted right away.\n";
const NEEDS = "It needs the rights to write, read, list and delete. Amazon calls them s3:PutObject, s3:GetObject, s3:ListBucket and s3:DeleteObject.";

export async function tryStorage(given: Storage, how: How = {}): Promise<Found> {
  const now = how.now ?? (() => new Date()), folder = given.folder.replace(/^\/+|\/+$/g, ""), file = `${folder}/setup-${randomBytes(8).toString("hex")}`, set: Record<string, string> = {}, text: string[] = [];
  const found = (fine: boolean): Found => ({ fine, text: text.map(line => without([given.secret, given.key], line)), ...(Object.keys(set).length ? { set } : {}) });
  /** Undefined when it worked, with the answer in `reply`. */
  let reply = "";
  const ask = async (storage: Storage, what: Ask, fine: (reply: Reply) => boolean = ({ status }) => status >= 200 && status < 300): Promise<Trouble | undefined> => {
    try { const came = await send(storage, what, how); reply = came.body; return fine(came) ? undefined : refused(storage, came, now()); }
    catch (error) { reply = ""; return failed(storage, error); }
  };
  const listed = ({ status, body }: Reply) => status === 200 && body.includes("ListBucketResult"), look = (storage: Storage, prefix: string) => ask(storage, { query: { "list-type": "2", prefix } }, listed);
  const denied = (trouble: Trouble) => /AccessDenied|Forbidden|MethodNotAllowed/.test(trouble.code);

  // Which way of writing the address it speaks, and in which region it is. Both can be found out, so nobody has to know them. Many pages
  // show the address with the name of the bucket in front, and when that leads nowhere, it is tried without the name.
  const front = `${given.bucket}.`, places = given.endpoint.startsWith(front) ? [given.endpoint, given.endpoint.slice(front.length)] : [given.endpoint], styles = given.style === "host" ? ["host", "path"] as const : ["path", "host"] as const;
  let storage: Storage | undefined, first: Trouble | undefined, nearest = given;
  for (const way of places.flatMap(endpoint => styles.map(style => ({ endpoint, style })))) {
    let tried: Storage = { ...given, ...way }, trouble = await look(tried, `${folder}/setup-`);
    if (trouble?.region) {
      const there = { ...tried, region: trouble.region, endpoint: tried.endpoint.replace(tried.region, trouble.region) }, then = await look(there, `${folder}/setup-`);
      // Asked in the region that it named, it says what else is wrong.
      if (!then || (then.spoken && !then.region)) { tried = there; trouble = then; }
    }
    if (!trouble) { storage = tried; break; }
    // The one that says most about it is told.
    if (!first || (!first.spoken && trouble.spoken) || (!first.region && trouble.region)) { first = trouble; nearest = tried; }
  }
  // A key can lack the right to list and still have the others. Then one sentence names everything that is missing.
  const lists = !!storage, lacks = lists ? [] : ["list"], hopeless = !lists && !denied(first!);
  storage ??= nearest;
  if (storage.region !== given.region) { set.BACKUP_S3_REGION = storage.region; text.push(hopeless ? `${storage.endpoint} is in the region ${storage.region}, and not in ${given.region}.` : `The bucket lies in the region ${storage.region}, and not in ${given.region}.`); }
  if (storage.endpoint !== given.endpoint) set.BACKUP_S3_ENDPOINT = storage.endpoint;
  if (places[1] && !storage.endpoint.startsWith(front)) text.push(`The address of the storage is ${storage.endpoint}, without the name of the bucket in front of it.`);
  if (hopeless) { text.push(first!.text); return found(false); }
  if (storage.style !== given.style) { set.BACKUP_S3_STYLE = storage.style; text.push(`This storage wants the name of the bucket ${storage.style === "host" ? "in front of" : "behind"} its address, which is BACKUP_S3_STYLE=${storage.style}.`); }

  const wrote = await ask(storage, { method: "PUT", name: file, body: TEXT });
  if (wrote) { text.push(!denied(wrote) ? `Nothing could be written. ${wrote.text}` : lists ? `The key may look into the bucket "${given.bucket}", but not write into it. ${NEEDS}` : first!.text); return found(false); }
  const wrong: string[] = [], read = await ask(storage, { name: file });
  if (read && denied(read)) lacks.push("read");
  else if (read) wrong.push(`What was written could not be read. ${read.text}`);
  else if (reply !== TEXT) wrong.push("What was read is not what was written. A storage that changes files on their way is of no use for backups.");
  if (lists) {
    const seen = await look(storage, file);
    if (seen) wrong.push(`What was written could not be listed. ${seen.text}`);
    else if (!reply.includes(file)) wrong.push("What was written does not stand in the list of the bucket, so the backups would not be found there.");
  }
  // Whoever has no key must see nothing. A bucket can be open for its files, for its list, or for both.
  const open: string[] = [];
  if (!(await ask(storage, { name: file, stranger: true }, ({ status, body }) => status === 200 && body === TEXT))) open.push("read the files");
  if (!(await ask(storage, { query: { "list-type": "2" }, stranger: true }, listed))) open.push("see the names of the files");

  // Old backups go in one request for many files, and other files one by one. Not everything that calls itself S3 knows the first.
  const several = await ask(storage, { method: "POST", query: { delete: "" }, body: `<?xml version="1.0" encoding="UTF-8"?>\n<Delete><Quiet>true</Quiet><Object><Key>${file}</Key></Object></Delete>\n` }, ({ status, body }) => status === 200 && !body.includes("<Error>"));
  if (several || (!read && !(await ask(storage, { name: file })))) {
    const alone = await ask(storage, { method: "DELETE", name: file });
    if (!alone) wrong.push("This storage deletes single files, but not many at once, which is how old backups are cleared away. Take another storage.");
    else { if (denied(alone)) lacks.push("delete"); else wrong.push(`What was written could not be deleted. ${alone.text}`); wrong.push(`A small file is still in the bucket, so delete it by hand: ${file}`); }
  }
  if (lacks.length) wrong.unshift(`The key may not ${list(lacks, "or")} in the bucket "${given.bucket}".${lacks.includes("delete") ? " Old backups would then stay for ever, and with them what customers have deleted." : ""} ${NEEDS}`);
  if (open.length) { set.BACKUP_S3_BUCKET = ""; wrong.unshift(`Everybody on the internet can ${list(open)} in the bucket "${given.bucket}", so no backup goes into it. Make it private in the settings of the storage, or take another one.`); }
  text.push(...wrong);
  if (wrong.length) return found(false);
  text.push(`A small file was written into the bucket "${given.bucket}", read, listed and deleted. Without the key, nobody can read there.`);
  // Many keys may not ask this, and then nothing is known about it.
  if (!(await ask(storage, { query: { versioning: "" } })) && tag(reply, "Status") === "Enabled")
    text.push("The bucket keeps old versions of its files. What is deleted from the backups stays there then, longer than BACKUP_DAYS tells your customers. Switch the versions off, or let the storage delete old ones after a day.");
  return found(true);
}
