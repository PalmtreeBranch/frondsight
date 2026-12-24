import { createServer, type AddressInfo } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tryMail } from "../lib/launch/mail.ts";
import { certificate } from "./certificates.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";

const authority = certificate(["made-up authority"], { authority: true }), own = certificate(["127.0.0.1"], { by: authority }), system = getCACertificates("default"), PASSWORD = "p@ss/w:rd?#%$ä";
beforeAll(() => setDefaultCACertificates([...system, authority.cert]));
afterAll(() => setDefaultCACertificates(system));
let box: Mailbox | undefined;
afterEach(async () => { vi.unstubAllEnvs(); await box?.close(); box = undefined; });
/** Settings as `service.sh setup` writes them. */
const at = (begin: "smtp" | "smtps", port: number, host = "127.0.0.1") => { vi.stubEnv("SMTP_URL", `${begin}://${encodeURIComponent("postbox")}:${encodeURIComponent(PASSWORD)}@${host}:${port}${begin === "smtp" ? "?requireTLS=true" : ""}`); vi.stubEnv("MAIL_FROM", "Acme <hello@example.com>"); };
const port = () => Number(new URL(box!.url).port);
async function send(to?: string) { const found = await tryMail(to), said = found.text.join("\n"); for (const way of [PASSWORD, encodeURIComponent(PASSWORD), Buffer.from(PASSWORD).toString("base64")]) expect(said).not.toContain(way); return { ...found, said }; }

describe("a mail server that is in order", () => {
  it.each(["start", "later"] as const)("signs in and sends, encrypted from the %s", async from => {
    box = await openMailbox({ from, with: own }); at(from === "start" ? "smtps" : "smtp", port());
    const heard: string[] = []; box.instead = line => { heard.push(line); return undefined; };
    expect(await send()).toMatchObject({ fine: true, said: `127.0.0.1 takes the user and the password on port ${port()}.` }); expect(box.letters).toEqual([]);
    // Every sign of the password arrives as it was typed.
    expect(heard).toContain(`AUTH PLAIN ${Buffer.from(`\0postbox\0${PASSWORD}`).toString("base64")}`);
    expect(await send("you@example.org")).toMatchObject({ fine: true, said: "A mail went to you@example.org." });
    expect(box.letters).toMatchObject([{ from: "hello@example.com", to: ["you@example.org"], headers: { from: "Acme <hello@example.com>", subject: "FrondSight can send mail" } }]);
  });
});

describe("a mail server that is not in order", () => {
  it("does not take the password", async () => {
    box = await openMailbox({ from: "later", with: own }); at("smtp", port());
    box.instead = line => (line.startsWith("AUTH") ? `535 5.7.8 not valid: ${line}` : undefined);
    const found = await send(); expect(found.fine).toBe(false);
    expect(found.said).toMatch(/^127\.0\.0\.1 does not take the user "postbox" with this password\. It says: 535 5\.7\.8 not valid: AUTH PLAIN \(left out\)\nSome companies want a key/);
  });
  it("does not answer on its port, and the others that do are named", async () => {
    // One of the usual ports is open on this computer for as long as the test lasts, if nobody else has it.
    const other = createServer(socket => socket.destroy()), free = await new Promise<boolean>(resolve => other.on("error", () => resolve(false)).listen(2587, "127.0.0.1", () => resolve(true))), closed = createServer(); await new Promise<void>(resolve => closed.listen(0, "127.0.0.1", resolve));
    const gone = (closed.address() as AddressInfo).port; await new Promise(resolve => closed.close(resolve));
    try {
      at("smtps", gone); const found = await send();
      expect(found.fine).toBe(false); if (free) { expect(found.ports).toContain(2587); expect(found.said).toMatch(new RegExp(`^127\\.0\\.0\\.1 does not answer on port ${gone}\\. It does on .*2587`)); }
      expect(found.said).toContain("often close the ports 25, 465 and 587 against spam");
    } finally { other.close(); }
    at("smtps", gone, "127.0.0.2"); expect((await send()).said).toMatch(/^127\.0\.0\.2 does not answer on port \d+\. Nor does it on 465, 2465, 587, 2587 and 2525\. Is its name right\?/);
  });
  it("begins the other way round, and the right one is found", async () => {
    box = await openMailbox({ from: "later", with: own }); at("smtps", port());
    expect(await send()).toMatchObject({ fine: false, begin: "smtp", said: expect.stringMatching(/begins without encryption, and switches to it after that\. So SMTP_URL has to begin with smtp:\/\/$/) });
    await box.close(); box = await openMailbox({ from: "start", with: own }); at("smtp", port());
    expect(await send()).toMatchObject({ fine: false, begin: "smtps", said: expect.stringMatching(/begins with encryption\. So SMTP_URL has to begin with smtps:\/\/$/) });
  }, 40_000);
  it("encrypts nothing, and gets no password", async () => {
    box = await openMailbox(); at("smtp", port()); const heard: string[] = []; box.instead = line => { heard.push(line); return line === "STARTTLS" ? "502 what is that" : undefined; };
    expect((await send()).said).toMatch(/^127\.0\.0\.1 encrypts nothing on port \d+, so the password would cross the internet for everybody to read\./); expect(heard.join()).not.toContain("AUTH");
  });
  it("shows a certificate for another name, or one that nobody knows", async () => {
    box = await openMailbox({ from: "start", with: certificate(["smtp.example.net", "mail.example.net"], { by: authority }) }); at("smtps", port());
    expect((await send()).said).toBe("The certificate of 127.0.0.1 is made for smtp.example.net and mail.example.net. Take the name that the company gives for its mail server.");
    await box.close(); box = await openMailbox({ from: "later", with: certificate(["127.0.0.1"]) }); at("smtp", port());
    expect((await send()).said).toMatch(/^This server does not trust the certificate of 127\.0\.0\.1 \(\w+\)\.$/);
    await box.close(); box = await openMailbox({ from: "later", with: certificate(["127.0.0.1"], { by: authority, days: -5 }) }); at("smtp", port());
    expect((await send()).said).toContain("Is the clock of this server right?");
  });
  it("does not send for this address, not to this one, or not at all", async () => {
    box = await openMailbox({ from: "start", with: own }); at("smtps", port());
    box.instead = line => (line.startsWith("MAIL") ? "550 The example.com domain is not verified" : undefined);
    expect((await send("you@example.org")).said).toMatch(/^127\.0\.0\.1 does not send for Acme <hello@example\.com>\. It says: 550 The example\.com domain is not verified\nAdd the domain/);
    box.instead = () => undefined; box.refuse = () => true;
    expect((await send("you@example.org")).said).toMatch(/^127\.0\.0\.1 does not send to you@example\.org\. It says: 550 nobody here has that name\nSome companies send only to your own addresses/);
    box.refuse = () => false; box.instead = line => (line === "DATA" ? "554 this account is for tests" : undefined);
    expect((await send("you@example.org")).said).toMatch(/^127\.0\.0\.1 let the service in, but did not take the mail\. It says: 554 this account is for tests/);
  });
  it("has a name that is not there, or is no address at all", async () => {
    at("smtps", 465, "smtp.example.invalid"); expect((await send()).said).toMatch(/There is no mail server called smtp\.example\.invalid|The DNS did not answer for smtp\.example\.invalid/);
    for (const url of ["", "smtp.example.com", "https://smtp.example.com"]) { vi.stubEnv("SMTP_URL", url); expect((await send()).said).toMatch(/^SMTP_URL is not the address of a mail server\./); }
  });
});
