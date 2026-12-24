import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { leadsHere, mailLines, mergeSpf, takesMail } from "../lib/launch/names.ts";
import { openNames, type Lines, type NameServer } from "./nameserver.ts";

const HERE = "203.0.113.7", ELSEWHERE = "198.51.100.4", base = (): Lines => ({ "example.com": { NS: ["ns.example.net"] }, "ns.example.net": { A: ["127.0.0.1"] }, "example.net": { NS: ["ns.example.net"] } });
let dns: NameServer;
beforeEach(async () => { dns = await openNames(base()); });
afterEach(() => dns.close());
const where = () => ({ servers: [`127.0.0.1:${dns.port}`], port: dns.port });
const add = (lines: Lines) => { for (const [name, all] of Object.entries(lines)) dns.lines[name] = { ...dns.lines[name], ...all }; };
const leads = async (name = "stats.example.com", own = [HERE, "2001:db8::7"]) => { const found = await leadsHere(name, own, where()); return { ...found, said: found.text.join("\n") }; };
const mail = async (verified = false, address = "hello@example.com") => { const found = await mailLines(address, verified, where()); return { ...found, said: found.text.join("\n") }; };

describe("the address of the service", () => {
  it("leads to this server", async () => {
    add({ "stats.example.com": { A: [HERE] } });
    expect(await leads()).toEqual({ fine: true, text: [`stats.example.com leads to this server (${HERE}).`], said: `stats.example.com leads to this server (${HERE}).` });
    // An address of its own for IPv6 is no mistake.
    add({ "stats.example.com": { A: [HERE], AAAA: ["2001:db8::7"] } });
    expect((await leads()).fine).toBe(true);
  });
  it("gets the line that is missing, as it is typed in", async () => {
    expect((await leads()).text).toEqual(["stats.example.com does not lead to this server yet. Add this line where example.com is managed:", "  Type   A", "  Name   stats", `  Value  ${HERE}`, "Some companies want the whole name, stats.example.com."]);
    expect((await leads("example.com")).text).toEqual(expect.arrayContaining(["  Name   @", "Some companies want example.com as the name, and not the @."]));
    expect((await leads("a.stats.example.com")).text).toContain("  Name   a.stats");
  });
  it("is asked for at the servers of the domain only, or the others would remember for an hour that it was missing", async () => {
    const everybody = await openNames(base());
    try {
      expect((await leadsHere("stats.example.com", [HERE], { servers: [`127.0.0.1:${everybody.port}`], port: dns.port })).text[0]).toContain("does not lead to this server yet");
      expect(everybody.asked).toEqual(["NS example.com", "A ns.example.net"]); expect(dns.asked).toEqual(expect.arrayContaining(["A stats.example.com", "AAAA stats.example.com"]));
      add({ "stats.example.com": { A: [HERE] } });
      expect((await leadsHere("stats.example.com", [HERE], { servers: [`127.0.0.1:${everybody.port}`], port: dns.port })).fine).toBe(true);
      // In a network where only one server may be asked, that one has to do.
      dns.silent = true; everybody.lines["stats.example.com"] = { A: [ELSEWHERE] };
      expect((await leadsHere("stats.example.com", [HERE], { servers: [`127.0.0.1:${everybody.port}`], port: dns.port })).text[0]).toContain("leads to 198.51.100.4");
    } finally { await everybody.close(); }
  });
  it("leads elsewhere, or to several", async () => {
    add({ "stats.example.com": { A: [ELSEWHERE] } });
    expect((await leads()).said).toMatch(/^stats\.example\.com leads to 198\.51\.100\.4, and not to this server\. This is the line it needs where example\.com is managed:\n {2}Type {3}A\n {2}Name {3}stats\n {2}Value {2}203\.0\.113\.7\n[^\n]+\n.*orange cloud/);
    add({ "stats.example.com": { A: [HERE, ELSEWHERE] } });
    expect((await leads()).said).toBe("stats.example.com leads to this server, but also to 198.51.100.4. Delete the A line for that where example.com is managed, or every second visitor ends up there.");
    add({ "stats.example.com": { A: [HERE], AAAA: ["2001:db8::bad"] } });
    expect((await leads()).said).toMatch(/^stats\.example\.com has a line of the type AAAA that leads to 2001:db8::bad, and not to this server\. Delete it/);
  });
  it("can stand for another name", async () => {
    add({ "stats.example.com": { CNAME: ["server.example.net"] }, "server.example.net": { A: [HERE] } });
    expect((await leads()).fine).toBe(true);
    add({ "server.example.net": { A: [ELSEWHERE] } });
    expect((await leads()).said).toContain("leads to 198.51.100.4");
  });
  it("is in a part of the domain with servers of its own", async () => {
    add({ "stats.example.com": { NS: ["ns.example.net"] } });
    expect((await leads()).text).toEqual(expect.arrayContaining(["stats.example.com does not lead to this server yet. Add this line where stats.example.com is managed:", "  Name   @"]));
  });
  it("belongs to a domain that is not there", async () => {
    const found = await leads("stats.exampel.example");
    expect(found.fine).toBe(false); expect(found.said).toMatch(/^There is no domain called exampel\.example in the DNS\. Is it written right\?/); expect(found.text).toContain("  Name   stats");
    // The ending co.uk has servers too, but nobody can add a line there.
    add({ "co.uk": { NS: ["ns.example.net"] } });
    expect((await leads("stats.exampel.co.uk")).text).toEqual(expect.arrayContaining([expect.stringMatching(/^There is no domain called exampel\.co\.uk in the DNS\./), "  Name   stats"]));
    expect((await mail(false, "hello@exampel.co.uk")).said).toBe("There is no domain called exampel.co.uk in the DNS, so nobody takes mails from it.");
    add({ "example.co.uk": { NS: ["ns.example.net"] } });
    expect((await leads("stats.example.co.uk")).text).toEqual(expect.arrayContaining(["stats.example.co.uk does not lead to this server yet. Add this line where example.co.uk is managed:", "  Name   stats"]));
  });
  it("cannot be looked up while nobody answers, and that is not the same as missing", async () => {
    dns.silent = true;
    expect(await leads()).toMatchObject({ fine: false, said: "The DNS did not answer for stats.example.com. Try again in a moment." });
  });
  it("can be kept from a certificate", async () => {
    add({ "stats.example.com": { A: [HERE] }, "example.com": { NS: ["ns.example.net"], CAA: ['0 issue "ca.example"'] } });
    expect((await leads()).said).toBe("A line of the type CAA at example.com says who may make certificates, and names only ca.example. The certificate of the service comes from Let's Encrypt, so add this one:\n  Type   CAA\n  Name   @\n  Value  0 issue \"letsencrypt.org\"\nSome companies want example.com as the name, and not the @.");
    add({ "example.com": { CAA: ['0 issue ";"'] } }); expect((await leads()).said).toContain("and that is nobody");
    add({ "example.com": { CAA: ['0 issue "ca.example"', '0 issue "letsencrypt.org"'] } }); expect((await leads()).fine).toBe(true);
    // Only the nearest line counts, and one that is about something else keeps nobody away.
    add({ "example.com": { CAA: ['0 issue "ca.example"'] }, "stats.example.com": { A: [HERE], CAA: ['0 iodef "mailto:it@example.com"'] } }); expect((await leads()).fine).toBe(true);
  });
});

