import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

let cached: Buffer | undefined;

/** APP_SECRET, or a secret made on first start and kept in DATA_DIR (a Docker volume), so there is nothing to configure. */
export function appSecret(): Buffer {
  if (cached) return cached;
  const given = process.env.APP_SECRET;
  if (given) {
    if (given.length < 32) throw new Error("APP_SECRET must be at least 32 characters. Generate one with: openssl rand -hex 32");
    return (cached = createHash("sha256").update(given).digest());
  }
  const dir = process.env.DATA_DIR || (process.env.NODE_ENV === "production" ? "" : ".data");
  if (!dir) throw new Error("Set APP_SECRET (openssl rand -hex 32), or DATA_DIR to a folder that survives restarts.");
  const file = join(dir, "app-secret");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    try { writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  return (cached = createHash("sha256").update(readFileSync(file, "utf8").trim()).digest());
}

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const hmac = (value: string, purpose: string) => createHmac("sha256", appSecret()).update(`${purpose}:${value}`).digest("base64url");
export const randomToken = (bytes = 24) => randomBytes(bytes).toString("base64url");
/** Small letters and digits for an id that stands in addresses, without the ones that look alike. */
export const randomId = (length: number) => Array.from(randomBytes(length), byte => "abcdefghijkmnpqrstuvwxyz23456789"[byte % 32]).join("");

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", appSecret(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** Returns null when the value was encrypted with another APP_SECRET, so a lost secret reads as "not set". */
export function decrypt(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const raw = Buffer.from(value, "base64");
    // The full tag length is demanded, so a shortened tag cannot be guessed.
    const decipher = createDecipheriv("aes-256-gcm", appSecret(), raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch { return null; }
}

const derive = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password.normalize("NFKC"), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await derive(password, salt)).toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split("$");
  const expected = Buffer.from(hash ?? "", "base64");
  if (scheme !== "scrypt" || !salt || expected.length !== 32) return false;
  return timingSafeEqual(await derive(password, Buffer.from(salt, "base64")), expected);
}
