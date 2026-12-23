import { createHash, createPublicKey, verify } from "node:crypto";

/**
 * Signed requests of bots (Web Bot Auth, which is RFC 9421 with a fixed tag and Ed25519). The headers are written by strangers:
 * they have a limit, are read in one pass, and no pattern is ever built out of them.
 */
export interface PublicKey { x: string; kid?: string }
/** A request as the server of the customer told us about it. Of its headers there are only the three that a signature needs. */
export interface Signed { method: string; url: string; signature: string; signatureInput: string; signatureAgent?: string }

const LONGEST = 5_000, KEYS = 100, PARTS = 20;

/** The keys out of a directory. Throws when none of them is of use, so that the last good ones stay. */
export function readKeys(text: string): PublicKey[] {
  const { keys } = JSON.parse(text) as { keys?: Record<string, unknown>[] };
  const good = (Array.isArray(keys) ? keys : []).slice(0, KEYS).flatMap(key => (key?.kty === "OKP" && key.crv === "Ed25519" && typeof key.x === "string" && /^[\w-]{43}$/.test(key.x) ? [{ x: key.x, ...(typeof key.kid === "string" ? { kid: key.kid.slice(0, 200) } : {}) }] : []));
  if (!good.length) throw new Error("There is no key in it.");
  return good;
}
/** What a key is called by its content (RFC 7638). */
export const thumbprint = ({ x }: PublicKey) => createHash("sha256").update(JSON.stringify({ crv: "Ed25519", kty: "OKP", x })).digest("base64url");

type Bare = string | number | boolean | Buffer;
interface Part { name: Bare; params: Map<string, Bare>; raw: string }
interface Member { value: Bare | Part[]; params: Map<string, Bare>; raw: string }
/** Reads a header by RFC 9651, as far as signatures need it. */
function structured(text: string | undefined): Map<string, Member> {
  if (!text || text.length > LONGEST) throw new Error("missing or too long");
  let i = 0;
  const found = new Map<string, Member>();
  const eat = (pattern: RegExp) => { pattern.lastIndex = i; const match = pattern.exec(text); if (match) i = pattern.lastIndex; return match; };
  const must = (pattern: RegExp) => { const match = eat(pattern); if (!match) throw new Error(`odd sign at ${i}`); return match; };
  const bare = (): Bare => {
    const [all, string, bytes, number] = must(/"((?:[^"\\]|\\["\\])*)"|:([A-Za-z0-9+/=]*):|(-?\d{1,15})|\?[01]|[A-Za-z*][\w!#$%&'*+.^`|~:/-]*/y);
    return string !== undefined ? string.replace(/\\(.)/g, "$1") : bytes !== undefined ? Buffer.from(bytes, "base64") : number !== undefined ? Number(number) : all;
  };
  const params = () => { const all = new Map<string, Bare>(); while (eat(/; */y)) { const key = must(/[a-z*][a-z0-9_.*-]*/y)[0]; all.set(key, eat(/=/y) ? bare() : true); } return all; };
  const member = (): Member => {
    const from = i;
    let value: Bare | Part[];
    if (eat(/\( */y)) { value = []; while (!eat(/\)/y)) { const start = i, name = bare(), all = params(); value.push({ name, params: all, raw: text.slice(start, i) }); eat(/ */y); } } else value = bare();
    const all = params();
    return { value, params: all, raw: text.slice(from, i) };
  };
  do { eat(/[ \t]*/y); const key = must(/[a-z*][a-z0-9_.*-]*/y)[0]; must(/=/y); found.set(key, member()); } while (eat(/[ \t]*,/y));
  if (text.slice(i).trim()) throw new Error(`odd sign at ${i}`);
  return found;
}

/** The text that was signed. What is covered and did not reach us, such as another header, makes it impossible to check. */
export function signedText(label: string, request: Signed): { text: string; covers: Bare[]; params: Map<string, Bare> } {
  const input = structured(request.signatureInput).get(label);
  if (!input || !Array.isArray(input.value) || input.value.length > PARTS) throw new Error("no list of parts");
  const url = new URL(request.url), own = new Map([["@authority", url.host], ["@method", request.method], ["@path", url.pathname], ["@target-uri", request.url]]);
  const lines = input.value.map(({ name, params, raw }) => {
    const header = name === "signature-agent" ? request.signatureAgent : undefined, key = params.get("key");
    const value = own.get(String(name)) ?? (typeof key === "string" ? structured(header).get(key)?.raw : header?.trim());
    if (value === undefined) throw new Error(`${raw} is missing`);
    return `${raw}: ${value}`;
  });
  return { text: [...lines, `"@signature-params": ${input.raw}`].join("\n"), covers: input.value.map(part => part.name), params: input.params };
}

/**
 * Whether a request was signed with one of these keys. `at` is when it was made, in milliseconds: logs come minutes later, and
 * some signatures hold for one minute. "unknown" names a key that is not among them, which may be a new one.
 */
export function checkSignature(request: Signed, at: number, keys: readonly PublicKey[]): "good" | "bad" | "unknown" {
  try {
    const label = [...structured(request.signatureInput)].find(([, { params }]) => params.get("tag") === "web-bot-auth")?.[0];
    if (!label) return "bad";
    const { text, covers, params } = signedText(label, request), created = params.get("created"), expires = params.get("expires"), keyid = params.get("keyid"), now = at / 1000;
    // Without the host in it, a signature would hold on every site.
    if (!covers.some(part => part === "@authority" || part === "@target-uri") || typeof created !== "number" || created > now + 60 || typeof expires !== "number" || expires <= now || (params.get("alg") ?? "ed25519") !== "ed25519") return "bad";
    const key = keys.find(key => key.kid === keyid || thumbprint(key) === keyid), signature = structured(request.signature).get(label)?.value;
    if (!Buffer.isBuffer(signature)) return "bad";
    if (!key) return "unknown";
    return verify(null, Buffer.from(text), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key.x }, format: "jwk" }), signature) ? "good" : "bad";
  } catch { return "bad"; }
}
