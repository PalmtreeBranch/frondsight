import { createHash, createHmac } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo, LookupFunction } from "node:net";
import { certificate } from "./certificates.ts";

export type Right = "write" | "read" | "list" | "delete";
export interface Bucket { files: Map<string, string>; /** What somebody without a key may do. */ open: Right[]; versions: boolean }
/** A storage on this computer that speaks S3 as far as the backups need it, and says no in the words that Amazon and others use. */
export interface MadeUpStorage {
  region: string; styles: ("path" | "host")[]; keys: Record<string, { secret: string; may: Right[] }>; buckets: Record<string, Bucket>;
  /** Milliseconds that its clock is ahead. */ ahead: number; /** Whether it deletes many files with one request. */ many: boolean; /** Gives this in place of everything. */ instead?: { status: number; headers?: Record<string, string>; body: string };
  /** Every request, such as "PUT frondsight/x". */ asked: string[];
  endpoint: string; ca: string; lookup: LookupFunction; close(): Promise<void>;
}
const NAME = "s3.eu-1.example.com", ALL: Right[] = ["write", "read", "list", "delete"];
const mac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest(), sha = (text: string) => createHash("sha256").update(text).digest("hex");

export async function openStorage(): Promise<MadeUpStorage> {
  const authority = certificate(["made-up authority"], { authority: true }), own = certificate([NAME, `*.${NAME}`], { by: authority });
  const server = createServer({ cert: own.cert, key: own.key }, async (request, response) => {
    let body = ""; for await (const chunk of request) body += chunk;
    const { status, text, headers } = answer(request, body);
    response.writeHead(status, { "content-type": "application/xml", date: new Date(Date.now() + storage.ahead).toUTCString(), ...headers }).end(status === 204 ? undefined : text);
  });
  const no = (status: number, code: string, message: string, more = "", headers = {}) => ({ status, headers, text: `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message>${more}</Error>` });
  function answer(request: IncomingMessage, body: string): { status: number; text: string; headers?: Record<string, string> } {
    if (storage.instead) return { status: storage.instead.status, text: storage.instead.body, headers: storage.instead.headers };
    const host = request.headers.host!.split(":")[0], [path, query = ""] = request.url!.split("?"), front = host === NAME ? undefined : host.slice(0, -NAME.length - 1);
    if (front && !storage.styles.includes("host")) return no(404, "NoSuchKey", "Nothing here.");
    if (!front && !storage.styles.includes("path")) return no(403, "SecondLevelDomainForbidden", "Please use virtual hosted style to access.");
    const [, first, ...rest] = path.split("/").map(decodeURIComponent), name = front ?? first, file = front ? [first, ...rest].join("/") : rest.join("/"), asked = new URLSearchParams(query), bucket = storage.buckets[name], way = request.headers.authorization;
    const right: Right = request.method === "PUT" ? "write" : request.method === "GET" ? (file ? "read" : "list") : "delete";
    storage.asked.push(`${way ? "" : "stranger "}${request.method} ${file || query}`);
    let may: Right[] = bucket?.open ?? [];
    if (way) {
      const [, key, day, region, names, signature] = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d+)\/([^/]*)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=(\w{64})$/.exec(way)!, known = storage.keys[key], at = String(request.headers["x-amz-date"]);
      if (region !== storage.region) return no(400, "AuthorizationHeaderMalformed", `The authorization header is malformed; the region '${region}' is wrong; expecting '${storage.region}'`, `<Region>${storage.region}</Region>`);
      if (!known) return no(403, "InvalidAccessKeyId", "The AWS Access Key Id you provided does not exist in our records.", `<AWSAccessKeyId>${key}</AWSAccessKeyId>`);
      const time = Date.parse(at.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
      if (Math.abs(time - Date.now() - storage.ahead) > 15 * 60_000) return no(403, "RequestTimeTooSkewed", "The difference between the request time and the current time is too large.");
      const told = [request.method, path, query.split("&").sort().join("&"), ...names.split(";").map(one => `${one}:${request.headers[one]}`), "", names, sha(body)].join("\n");
      const right = [region, "s3", "aws4_request"].reduce(mac, mac(`AWS4${known.secret}`, day));
      // Some repeat what was signed, and the key with it.
      if (mac(right, `AWS4-HMAC-SHA256\n${at}\n${day}/${region}/s3/aws4_request\n${sha(told)}`).toString("hex") !== signature || request.headers["x-amz-content-sha256"] !== sha(body)) return no(403, "SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided.", `<AWSAccessKeyId>${key}</AWSAccessKeyId>`);
      may = known.may;
    }
    if (!bucket) return no(404, "NoSuchBucket", "The specified bucket does not exist", `<BucketName>${name}</BucketName>`);
    if (asked.has("versioning")) return { status: 200, text: `<VersioningConfiguration>${bucket.versions ? "<Status>Enabled</Status>" : ""}</VersioningConfiguration>` };
    if (asked.has("delete") && !storage.many) return no(501, "NotImplemented", "A header you provided implies functionality that is not implemented.");
    if (asked.has("delete") && request.headers["content-md5"] !== createHash("md5").update(body).digest("base64")) return no(400, "InvalidDigest", "The Content-MD5 you specified is not valid.");
    // Amazon answers a request for many files with 200, also when it deleted none of them.
    if (asked.has("delete") && !may.includes("delete")) return { status: 200, text: `<DeleteResult>${[...body.matchAll(/<Key>([^<]*)/g)].map(([, key]) => `<Error><Key>${key}</Key><Code>AccessDenied</Code><Message>Access Denied</Message></Error>`)}</DeleteResult>` };
    if (!may.includes(right)) return no(403, "AccessDenied", "Access Denied");
    if (asked.has("delete")) { for (const [, key] of body.matchAll(/<Key>([^<]*)/g)) bucket.files.delete(key); return { status: 200, text: "<DeleteResult></DeleteResult>" }; }
    if (right === "write") { bucket.files.set(file, body); return { status: 200, text: "" }; }
    if (right === "delete") { bucket.files.delete(file); return { status: 204, text: "" }; }
    if (right === "list") return { status: 200, text: `<ListBucketResult><Name>${name}</Name>${[...bucket.files.keys()].filter(key => key.startsWith(asked.get("prefix") ?? "")).map(key => `<Contents><Key>${key}</Key></Contents>`).join("")}</ListBucketResult>` };
    return bucket.files.has(file) ? { status: 200, text: bucket.files.get(file)! } : may.includes("list") ? no(404, "NoSuchKey", "The specified key does not exist.") : no(403, "AccessDenied", "Access Denied");
  }
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const storage: MadeUpStorage = {
    region: "eu-1", styles: ["path", "host"], keys: { "key-of-acme": { secret: "secret/of+acme=", may: ALL } }, buckets: { backups: { files: new Map(), open: [], versions: false } }, ahead: 0, many: true, asked: [],
    endpoint: `${NAME}:${(server.address() as AddressInfo).port}`, ca: authority.cert,
    // No name of these leads anywhere on the internet.
    lookup: (host, options, done) => { if (host !== NAME && !host.endsWith(`.${NAME}`)) return done(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }), ""); if (options.all) done(null, [{ address: "127.0.0.1", family: 4 }]); else done(null, "127.0.0.1", 4); },
    close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
  return storage;
}