describe("the domain that mails come from", () => {
  it("has everything", async () => {
    add({ "example.com": { TXT: ["other=1", "v=spf1 include:_spf.sender.example ~all"] }, "s1._domainkey.example.com": { TXT: ["v=DKIM1; p=abc"] }, "_dmarc.example.com": { TXT: ["v=DMARC1; p=none"] } });
    expect(await mail()).toMatchObject({ fine: true, text: ["SPF is there: v=spf1 include:_spf.sender.example ~all", "DKIM is there. Whether it is the right key, the page of your sender says.", "DMARC is there: v=DMARC1; p=none"] });
  });
  it("has nothing, and gets the one line that can be known", async () => {
    const found = await mail();
    expect(found.fine).toBe(false);
    expect(found.text).toEqual([expect.stringMatching(/^SPF is not at example\.com\. When the page of your sender shows/), expect.stringMatching(/^DKIM is missing\./), expect.stringMatching(/^DMARC is missing\./), "  Type   TXT", "  Name   _dmarc", "  Value  v=DMARC1; p=none", "Some companies want the whole name, _dmarc.example.com."]);
  });
  it("has two lines for SPF, and gets one in their place", async () => {
    add({ "example.com": { TXT: ["v=spf1 include:_spf.one.example -all", "v=spf1 include:_spf.two.example ip4:192.0.2.1 ~all"] }, "s1._domainkey.example.com": { TXT: ["k"] }, "_dmarc.example.com": { TXT: ["v=DMARC1; p=none"] } });
    const found = await mail();
    expect(found.fine).toBe(false); expect(found.text).toEqual(expect.arrayContaining([expect.stringMatching(/^SPF is there 2 times\. Only one may be/), "  Value  v=spf1 include:_spf.one.example include:_spf.two.example ip4:192.0.2.1 ~all"]));
    expect(mergeSpf(["v=spf1 mx -all", "v=spf1 a -all"])).toBe("v=spf1 mx a -all"); expect(mergeSpf(["v=spf1 mx", "v=spf1 mx"])).toBe("v=spf1 mx ~all");
  });
  it("takes DMARC from the domain above, and says when it is there twice", async () => {
    add({ "mail.example.com": { TXT: ["v=spf1 ~all"] }, "s._domainkey.mail.example.com": { TXT: ["k"] }, "_dmarc.example.com": { TXT: ["v=DMARC1; p=reject"] } });
    expect(await mail(false, "hello@mail.example.com")).toMatchObject({ fine: true, said: expect.stringContaining("DMARC is there: v=DMARC1; p=reject") });
    add({ "_dmarc.example.com": { TXT: ["v=DMARC1; p=reject", "v=DMARC1; p=none"] } });
    expect(await mail(false, "hello@mail.example.com")).toMatchObject({ fine: false, said: expect.stringContaining("DMARC is there 2 times") });
  });
  it("answers for every name, so nothing can be told about DKIM", async () => {
    add({ "*.example.com": { A: [HERE] }, "_dmarc.example.com": { TXT: ["v=DMARC1; p=none"] } });
    expect(await mail()).toMatchObject({ fine: true, said: expect.stringContaining("DKIM cannot be seen from here") });
  });
  it("counts as verified once somebody has said so", async () => {
    add({ "_dmarc.example.com": { TXT: ["v=DMARC1; p=none"] } });
    expect(await mail(true)).toMatchObject({ fine: true, text: ["SPF and DKIM are verified, as the page of your sender told you.", "DMARC is there: v=DMARC1; p=none"] });
  });
  it("takes letters, or does not", async () => {
    expect(await takesMail("help@example.com", where())).toMatchObject({ fine: false, text: [expect.stringMatching(/^No mail can reach help@example\.com\. example\.com has no line of the type MX/)] });
    add({ "example.com": { MX: ["mx.mail.example"] } });
    expect(await takesMail("help@example.com", where())).toEqual({ fine: true, text: ["Mail to help@example.com goes to mx.mail.example."] });
  });
});
