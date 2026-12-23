import { createCipheriv, createDecipheriv, createECDH, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { hmac } from "../core/secret.ts";

/**
 * Web Push with nothing but Node: how a message is closed so that only one browser can open it (RFC 8188 and 8291), and how the
 * service that carries it knows who sent it (RFC 8292). The examples of the standards are in the test.
 */
export interface PushKeys { publicKey: string; privateKey: string }

const b64u = (bytes: Uint8Array | string) => Buffer.from(bytes as string).toString("base64url"), unb64u = (text: string) => Buffer.from(text, "base64url");
const mac = (key: Uint8Array, data: Uint8Array) => createHmac("sha256", key).update(data).digest();
const infoOf = (browser: Uint8Array, once: Uint8Array) => Buffer.concat([Buffer.from("WebPush: info\0"), browser, once, Buffer.from([1])]);
const CEK = Buffer.from("Content-Encoding: aes128gcm\0\x01"), NONCE = Buffer.from("Content-Encoding: nonce\0\x01");
/** Whether these are the two keys that a browser gives out: a point of the curve, and sixteen secret bytes. */
export function goodKeys(p256dh: string, auth: string): boolean {
  const point = unb64u(p256dh);
  if (unb64u(auth).length !== 16 || point.length !== 65 || point[0] !== 4) return false;
  try { const own = createECDH("prime256v1"); own.setPrivateKey(Buffer.alloc(32, 1)); own.computeSecret(point); return true; } catch { return false; }
}

/** The body of a message. Every service takes 4,096 bytes, and 103 of them are not text. `fixed` is for the example of the standard. */
export function encryptPush(text: string, p256dh: string, auth: string, fixed?: { salt: Buffer; privateKey: Buffer }): Uint8Array<ArrayBuffer> {
  const plain = Buffer.from(text, "utf8"), browser = unb64u(p256dh);
  if (plain.length > 3_993) throw new Error("A message to a phone holds 3,993 bytes at most.");
  const own = createECDH("prime256v1"), salt = fixed?.salt ?? randomBytes(16);
  if (fixed) own.setPrivateKey(fixed.privateKey); else own.generateKeys();
  const once = own.getPublicKey(), prk = mac(salt, mac(mac(unb64u(auth), own.computeSecret(browser)), infoOf(browser, once)));
  const cipher = createCipheriv("aes-128-gcm", mac(prk, CEK).subarray(0, 16), mac(prk, NONCE).subarray(0, 12)), head = Buffer.alloc(21);
  salt.copy(head); head.writeUInt32BE(4096, 16); head[20] = once.length;
  // The 2 says that nothing more follows.
  return new Uint8Array(Buffer.concat([head, once, cipher.update(plain), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]));
}
/** What the browser does with it, for tests. */
export function decryptPush(body: Uint8Array, privateKey: string, auth: string): string {
  const all = Buffer.from(body), length = all[20], once = all.subarray(21, 21 + length), rest = all.subarray(21 + length), own = createECDH("prime256v1");
  own.setPrivateKey(unb64u(privateKey));
  const prk = mac(all.subarray(0, 16), mac(mac(unb64u(auth), own.computeSecret(once)), infoOf(own.getPublicKey(), once)));
  const decipher = createDecipheriv("aes-128-gcm", mac(prk, CEK).subarray(0, 16), mac(prk, NONCE).subarray(0, 12)).setAuthTag(rest.subarray(-16));
  const plain = Buffer.concat([decipher.update(rest.subarray(0, -16)), decipher.final()]), end = plain.findLastIndex(byte => byte !== 0);
  if (plain[end] !== 2) throw new Error("The padding is wrong.");
  return plain.subarray(0, end).toString("utf8");
}

/** Thirty-two secret bytes as a pair of keys. Throws for the one in four billion that is no number of this curve. */
export function pairOf(privateKey: string): PushKeys {
  const own = createECDH("prime256v1");
  own.setPrivateKey(unb64u(privateKey));
  return { publicKey: b64u(own.getPublicKey()), privateKey };
}
/**
 * The pair of this install. It comes out of APP_SECRET each time and is stored nowhere, so no backup holds it. Every device is
 * tied to it: with another APP_SECRET nobody gets a message until they switch them on again.
 */
export function pushKeys(): PushKeys {
  for (let turn = 0; ; turn++) try { return pairOf(hmac(turn ? `web-push ${turn}` : "web-push", "vapid")); } catch (error) { if (turn > 5) throw error; }
}

const jwk = (publicKey: string, d?: string) => { const point = unb64u(publicKey); return { kty: "EC", crv: "P-256", x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33)), ...(d ? { d } : {}) }; };
/** Says to one service who sends. `subject` is where it reaches whoever runs this install: `mailto:` or `https:`. */
export function vapid(endpoint: string, keys: PushKeys, subject: string, now = Date.now()): string {
  const part = (value: object) => b64u(JSON.stringify(value)), text = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3_600, sub: subject })}`;
  const signature = sign("sha256", Buffer.from(text), { key: createPrivateKey({ key: jwk(keys.publicKey, keys.privateKey), format: "jwk" }), dsaEncoding: "ieee-p1363" });
  return `vapid t=${text}.${b64u(signature)}, k=${keys.publicKey}`;
}
/** What the service does with it, for tests: what it says, or null when somebody else signed it. */
export function readVapid(header: string): { aud: string; exp: number; sub: string; key: string } | null {
  const [, head, claims, signature, key] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), ?k=(\S+)$/.exec(header) ?? [];
  return key && verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk(key), format: "jwk" }), dsaEncoding: "ieee-p1363" }, unb64u(signature)) ? { ...JSON.parse(unb64u(claims).toString()), key } : null;
}
/** Apple wants the same one to be used for an hour at least, so each service gets a new one after eleven hours. */
const kept = new Map<string, { at: number; header: string }>();
export function headerFor(endpoint: string, keys: PushKeys, subject: string, now = Date.now()): string {
  const name = `${new URL(endpoint).origin} ${keys.publicKey} ${subject}`, found = kept.get(name);
  if (found && now - found.at < 11 * 3_600_000 && now >= found.at) return found.header;
  if (kept.size > 200) kept.clear();
  const header = vapid(endpoint, keys, subject, now);
  kept.set(name, { at: now, header });
  return header;
}
