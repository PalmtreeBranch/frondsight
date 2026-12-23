import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { clientIp, guardedIp } from "../lib/ingest/client.ts";
import { PEER_HEADER, peersKnown, rememberPeers } from "../lib/core/peer.ts";

/** Whose address counts decides who shares a rate limit, so nobody may choose their own. */
const PUBLIC = "81.2.69.142", forged = "6.6.6.6";
const seen = (peer: string, extra: Record<string, string> = {}) => clientIp(new Headers({ [PEER_HEADER]: peer, ...extra }));
beforeEach(() => { rememberPeers(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("the address that limits for signing in go by", () => {
  const guarded = (peer: string, extra: Record<string, string> = {}) => guardedIp(new Headers({ [PEER_HEADER]: peer, ...extra }));
  const named = { "cf-connecting-ip": forged, "x-forwarded-for": "162.158.1.1" };
  it("believes on a service no header of Cloudflare's that nobody named", () => {
    vi.stubEnv("HOSTED", "on");
    expect(guarded("127.0.0.1", named)).toBe("162.158.1.1");
    expect(guarded("162.158.1.1", { "cf-connecting-ip": forged })).toBe("162.158.1.1");
    // The visits of a site that stands behind Cloudflare still get their address there.
    expect(seen("127.0.0.1", named)).toBe(forged);
  });
  it("believes the header that the operator named", () => {
    vi.stubEnv("HOSTED", "on"); vi.stubEnv("CLIENT_IP_HEADER", "cf-connecting-ip");
    expect(guarded("127.0.0.1", { "cf-connecting-ip": PUBLIC, "x-forwarded-for": forged })).toBe(PUBLIC);
    expect(guarded("127.0.0.1", { "cf-connecting-ip": "nonsense", "x-forwarded-for": PUBLIC })).toBe(PUBLIC);
  });
  it("is the same as everywhere else on an install of one's own", () => {
    const sent: Record<string, string>[] = [named, { "cf-connecting-ip": PUBLIC }, { "x-forwarded-for": `${forged}, ${PUBLIC}` }];
    for (const extra of sent) for (const peer of ["127.0.0.1", "162.158.1.1", PUBLIC]) expect(guarded(peer, extra)).toBe(seen(peer, extra));
  });
});

describe("the address of a visitor", () => {
  it("is the connection itself when nothing private stands in front", () => {
    expect(seen(PUBLIC, { "x-forwarded-for": forged, "x-real-ip": forged })).toBe(PUBLIC);
    expect(seen(`::ffff:${PUBLIC}`, { "x-forwarded-for": forged })).toBe(PUBLIC);
  });
  it("is what a proxy on the same machine or network added, never what the visitor wrote before it", () => {
    for (const peer of ["127.0.0.1", "::1", "172.18.0.3", "10.0.0.7", "::ffff:192.168.1.2", "fd00::7"]) expect(seen(peer, { "x-forwarded-for": `${forged}, ${PUBLIC}` })).toBe(PUBLIC);
  });
  it("follows the number of proxies you name", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "2");
    expect(seen("162.158.1.1", { "x-forwarded-for": `${forged}, ${PUBLIC}, 162.158.9.9` })).toBe(PUBLIC);
    vi.stubEnv("TRUSTED_PROXY_HOPS", "0");
    expect(seen("10.0.0.7", { "x-forwarded-for": forged })).toBe("10.0.0.7");
    vi.stubEnv("TRUSTED_PROXY_HOPS", "nonsense");
    expect(seen("10.0.0.7", { "x-forwarded-for": `${forged}, ${PUBLIC}` })).toBe(PUBLIC);
  });
  it("can come from a header of your proxy, when that header holds an address", () => {
    vi.stubEnv("CLIENT_IP_HEADER", "cf-connecting-ip");
    expect(seen("162.158.1.1", { "cf-connecting-ip": PUBLIC, "x-forwarded-for": forged })).toBe(PUBLIC);
    expect(seen("162.158.1.1", { "cf-connecting-ip": "not an address" })).toBe("162.158.1.1");
  });
  it("is the one Cloudflare names, and only when Cloudflare is asking", () => {
    const named = { "cf-connecting-ip": PUBLIC };
    // Straight from Cloudflare, through a proxy that adds to the list, and through Caddy, which writes a new one.
    expect(seen("162.158.1.1", { ...named, "x-forwarded-for": `${forged}, ${PUBLIC}` })).toBe(PUBLIC);
    expect(seen("127.0.0.1", { ...named, "x-forwarded-for": `${forged}, ${PUBLIC}, 172.70.12.3` })).toBe(PUBLIC);
    expect(seen("172.18.0.3", { ...named, "x-forwarded-for": "2606:4700:10::1" })).toBe(PUBLIC);
    expect(seen("::ffff:104.16.0.9", { "cf-connecting-ip": "2001:db8::7" })).toBe("2001:db8::7");
    // Somebody who found the server behind Cloudflare cannot use the header.
    expect(seen("81.2.69.200", { "cf-connecting-ip": forged })).toBe("81.2.69.200");
    expect(seen("127.0.0.1", { "cf-connecting-ip": forged, "x-forwarded-for": "81.2.69.200" })).toBe("81.2.69.200");
    expect(seen("162.158.1.1", { "cf-connecting-ip": "nonsense" })).toBe("162.158.1.1");
    expect(console.warn).not.toHaveBeenCalled();
  });
  it("stays the one our proxy saw, however long a list the visitor sends", () => {
    const long = Array.from({ length: 400 }, () => forged).join(", ");
    expect(long.length).toBeGreaterThan(3_000);
    expect(seen("127.0.0.1", { "x-forwarded-for": `${long}, ${PUBLIC}` })).toBe(PUBLIC);
    // The cut can fall into the middle of an address. What is left of it stands at the front, where nobody looks.
    for (let extra = 0; extra < 12; extra++) expect(seen("127.0.0.1", { "x-forwarded-for": `${long}${" ".repeat(extra)}, ${PUBLIC}` })).toBe(PUBLIC);
  });
  it("is not what a program that runs at Cloudflare says about itself", () => {
    // Anybody can run one, it comes from Cloudflare's addresses, and it can set every header but this one.
    const worker = { "cf-worker": "example.com", "cf-connecting-ip": forged };
    expect(seen("162.158.1.1", worker)).toBe("162.158.1.1");
    expect(seen("172.18.0.3", { ...worker, "x-forwarded-for": "2606:4700:10::1" })).toBe("2606:4700:10::1");
  });
  it("cannot be written by the visitor on a real connection", async () => {
    expect(peersKnown()).toBe(true);
    const server = createServer((req, res) => res.end(String(req.headers[PEER_HEADER])));
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const answer = await new Promise<string>((done, fail) => request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", headers: { [PEER_HEADER]: forged } }, res => { let text = ""; res.on("data", part => (text += part)).on("end", () => done(text)); }).on("error", fail).end());
    server.close();
    expect(answer).toBe("127.0.0.1");
  });
});
