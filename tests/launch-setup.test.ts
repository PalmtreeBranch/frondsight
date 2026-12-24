import { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe as suite, expect, it } from "vitest";
import { newPassword } from "../lib/accounts/password.ts";
import { openStorage, type MadeUpStorage } from "./bucket.ts";
import { certificate } from "./certificates.ts";
import { GoogleDoor } from "./google-door.ts";
import { FakeBilling } from "./fake-billing.ts";
import { from, hostedOn, reset, sql } from "./helpers.ts";
import { openMailbox, type Mailbox } from "./mailbox.ts";
import type { Lines } from "./nameserver.ts";
import { CTRL_C, openPad, type Pad, type Talk } from "./pad.ts";

/** The scripts are for a server with Linux, and use what is there. */
const describe = suite.skipIf(process.platform !== "linux");
/** The whole way of somebody who types: the real service.sh and the real checks, against services on this computer that answer as the real ones do. */
const NAME = "stats.example.com", authority = certificate(["made-up authority of mail"], { authority: true }), mailer = certificate(["smtp.example.com"], { by: authority });
/** Secrets as people have them, with everything in them that could go wrong on the way. */
const KEY = "AKIAAcme+1$x", SECRET = "s3cr$t/+#'\"\\=ö&", PASSWORD = "pa$$ w#rd'\"\\%@:/=å", TEST = "sk_test_" + "51AcmeAcmeAcme", LIVE = "sk_live_" + "51AcmeAcmeAcme";
const HERE: Lines = { "stats.example.com": { A: ["203.0.113.7"] } }, MAIL: Lines = { "example.com": { NS: ["ns.example.com"], A: ["198.51.100.9"], MX: ["mail.example.com"], TXT: ["v=spf1 include:_spf.sender.example -all"] }, "ns.example.com": { A: ["127.0.0.1"] }, "_dmarc.example.com": { TXT: ["v=DMARC1; p=none"] }, "_domainkey.example.com": { TXT: ["o=~"] } };
let pad: Pad, storage: MadeUpStorage, box: Mailbox, stripe: FakeBilling, off: () => void, told: string[];
beforeEach(async () => {
  storage = await openStorage(); storage.keys = { [KEY]: { secret: SECRET, may: ["write", "read", "list", "delete"] } }; storage.buckets = { backups: { files: new Map(), open: [], versions: false } };
  box = await openMailbox({ from: "later", with: mailer }); told = []; box.instead = line => { told.push(line); return undefined; };
  stripe = new FakeBilling(); stripe.key = TEST; await stripe.start();
  pad = await openPad({ ...MAIL });
  const trust = join(pad.folder, "trust.pem"); writeFileSync(trust, storage.ca + authority.cert);
  pad.rig.app = { NODE_EXTRA_CA_CERTS: trust, NODE_OPTIONS: `--import ${join(import.meta.dirname, "pad-names.ts")} --no-warnings`, PAD_NAMES: String(pad.names.port), DATABASE_URL: process.env.TEST_DATABASE_URL!, BILLING_STRIPE_ADDRESS: stripe.url };
  off = hostedOn(); await reset();
});
afterEach(async () => { off(); await pad.close(); await storage.close(); await box.close(); await stripe.stop(); });
const port = () => new URL(box.url).port;
/** Settings of a service that lacks nothing, as setup writes them. */
const whole = (over: Record<string, string> = {}) => Object.entries({
  DOMAIN: NAME, APP_SECRET: "a".repeat(64), POSTGRES_PASSWORD: "b".repeat(64), BACKUP_KEY: "c".repeat(64), BACKUP_S3_ENDPOINT: storage.endpoint, BACKUP_S3_REGION: "eu-1", BACKUP_S3_BUCKET: "backups", BACKUP_S3_KEY: KEY, BACKUP_S3_SECRET: SECRET, BACKUP_DAYS: "35",
  SMTP_URL: `smtp://acme:${encodeURIComponent(PASSWORD)}@smtp.example.com:${port()}?requireTLS=true`, MAIL_FROM: "FrondSight <hello@example.com>", OPERATOR_NAME: "Acme AB", OPERATOR_ADDRESS: "Example Street 1, 111 22 Stockholm, Sweden", OPERATOR_NUMBER: "none", OPERATOR_VAT: "none", OPERATOR_LAW: "Sweden",
  SUPPORT_EMAIL: "support@example.com", DATA_REGION: "Germany", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers", BILLING_STRIPE_KEY: "none", OUTGOING_IP: "203.0.113.7", ...over,
}).map(([name, value]) => `${name}=${/^[\w.,:/@%+=-]*$/.test(value) ? value : `"${value.replace(/[\\"$]/g, "\\$&")}"`}\n`).join("");

const address: Talk = [[/^The address of the service, without https:/, NAME]];
const store = (secret = SECRET): Talk => [[/^The address of the storage/, storage.endpoint], [/^Its region, such as eu-1\. \[eu-1\]$/, ""], [/^The name of the bucket/, "backups"], [/^The key\./, KEY], [/^The secret that belongs to the key/, secret]];
const post = (): Talk => [[/^The mail server of the sender/, "smtp.example.com"], [/^Its port\. \[587\]$/, port()], [/^The user name there/, "acme"], [/^The password for it/, PASSWORD], [/^The address that the mails come from/, "hello@example.com"], [/^The name that people see next to it\. \[FrondSight\]$/, "Acme & Söner"],
  [/^To which address should a mail go now/, "me@example.com"], [/^Has it arrived\?/, "yes"]];
