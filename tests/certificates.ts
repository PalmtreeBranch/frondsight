/** Certificates for tests, made here, so that no other program is needed for it. */
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { isIP } from "node:net";

const der = (tag: number, ...parts: Buffer[]): Buffer => { const body = Buffer.concat(parts), n = body.length; return Buffer.concat([Buffer.from([tag, ...(n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255])]), body]); };
const oid = (...numbers: number[]) => der(6, Buffer.from([numbers[0] * 40 + numbers[1], ...numbers.slice(2).flatMap(number => { const bytes = [number & 127]; for (let rest = number >> 7; rest; rest >>= 7) bytes.unshift((rest & 127) | 128); return bytes; })]));
const named = (name: string) => der(0x30, der(0x31, der(0x30, oid(2, 5, 4, 3), der(0x0c, Buffer.from(name))))), time = (at: Date) => der(0x17, Buffer.from(`${at.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`)), ECDSA = der(0x30, oid(1, 2, 840, 10045, 4, 3, 2));
const pem = (body: Buffer) => `-----BEGIN CERTIFICATE-----\n${body.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
export interface Certificate { cert: string; key: string; signer: KeyObject; name: string }
/** For these names, signed by itself or by another one. */
export function certificate(names: string[], { by, days = 30, authority = false }: { by?: Certificate; days?: number; authority?: boolean } = {}): Certificate {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), day = 86_400_000, name = names[0];
  const others = der(0x30, ...names.map(name => (isIP(name) ? der(0x87, Buffer.from(name.split(".").map(Number))) : der(0x82, Buffer.from(name)))));
  const extensions = [der(0x30, oid(2, 5, 29, 17), der(4, others)), ...(authority ? [der(0x30, oid(2, 5, 29, 19), der(1, Buffer.from([255])), der(4, der(0x30, der(1, Buffer.from([255])))))] : [])];
  const body = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1, ...Buffer.from(String(Math.random()).slice(2, 10))])), ECDSA, named(by?.name ?? name), der(0x30, time(new Date(Date.now() - 60 * day)), time(new Date(Date.now() + days * day))), named(name), publicKey.export({ type: "spki", format: "der" }), der(0xa3, der(0x30, ...extensions)));
  return { cert: pem(der(0x30, body, ECDSA, der(3, Buffer.from([0]), sign("sha256", body, by?.signer ?? privateKey)))), key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), signer: privateKey, name };
}