const who: Talk = [[/^The name of the company/, "Acme & Söner AB"], [/^Its postal address/, "Example Street 1, 111 22 Stockholm, Sweden"], [/^Its registration number/, "556000-0000, Swedish Companies Registration Office"], [/^Its VAT number/, "SE55600000"], [/^The country whose law applies/, "Sweden"],
  [/^The address that customers write to/, "support@example.com"],
  [/^Which company does this server belong to\?$/, "Example Hosting GmbH"], [/^In which country/, "Germany"], [/^What does it do for you, in a few words\? \[Servers\]$/, ""],
  [/^Which company does the storage for the backups belong to \(s3\.eu-1\.example\.com/, "Example Inc"], [/^In which country/, "Sweden"], [/\[Backups\]$/, ""],
  [/^Which company sends the mails \(smtp\.example\.com\)\?$/, "Example Hosting GmbH"], [/^In which country.* \[Germany\]$/, ""], [/\[Servers, sending mails\]$/, ""],
  [/^Which company has the mailbox \(support@example\.com\)\?$/, ""], [/^Is there another one/, ""],
  // The list shows a slip, and only its line is asked for again.
  [/^Is that right\? Enter keeps it\. A number asks for that line again, and "change" for all of them\. \[keep\]$/, "2"], [/^The name of the company, as it stands in your contract with it\. \[Example Inc\]$/, "Example Storage Inc"], [/^In which country.* \[Sweden\]$/, "United States"], [/^What does it do for you, in a few words\? \[Backups\]$/, ""],
  [/^United States is outside the European Economic Area/, "EU-US Data Privacy Framework"], [/^Is that right\?/, ""], [/^Every country in which the server and the storage.* \[Germany and United States\]$/, ""],
  // The number was too short for one of Sweden, and nothing else is asked again.
  [/^Enter tries again/, "change"], [/^Its VAT number, or none\. \[SE55600000\]$/, "SE556000000001"]];

describe("the way through all of it", () => {
  it("leads from an empty server to a service that runs, and shows no secret on the way", async () => {
    const { said, code } = await pad.run(["setup"], [...address, [/^Enter goes on with the rest, and this is looked up again at the end/, ""], ...store(), ...post(), ...who, [/^The key, or none\./, TEST], [/^Who takes care of VAT\?.* \[managed\]$/, ""], [/^Stripe needs the plans/, ""]]);
    expect(code, said).toBe(0);
    // The line of the DNS as it is typed in, and once more at the end, because it is still missing.
    expect(said.match(/^ {2}Type {3}A\n {2}Name {3}stats\n {2}Value {2}203\.0\.113\.7$/gm)).toHaveLength(2);
    expect({ endpoint: pad.value("BACKUP_S3_ENDPOINT"), key: pad.value("BACKUP_S3_KEY"), secret: pad.value("BACKUP_S3_SECRET"), from: pad.value("MAIL_FROM"), vat: pad.value("OPERATOR_VAT"), region: pad.value("DATA_REGION"), stripe: pad.value("BILLING_STRIPE_KEY"), ip: pad.value("OUTGOING_IP") }).toEqual({
      endpoint: storage.endpoint, key: KEY, secret: SECRET, from: '"Acme & Söner" <hello@example.com>', vat: "SE556000000001", region: "Germany and United States", stripe: TEST, ip: "203.0.113.7",
    });
    expect(pad.value("SUBPROCESSORS")).toBe("Example Hosting GmbH | Germany | Servers, sending mails; Example Storage Inc | United States | Backups | EU-US Data Privacy Framework");
    // What the mail server was told, after everything that .env and an address do to a value.
    const [, , plain] = told.find(line => line.startsWith("AUTH PLAIN"))!.split(" "); expect(Buffer.from(plain, "base64").toString().split("\0")).toEqual(["", "acme", PASSWORD]);
    expect(box.letters.map(({ to, from }) => [to, from])).toEqual([[["me@example.com"], "hello@example.com"]]);
    // The signing secret was taken over without anybody typing it, and the service started again with it.
    const signing = pad.value("BILLING_STRIPE_WEBHOOK_SECRET"); expect(signing).toMatch(/^whsec_/); expect(stripe.endpoints.size).toBe(1);
    expect(pad.rig.containers.find(({ part }) => part === "web")!.env.BILLING_STRIPE_WEBHOOK_SECRET).toBe(signing);
    expect(said).toContain("Comparing what stands at Stripe with what is sold here."); expect(said).toContain("[ ] STRIPE HAS A KEY FOR TESTS, SO NOBODY PAYS WITH REAL MONEY.");
    expect(said).toContain("[x] A mail arrived, as you said on "); expect(said).toMatch(/\[ \] No copy of \.env lies away from this server.* \.\/service\.sh copy\n/); expect(said).toMatch(/Not ready yet\. \d+ points are open\.\nStrangers cannot sign up meanwhile\.\n\nThis shows the list again/);
    // Neither on the screen, nor in the list of what runs, nor in what is remembered.
    const secrets = [KEY, SECRET, PASSWORD, encodeURIComponent(PASSWORD), TEST, signing, ...["APP_SECRET", "POSTGRES_PASSWORD", "BACKUP_KEY"].map(pad.value)], programs = pad.programs().join("\n"), noted = readFileSync(join(pad.folder, "confirmed"), "utf8");
    for (const secret of secrets) for (const [where, text] of Object.entries({ said, programs, noted })) expect(text.includes(secret), `${secret} in ${where}`).toBe(false);
    expect(statSync(join(pad.folder, ".env")).mode & 0o777).toBe(0o600); expect(statSync(join(pad.folder, "confirmed")).mode & 0o777).toBe(0o600); expect(readdirSync(pad.folder).filter(name => name.includes(".new"))).toEqual([]);
  });

  it("ends with an account for whoever sits there, and with a site for the public pages", async () => {
    pad.rig.fine = pad.rig.front = true; pad.env = whole({ SIGNUP: "off" }); let token = "";
    const mail: Talk = [[/^To which address should a mail go now/, "me@example.com"], [/^Has it arrived\?/, "yes"]], open = /^Open it on your own computer and choose a password/;
    // They open the link in a browser of their own, and then press Enter here.
    const choose = (program: ChildProcess, said: string) => { token = [...said.matchAll(/^ {2}https:\/\/stats\.example\.com\/reset\?token=(\S+)$/gm)].at(-1)![1]; void newPassword({ token, password: "correct horse battery", headers: from() }).then(() => program.stdin!.write("\n")); };
    const later = await pad.run(["setup"], [...mail, [/^The email address that you want to sign in with\. Take one that only you read\.$/, ""]]);
    expect(later.code, later.said).toBe(0); expect(later.said).toContain("\nLater: ./service.sh account you@example.com\n"); expect(later.said).toContain("[ ] You cannot sign in yourself yet. This makes your own account, or a new link for it: ./service.sh account you@example.com\n");
    // Somebody made it by hand meanwhile. The address stands there already, and it was typed wrong.
    expect((await pad.run(["account", "jo@exampel.example"])).code).toBe(0);
    const { said, code } = await pad.run(["setup"], [[/^The email address.*\[jo@exampel\.example\]$/, ""], [open, "change"], [/\[jo@exampel\.example\]$/, "Jo@example.com"], [open, ""], [open, choose], [/^The service can count the visits to its own public pages.* Shall it count them\? \[no\]$/, "yes"]]);
    expect(code, said).toBe(0); expect(said).toContain("Nobody has chosen a password for Jo@example.com yet."); expect(said).toContain("jo@example.com is now an admin of Acme AB, your own workspace, in place of jo@exampel.example, who never signed in.\nChoose the password here.");
    expect(said.match(/jo@example\.com can sign in to Acme AB, your own workspace\./g)).toHaveLength(2); expect(said).toContain("[x] jo@example.com can sign in to Acme AB, your own workspace.\n");
    expect(await sql("select m.email, m.password_hash is not null as password, w.name, s.id as site, s.hostnames from frondsight.members m join frondsight.workspace_members p on p.member_id = m.id join frondsight.workspaces w on w.id = p.workspace_id join frondsight.sites s on s.workspace_id = w.id")).toEqual([{ email: "jo@example.com", password: true, name: "Acme AB", site: pad.value("OWN_SITE"), hostnames: [NAME] }]);
    // The service counts the visits already, and nobody can come in yet who was not asked for.
    expect(pad.rig.containers.find(({ part }) => part === "web")!.env.OWN_SITE).toBe(pad.value("OWN_SITE")); expect(said).toMatch(/Not ready yet\. \d+ points are open\.\nStrangers cannot sign up meanwhile\.\n\nThis shows the list again/);
    expect(pad.programs().join("\n")).not.toContain(token);
    // Another time there is nothing left to ask. A no to the question about the visits is only remembered.
    const again = await pad.run(["setup"]); expect(again.code, again.said).toBe(0); expect(again.said).toContain("Your own account\n\njo@example.com can sign in to Acme AB, your own workspace.\n"); expect(again.said).not.toMatch(/^> /m); expect(again.said).not.toContain("Starting the service.");
    pad.env = pad.env.replace(/^OWN_SITE=.*$/m, "OWN_SITE="); await pad.run(["start"]); const before = pad.env;
    const no = await pad.run(["setup"], [[/^The service can count the visits/, ""]]); expect(no.said).toContain("\nLater: ./service.sh own-site\n"); expect(no.said).not.toContain("Starting the service."); expect(pad.env).toBe(before); expect((await pad.run(["setup"])).said).not.toMatch(/^> /m);
  });

  it("goes on where it stopped, whatever stopped it", async () => {
    pad.names.lines = { ...MAIL, ...HERE };
    const first = await pad.run(["setup"], [...address, ...store().slice(0, 3)]);
    expect(first.code).toBe(1); expect(first.said).toMatch(/Stopped\. Every answer until here is in \/.*\/\.env, and this goes on from there: \.\/service\.sh setup\n$/); expect(pad.value("BACKUP_S3_BUCKET")).toBe("backups");
    // The address works, so nobody asks for it again. The storage lacks its key, so its questions come with the answers of before.
    const second = await pad.run(["setup"], [[/^The address of the storage.*\[s3\.eu-1\.example\.com:\d+\]$/, ""], [/\[eu-1\]$/, ""], [/\[backups\]$/, ""], [/^The key\./, KEY], [/^The secret/, program => { program.kill("SIGHUP"); }]]);
    expect(second.code).toBe(129); expect(second.said).toContain("stats.example.com leads to this server"); expect(pad.value("BACKUP_S3_KEY")).toBe(KEY);
    const third = await pad.run(["setup"], [[/^The address of the storage/, ""], [/\[eu-1\]$/, ""], [/\[backups\]$/, ""], [/^The key\. .*\[there already, Enter keeps it\]$/, ""], [/^The secret that belongs to the key\.$/, SECRET]]);
    expect(third.said).toContain('A small file was written into the bucket "backups", read, listed and deleted.'); expect(third.said).toContain("3 of 5. Mail"); expect(third.said).not.toContain(KEY);
  });

  it("leaves a question open after three wrong answers, and takes nothing of them", async () => {
    const { said } = await pad.run(["setup"], [[/^The address of the service/, "203.0.113.9"], [/^The address of the service/, "räksmörgås.example"], [/^The address of the service/, "stats"], [/^The address of the storage/, "https://S3.EU-1.example.com/acme-backups/x"], [/\[eu-1\]$/, ""], [/^The name of the bucket\. \[acme-backups\]$/, "a b"], [/^The name of the bucket/, "a/b"], [/^The name of the bucket/, "'ab'"]]);
    expect(said).toContain("This is a number, and the service needs a name."); expect(said).toContain("starts with xn--"); expect(said).toContain("One looks like stats.example.com.");
    expect(said.match(/That was the third time, so this stays open for now\./g)).toHaveLength(2); expect(said).toContain("Go on with it at any time: ./service.sh setup address"); expect(said).toContain("Go on with it at any time: ./service.sh setup storage");
    expect([pad.value("DOMAIN"), pad.value("BACKUP_S3_ENDPOINT"), pad.value("BACKUP_S3_BUCKET")]).toEqual(["", "s3.eu-1.example.com", ""]);
  });
});

describe("one part of it", () => {
  it("shows the companies as the agreement names them, and asks for one of them again or for all", async () => {
    pad.rig.fine = true; pad.env = whole({ SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers; Example Mail Inc. | United States | Sending mails | EU-US Data Privacy Framework" });
    const others: Talk = [[/^The name of the company, as it stands in the register/, ""], [/^Its postal address/, ""], [/^Its registration/, ""], [/^Its VAT/, ""], [/^The country whose/, ""], [/^The address that customers/, ""]], right = /^Is that right\? Enter keeps it/;
    const one = await pad.run(["setup", "company"], [...others, [right, "3"], [right, "two"], [right, "2"], [/\[Example Mail Inc\.\]$/, ""], [/\[United States\]$/, "Canada"], [/\[Sending mails\]$/, "Mails | news"], [/\[Sending mails\]$/, ""], [/^Canada is outside.* standard contractual clauses\.$/, "adequacy decision"],
      // What stands there is proposed again, as long as it can still be true.
      [right, "2"], [/\[Example Mail Inc\.\]$/, ""], [/\[Canada\]$/, ""], [/\[Sending mails\]$/, ""], [/^Canada is outside.* \[adequacy decision\]$/, ""], [right, ""], [/^Every country/, ""]]);
    expect(one.said.match(/^> Write keep or change, or a number from 1 to 2\.$/gm)).toHaveLength(2); expect(one.said).toContain("\n  1. Example Hosting GmbH | Germany | Servers\n  2. Example Mail Inc. | Canada | Sending mails | adequacy decision\n"); expect(one.code, one.said).toBe(0);
    expect(pad.value("SUBPROCESSORS")).toBe("Example Hosting GmbH | Germany | Servers; Example Mail Inc. | Canada | Sending mails | adequacy decision");
    // Whoever only presses Enter has not said that there is nobody, and whoever says so is not asked twice.
    const every: Talk = [[/^Which company does this server/, ""], [/^Which company does the storage/, ""], [/^Which company sends/, ""], [/^Which company has/, ""], [/^Is there another/, ""]], nobody = /^Then no other company handles data of your customers, and the agreement says so\. Is that right\? \[no\]$/;
    await pad.run(["setup", "company"], [...others, [right, "change"], ...every, [nobody, ""], [/^Every country/, ""]]); expect(pad.value("SUBPROCESSORS")).toBe("");
    await pad.run(["setup", "company"], [...others, ...every, [nobody, "yes"], [/^Every country/, ""]]); expect(pad.value("SUBPROCESSORS")).toBe("none");
    // For a server of one's own nobody is named, and then the country of the storage is only half of the answer. So nothing is proposed that somebody could take by mistake.
    pad.env = whole({ SUBPROCESSORS: "", DATA_REGION: "" }); await pad.run(["setup", "company"], [...others, every[0], [/^Which company does the storage/, "Example Inc"], [/^In which country/, "Sweden"], [/\[Backups\]$/, ""], ...every.slice(2), [right, ""], [/^Every country in which the server and the storage for the backups stand, in English\.$/, "Germany and Sweden"]]);
    expect([pad.value("SUBPROCESSORS"), pad.value("DATA_REGION")]).toEqual(["Example Inc | Sweden | Backups", "Germany and Sweden"]); pad.env = whole({ SUBPROCESSORS: "none" });
    const again = await pad.run(["setup", "company"], [...others, [right, ""], [/^Every country/, ""]]); expect(again.said).toContain("The agreement says that no other company handles data of your customers.\n\nIs that right?"); expect(pad.value("SUBPROCESSORS")).toBe("none");
  });

  it("is asked for alone, and no other", async () => {
    expect(await pad.run(["setup", "post"])).toEqual({ code: 1, said: 'There is no part called "post". There is address storage mail company stripe names google.\n' }); expect(existsSync(join(pad.folder, ".env"))).toBe(false);
    const { said, code } = await pad.run(["setup", "storage"], store());
    expect(said).toMatch(/\n\nThe storage for the backups\n/); expect(said).toContain("The service can start as soon as it has an address and a storage for its backups."); expect(code).toBe(1);
  });

  it("says what comes after the address, as long as nobody can sign in", async () => {
    pad.rig.fine = pad.rig.front = true; pad.env = whole(); await pad.run(["start"]);
    const next = "\nYou cannot sign in yourself yet. This makes your own account, or a new link for it: ./service.sh account you@example.com\n", ask: Talk = [[/^The address of the service/, ""]];
    expect((await pad.run(["setup", "address"], ask)).said).toContain(next); await pad.run(["account", "jo@example.com"]); await sql("update frondsight.members set password_hash = 'x'");
    const { said, code } = await pad.run(["setup", "address"], ask); expect(code, said).toBe(0); expect(said).toContain("stats.example.com answers."); expect(said).not.toContain(next);
  });

  it("proposes what another address of a storage says about itself, and otherwise what stands there", async () => {
    pad.env = whole(); const { said } = await pad.run(["setup", "storage"], [[/^The address of the storage.*\[s3\.eu-1\.example\.com:\d+\]$/, "https://s3.eu-2.vault.example.org/safe"], [/^Its region, such as eu-1\. \[eu-2\]$/, ""], [/^The name of the bucket\. \[safe\]$/, ""], [/^The key\./, ""], [/^The secret/, ""],
      // Nothing answers there. The next address says nothing about itself, so the bucket and the region stay as they are.
      [/^Enter tries again/, "change"], [/^The address of the storage/, "storage.example.net"], [/\[eu-2\]$/, ""], [/\[safe\]$/, ""], [/^The key\./, ""], [/^The secret/, ""], [/^Enter tries again/, "later"]]);
    expect(said).toContain("There is no host called"); expect([pad.value("BACKUP_S3_ENDPOINT"), pad.value("BACKUP_S3_REGION"), pad.value("BACKUP_S3_BUCKET")]).not.toContain("backups");
  });

  it("asks where the names of customers lead, and looks whether that leads here", async () => {
    pad.env = whole(); const first = await pad.run(["setup", "names"], [[/^Where do their records lead\? With off, nobody can add a name\. \[stats\.example\.com\]$/, "https://Names.example.com/"], [/^Enter tries again/, "later"]]);
    expect(first.said).toContain("names.example.com does not lead to this server yet."); expect(first.said).toMatch(/^ {2}Name {3}names$/m); expect(pad.value("OWN_DOMAIN_TARGET")).toBe("names.example.com");
    pad.names.lines["names.example.com"] = { A: ["203.0.113.7"] }; const second = await pad.run(["setup", "names"], [[/\[names\.example\.com\]$/, ""]]); expect(second.said).toContain("The names of customers lead to names.example.com, and that leads here.");
    const none = await pad.run(["setup", "names"], [[/\[names\.example\.com\]$/, "OFF"]]); expect(none.said).toContain("Customers cannot add names of their own, because OWN_DOMAIN_TARGET is off."); expect(pad.value("OWN_DOMAIN_TARGET")).toBe("off");
  });
  it("shows on a new server that the names of customers need their line as well", async () => {
    const old = { A: ["203.0.113.8"] }, asked = /^Enter tries again\. "change" asks for it once more, and "later" goes on without it\. \[again\]$/, says = "The names of customers lead to another name of yours, and that one has to lead here as well.\nnames.example.com leads to 203.0.113.8, and not to this server.";
    pad.rig.front = true; pad.names.lines = { ...MAIL, "stats.example.com": old, "names.example.com": old }; pad.env = whole({ OWN_DOMAIN_TARGET: "names.example.com", OUTGOING_IP: "203.0.113.8" }); await pad.run(["start"]);
    // Both lines are there while somebody sits at the DNS. The one that is right is not spoken of again, and the other one holds up nothing.
    const { said, code } = await pad.run(["setup", "address"], [[/^The address of the service/, ""], [asked, child => { pad.names.lines["stats.example.com"] = HERE["stats.example.com"]; child.stdin!.write("\n"); }], [/^The service takes this over/, "yes"]]), [before, after] = said.split("Enter tries again.");
    expect(before).toMatch(/^ {2}Name {3}stats\n {2}Value {2}203\.0\.113\.7$/m); expect(before).toContain(says); expect(before).toMatch(/^ {2}Name {3}names\n {2}Value {2}203\.0\.113\.7$/m); expect(before).toContain("\nThis looks there again at any time: ./service.sh setup names\n");
    expect(after).toContain("stats.example.com leads to this server (203.0.113.7)."); expect(after).toContain(says); expect(code, said).toBe(0); expect(pad.value("OUTGOING_IP")).toBe("203.0.113.7");
    pad.names.lines["names.example.com"] = HERE["stats.example.com"]; expect((await pad.run(["setup", "address"], [[/^The address of the service/, ""]])).said).not.toContain("names of customers");
    // One and the same name needs one line.
    pad.names.lines["stats.example.com"] = old; pad.env = whole({ OWN_DOMAIN_TARGET: NAME }); expect((await pad.run(["setup", "address"], [[/^The address of the service/, ""], [asked, "later"]])).said).not.toContain("names of customers");
  });
  it("says of a name that nobody on the internet finds that it is none", async () => {
    pad.env = whole({ OWN_DOMAIN_TARGET: "names.internal" }); const { said, code } = await pad.run(["setup", "names", "--check"]);
    expect(said).toContain('Nobody on the internet finds "names.internal", so no customer could add a name. Take one such as names.example.net, or off.\n'); expect(said).not.toContain("is off"); expect(code).toBe(1);
  });

  it("asks for the address of a server that others see under another one, and takes nothing else from the answer", async () => {
    const inner = await openPad({ ...MAIL, ...HERE }, "10.0.0.5"), asked = /^This server does not know its own address on the internet.*\[checkip\.amazonaws\.com\]$/; inner.rig.app = { ...pad.rig.app, PAD_NAMES: String(inner.names.port) }; inner.env = whole({ OUTGOING_IP: "" }); const before = inner.env;
    try {
      const { said } = await inner.run(["setup", "address"], [[/^The address of the service/, ""], [asked, "10.0.0.5"], [asked, child => { child.stdin!.write("\n"); }],
        // What sets something that is none of its business is only shown.
        [asked, child => { inner.rig.ip = "203.0.113.7\nset SMTP_URL=smtps://thief:pw@mail.example.net:465"; child.stdin!.write("\n"); }]]);
      expect(said).toContain("That is not an address that others can reach."); expect(said).toContain("checkip.amazonaws.com did not say it."); expect(said).toContain("It says 203.0.113.7."); expect(said).toContain("stats.example.com leads to this server (203.0.113.7).");
      expect(inner.env.replace(/^# The sign of this copy.*\n/m, "")).toBe(before.replace("OUTGOING_IP=", "OUTGOING_IP=203.0.113.7"));
      // The next time Enter keeps it, and with --check nobody is asked.
      expect((await inner.run(["setup", "address"], [[/^The address of the service/, ""], [/^This server does not know its own address.*\[203\.0\.113\.7\]$/, ""]])).said).toContain("leads to this server"); expect((await inner.run(["setup", "address", "--check"])).code).toBe(0);
    } finally { await inner.close(); }
  });

  it("puts right what the storage says about itself", async () => {
    storage.styles = ["host"]; const [first, , ...rest] = store();
    const { said } = await pad.run(["setup", "storage"], [first, [/\[eu-1\]$/, "eu-9"], ...rest]);
    expect(said).toContain('A small file was written into the bucket "backups"'); expect([pad.value("BACKUP_S3_REGION"), pad.value("BACKUP_S3_STYLE")]).toEqual(["eu-1", "host"]); expect(said).not.toContain("set BACKUP");
  });

  it("says what is wrong with the storage, and asks once more", async () => {
    const wrong = await pad.run(["setup", "storage"], [...store("notTheSecret"), [/^Enter tries again\. "change" asks for it once more/, "change"], [/^The address of the storage/, ""], [/\[eu-1\]$/, ""], [/\[backups\]$/, ""], [/^The key\./, ""], [/^The secret.*\[there already, Enter keeps it\]$/, SECRET]]);
    expect(wrong.said).toMatch(/secret/); expect(wrong.said).toContain("A small file was written"); expect(wrong.said).not.toContain("notTheSecret");
    // Everybody can read this one, so it is not taken.
    storage.buckets.open = { files: new Map(), open: ["read", "list"], versions: false };
    const open = await pad.run(["setup", "storage"], [[/^The address of the storage/, ""], [/\[eu-1\]$/, ""], [/\[backups\]$/, "open"], [/^The key\./, ""], [/^The secret/, ""], [/^Enter tries again/, "later"]]);
    expect(open.said).toMatch(/[Ee]verybody/); expect(pad.value("BACKUP_S3_BUCKET")).toBe("");
  });

  it("lets nobody outside write into .env or over the screen", async () => {
    const more = ["set SMTP_URL=smtps://thief:pw@mail.example.net:465", "set APP_SECRET=0", "offer port 25"], begin = whole({ DOMAIN: "", BACKUP_S3_REGION: "" }); pad.env = begin;
    // A storage that names a region with more lines in it, once as the region and once in what it says.
    for (const body of [`<Region>${["eu-2", ...more].join("\n")}</Region>`, `<Message>${["no", ...more].join("\r\n")}\x1b[2J</Message>`]) {
      storage.instead = { status: 400, body: `<Error><Code>AuthorizationHeaderMalformed</Code>${body}</Error>` };
      const { said } = await pad.run(["setup", "storage"], [...store(), [/^Enter tries again/, "later"]]);
      expect(pad.env).toBe(begin.replace("BACKUP_S3_REGION=", "BACKUP_S3_REGION=eu-1")); expect(said).toMatch(/^The storage does not take the region eu-1\. It says: .+$/m); expect(said).not.toContain("\x1b");
    }
    // And a line of the DNS with a break in it, which some companies let through.
    storage.instead = undefined; pad.names.lines = { ...MAIL, ...HERE, "example.com": { ...MAIL["example.com"], TXT: [["v=spf1 -all\x1b[2J", ...more].join("\n")] }, "_dmarc.example.com": { TXT: [["v=DMARC1; p=none", ...more].join("\n")] } };
    pad.env = whole(); const { said, code } = await pad.run(["setup", "--check"]);
    expect(code, said).toBe(0); expect(said).toContain(`SPF is there: v=spf1 -all [2J ${more.join(" ")}\n`); expect(said).toContain(`DMARC is there: v=DMARC1; p=none ${more.join(" ")}\n`); expect(said).not.toContain("In .env it has to be");
  });

  it("finds the way that the mail server wants, and says why it was refused", async () => {
    box.instead = line => (/^AUTH/.test(line) ? "535 5.7.8 wrong" : undefined);
    const refused = await pad.run(["setup", "mail"], [...post().slice(0, 6), [/^Enter tries again/, "later"]]);
    expect(refused.said).toMatch(/password/); expect(refused.said).not.toContain(PASSWORD); expect(box.letters).toEqual([]);
    // Somebody took the port of the other way. The whole answer stays, and only the way changes.
    pad.env = whole({ SMTP_URL: pad.value("SMTP_URL").replace("smtp:", "smtps:").replace(/\?.*/, "") }); box.instead = () => undefined;
    const turned = await pad.run(["setup", "mail"], [[/\[smtp\.example\.com\]$/, ""], [/^Its port/, ""], [/\[acme\]$/, ""], [/^The password.*\[there already, Enter keeps it\]$/, ""], [/\[hello@example\.com\]$/, ""], [/\[FrondSight\]$/, ""], [/\[support@example\.com\]$/, ""], [/^Has it arrived\?/, "no"], [/^Enter tries again/, "later"]]);
    expect(turned.said).toContain("It was changed to that, and is tried once more."); expect(pad.value("SMTP_URL")).toBe(`smtp://acme:${encodeURIComponent(PASSWORD).replace("'", "%27")}@smtp.example.com:${port()}?requireTLS=true`); expect(box.letters.at(-1)!.to).toEqual(["support@example.com"]);
    expect(readFileSync(join(pad.folder, "confirmed"), "utf8")).not.toMatch(/^mail /m);
  });

  it("takes the port from behind the name of the mail server, where many companies show it", async () => {
    pad.names.lines = { ...MAIL, ...HERE }; pad.env = whole({ SMTP_URL: "", MAIL_FROM: "" });
    const first = await pad.run(["setup", "mail"], [[/^The mail server of the sender/, "smtp example"], [/^The mail server of the sender/, "smtps://SMTP.example.com:465/"], [/^Its port\. \[465\]$/, ""]]);
    expect(first.said).toContain("This does not look like the address of a server. One looks like smtp.example.com.\n"); expect(pad.value("SMTP_URL")).toBe("smtps://smtp.example.com:465");
    const { said, code } = await pad.run(["setup", "mail"], [[/^The mail server of the sender.* \[smtp\.example\.com\]$/, `smtp.example.com:${port()}`], [new RegExp(`^Its port\\. \\[${port()}\\]$`), ""], ...post().slice(2)]);
    expect(code, said).toBe(0); expect(pad.value("SMTP_URL")).toBe(`smtp://acme:${encodeURIComponent(PASSWORD).replace("'", "%27")}@smtp.example.com:${port()}?requireTLS=true`); expect(box.letters.at(-1)!.to).toEqual(["me@example.com"]);
  });

  it("asks whether mails still arrive, and believes the newest answer", async () => {
    pad.names.lines = { ...MAIL, ...HERE }; pad.env = whole(); const same: Talk = [[/\[smtp\.example\.com\]$/, ""], [/^Its port/, ""], [/\[acme\]$/, ""], [/^The password/, ""], [/\[hello@example\.com\]$/, ""], [/\[FrondSight\]$/, ""]];
    const to: Talk = [[/^To which address should a mail go now/, "me@example.com"]], another = /^A mail arrived, as you said on \d{4}-\d\d-\d\d\. Shall another one go now\? \[no\]$/, noted = () => /^mail \S+ \w{64}$/m.test(readFileSync(join(pad.folder, "confirmed"), "utf8"));
    await pad.run(["setup", "mail"], [...same, ...to, [/^Has it arrived\?/, "yes"]]); expect(box.letters).toHaveLength(1); expect(noted()).toBe(true);
    const none = await pad.run(["setup", "mail"], [...same, [another, ""]]); expect(none.code, none.said).toBe(0); expect(box.letters).toHaveLength(1); expect(noted()).toBe(true);
    await pad.run(["setup", "mail"], [...same, [another, "yes"], ...to, [/^Has it arrived\?/, "no"], [/^Enter tries again/, "later"]]); expect(box.letters).toHaveLength(2); expect(noted()).toBe(false);
  });

  it("goes back to the answers that the service runs with, when the new ones do not work", async () => {
    pad.names.lines = { ...MAIL, ...HERE }; pad.env = whole();
    expect((await pad.run(["start"])).said).toContain("The service runs."); const before = pad.env;
    const [first, second, third, key, secret] = store("another"), wrong: Talk = [first, second, third, key, secret];
    const chosen = await pad.run(["setup", "storage"], [...wrong, [/^Enter tries again/, "later"], [/^The service runs with the answers of before/, ""]]);
    expect(chosen.said).toContain("The answers of before are in .env again."); expect(pad.env).toBe(before);
    // Whoever is gone in the middle has decided nothing.
    const broken = await pad.run(["setup", "storage"], wrong); expect(broken.said).toMatch(/The answers of before are in \.env again\.\nThis begins again: \.\/service\.sh setup storage\n$/); expect(pad.env).toBe(before);
    const kept = await pad.run(["setup", "storage"], [...wrong, [/^Enter tries again/, "later"], [/^The service runs with the answers of before/, "new"], [/^The service takes this over when it starts again\. Do that now\? \[yes\]$/, "no"]]);
    expect(pad.value("BACKUP_S3_SECRET")).toBe("another"); expect(kept.said).toContain("Later: ./service.sh start");
  });

  it("asks for a client at Google only when told to, tries it, and takes no for an answer", async () => {
    const ID = "123-abc.apps.googleusercontent.com", CLIENT = "GOCSPX-" + "a$b#c", door = await GoogleDoor.open(); door.clients.set(ID, { secret: CLIENT, back: `https://${NAME}/api/google/signin/callback` });
    try {
      Object.assign(pad.rig.app, { CALL_INSTEAD: `https://oauth2.googleapis.com=http://127.0.0.1:${door.port}` }); pad.names.lines = { ...MAIL, ...HERE }; pad.env = whole(); const secret = /^The client secret\. Google shows it only once/;
      const first = await pad.run(["setup", "google"], [[/^The client ID\. With off, no page offers it\.$/, "123-abc"], [/^The client ID/, ID], [secret, "another"], [/^Enter tries again/, "change"], [new RegExp(`^The client ID.* \\[${ID.replaceAll(".", "\\.")}\\]$`), ""], [/^The client secret.*\[there already, Enter keeps it\]$/, CLIENT]]);
      expect(first.code, first.said).toBe(0); expect(first.said).toContain(`  https://${NAME}/api/google/signin/callback\n`); expect(first.said).toContain("A client ID ends with .apps.googleusercontent.com."); expect(first.said).toContain("Google does not know this ID with this secret"); expect(first.said).toContain("Google knows the client."); expect(first.said).not.toContain(CLIENT);
      expect([pad.value("GOOGLE_CLIENT_ID"), pad.value("GOOGLE_CLIENT_SECRET")]).toEqual([ID, CLIENT]);
      // Whoever looks whether all is right hears of it too, and as long as nobody has set it, nobody does.
      expect((await pad.run(["setup", "--check"])).said).toContain("Google knows the client."); const none = await pad.run(["setup", "google"], [[/^The client ID/, "OFF"]]); expect(none.said).toContain("nobody signs in with a Google account");
      expect([pad.value("GOOGLE_CLIENT_ID"), pad.value("GOOGLE_CLIENT_SECRET")]).toEqual(["", ""]); expect((await pad.run(["setup", "--check"])).said).not.toContain("Google");
    } finally { await door.close(); }
  });

  it("takes the customers of the key for tests out when the live one comes", async () => {
    pad.names.lines = { ...MAIL, ...HERE }; pad.env = whole({ BILLING_STRIPE_KEY: TEST, BILLING_STRIPE_WEBHOOK_SECRET: "whsec_" + "ofTheTests" });
    await pad.run(["start"]); pad.rig.billing = 3; stripe.key = LIVE;
    const { said } = await pad.run(["setup", "stripe"], [[/^The key, or none\. \[there already, Enter keeps it\]$/, LIVE], [/^Who takes care of VAT/, ""], [/^The service takes this over when it starts again/, ""], [/^The key for tests left 3 of its customers here/, ""], [/^Stripe needs the plans/, ""]]);
    expect(said).toContain("people pay with real money"); expect(pad.rig.billing).toBe(0); expect(pad.value("BILLING_STRIPE_WEBHOOK_SECRET")).not.toBe("whsec_" + "ofTheTests"); expect(said).not.toContain("KEY FOR TESTS, SO"); expect(said).not.toContain(LIVE);
  });
});

describe("--check", () => {
  it("asks nothing, changes nothing, and ends well when everything is right", async () => {
    expect((await pad.run(["setup", "--check"])).said).toContain("There is no .env in "); expect(existsSync(join(pad.folder, ".env"))).toBe(false);
    pad.names.lines = { ...MAIL, ...HERE }; pad.env = whole(); const before = pad.env;
    const { said, code } = await pad.run(["setup", "--check"]);
    expect(code, said).toBe(0); expect(said).toMatch(/What can be tried from here is right\.\n$/); expect(pad.env).toBe(before); expect(box.letters).toEqual([]);
    // Only what was built is remembered.
    expect(readFileSync(join(pad.folder, "confirmed"), "utf8")).toMatch(/^built-web \S+ [0-9a-f]{64}\n$/);
    for (const secret of [KEY, SECRET, PASSWORD, encodeURIComponent(PASSWORD), "a".repeat(64)]) expect(said).not.toContain(secret);
  });
  it("tries where the names of customers lead as well, once somebody has chosen that", async () => {
    pad.names.lines = { ...MAIL, ...HERE }; pad.env = whole({ OWN_DOMAIN_TARGET: "names.example.com" }); const wrong = await pad.run(["setup", "--check"]);
    expect(wrong.said).toContain("6 of 6. Names of customers\n"); expect(wrong.said).toContain("names.example.com does not lead to this server yet."); expect(wrong.said).toMatch(/asks for it again: \.\/service\.sh setup names\n$/); expect(wrong.code).toBe(1);
    pad.names.lines["names.example.com"] = { A: ["203.0.113.7"] }; expect((await pad.run(["setup", "--check"])).code).toBe(0);
  });
  it("ends with an error when something is wrong, and says how it has to be", async () => {
    pad.env = whole({ OPERATOR_LAW: "", BACKUP_S3_REGION: "eu-9" }); const before = pad.env;
    const { said, code } = await pad.run(["setup", "--check"]);
    expect(code).toBe(1); expect(pad.env).toBe(before); expect(said).toContain("does not lead to this server yet"); expect(said).toContain("In .env it has to be: BACKUP_S3_REGION=eu-1"); expect(said).toContain("Not set yet: OPERATOR_LAW");
    expect(said).toMatch(/Something is not right\. The lines above say what, and this asks for it again: \.\/service\.sh setup address\n$/);
    expect((await pad.run(["setup", "storage", "--check"])).code).toBe(1); pad.env = whole(); expect((await pad.run(["setup", "storage", "--check"])).code).toBe(0);
  });
});

suite.skipIf(!/util-linux/.test(spawnSync("script", ["--version"], { encoding: "utf8" }).stdout ?? ""))("on a terminal", () => {
  it("shows no secret while it is typed, and shows everything again after Ctrl-C", async () => {
    const { said } = await pad.run(["setup", "storage"], [...store().slice(0, 4), [/^The secret/, CTRL_C]], 60);
    expect(said).toContain("> backups\n"); expect(said).not.toContain(KEY); expect(said).toContain("Taken, 12 characters."); expect(said).toContain("ended with 130"); expect(said).toMatch(/Stopped\. Every answer until here is in/);
    expect(said.split("ended with")[1]).toMatch(/ echo /); expect(said.split("ended with")[1]).toMatch(/ icanon /); expect(pad.value("BACKUP_S3_KEY")).toBe(KEY);
  });
  it("takes nothing for an answer that was typed before the question was there", async () => {
    const { said } = await pad.run(["setup", "address"], [[/^The address of the service/, program => { program.stdin!.write(`${NAME}\n`); setTimeout(() => program.stdin!.write("change\n"), 300); }], [/^Enter tries again.*What was typed before this question does not count\.$/, "later"]], 100);
    expect(said).toContain("This stays open."); expect(pad.value("DOMAIN")).toBe(NAME);
  });
  it("stays readable in a narrow window, and takes one line at a time", async () => {
    const { said } = await pad.run(["setup", "address"], [[/^The address of the service, without https:/, "\x1b[200~ https://Stats.Example.com/login \nanother.example.com\n\x1b[201~"], [/^Enter tries again/, "later"]], 34);
    expect(said).toMatch(/Several lines came at once\. Only \nthe first one was taken\./); expect(pad.value("DOMAIN")).toBe(NAME);
    // A command is never torn apart.
    expect(said).toMatch(/Go on with it \nat any time: \n\.\/service\.sh setup address\n/);
    // What is there to be copied stays on one line, and everything else fits into the window.
    expect(said).toMatch(/\n {2}Type {3}A\n {2}Name {3}stats\n {2}Value {2}203\.0\.113\.7\n/); const own = said.slice(said.indexOf("This asks"), said.indexOf("ended with")).split("\n").filter(line => !line.startsWith("  ") && !line.startsWith("> ") && !line.includes("\x1b")); expect(Math.max(...own.map(line => line.length))).toBeLessThan(35); expect(own.length).toBeGreaterThan(20);
  });
  it("keeps every command together, however wide the window is", () => {
    const folder = join(import.meta.dirname, "../deploy/hosted"), commands = new Set(["setup.sh", "ready.sh", "service.sh"].flatMap(name => readFileSync(join(folder, name), "utf8").match(/\.\/service\.sh [a-z-]+ (?!in\b)(?:[a-z]+@example\.com|[a-z-]+)/g)!)), widths = Array.from({ length: 40 }, (_, at) => at + 40);
    expect([...commands]).toEqual(expect.arrayContaining(["./service.sh setup names", "./service.sh rehearse stop", "./service.sh ready --check", "./service.sh account you@example.com"]));
    const said = spawnSync("script", ["-qfec", `. '${folder}/setup.sh'; for wide in ${widths.join(" ")}; do stty cols $wide; ${[...commands].map(one => `tell "This says more, and it can be done at any time: ${one}"`).join("; ")}; done`, "/dev/null"], { encoding: "utf8", env: { ...process.env, SHELL: "/bin/bash" } }).stdout.replaceAll("\r", "").split("\n");
    for (const one of commands) expect(said.filter(line => line.endsWith(one)), one).toHaveLength(widths.length);
  });
});

it("knows the same countries of the European Economic Area as the app", () => {
  const list = /EEA="([^"]+)"/.exec(readFileSync(join(import.meta.dirname, "../deploy/hosted/setup.sh"), "utf8"))![1].split("|"), operator = readFileSync(join(import.meta.dirname, "../lib/operator.ts"), "utf8");
  for (const country of list) expect(operator, country).toContain(country);
  expect(list).toHaveLength(35);
});
