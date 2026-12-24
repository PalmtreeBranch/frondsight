import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe as suite, expect, it } from "vitest";
import { hostedOn, reset, sql } from "./helpers.ts";
import { openPad, type Pad, type Talk } from "./pad.ts";

/** The scripts are for a server with Linux, and use what is there. */
const describe = suite.skipIf(process.platform !== "linux");
/** What is still missing before the first customer, and the copy of .env. The settings are never tried for real here, which launch-setup.test.ts does. */
const SETTINGS = {
  DOMAIN: "stats.example.com", APP_SECRET: "a".repeat(64), POSTGRES_PASSWORD: "b".repeat(64), BACKUP_KEY: "c".repeat(64), BACKUP_S3_ENDPOINT: "s3.eu-1.example.com", BACKUP_S3_REGION: "eu-1", BACKUP_S3_BUCKET: "backups", BACKUP_S3_KEY: "key", BACKUP_S3_SECRET: "secretOfTheStorage", BACKUP_DAYS: "35",
  SMTP_URL: "smtps://acme:secretOfTheMail@smtp.example.com:465", MAIL_FROM: "FrondSight <hello@example.com>", OPERATOR_NAME: "Acme AB", OPERATOR_ADDRESS: "Example Street 1", OPERATOR_NUMBER: "none", OPERATOR_VAT: "none", OPERATOR_LAW: "Sweden",
  SUPPORT_EMAIL: "support@example.com", DATA_REGION: "Germany", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers; Example Mail AB | Sweden | Sending mails", BILLING_STRIPE_KEY: "none", OUTGOING_IP: "203.0.113.7", OWN_DOMAIN_TARGET: "off",
};
let pad: Pad, off: () => void;
const write = (over: Record<string, string> = {}) => { pad.env = `# A remark\n${Object.entries({ ...SETTINGS, ...over }).map(([name, value]) => `${name}="${value}"\n`).join("")}`; }, sign = () => /^# The sign of this copy is (\w{4}-\w{4})\./m.exec(pad.env)?.[1];
const day = new Date().toISOString().slice(0, 10), before = (days: number) => new Date(Date.now() - days * 86_400_000);
/** A run may go on past midnight. What it calls today by then is still the day on which it began. */
const told = (text: string) => text.replaceAll(new Date().toISOString().slice(0, 10), day);
beforeEach(async () => {
  pad = await openPad({ "example.com": { NS: ["ns.example.com"], TXT: ["v=spf1 include:_spf.sender.example -all"] }, "ns.example.com": { A: ["127.0.0.1"] }, "_dmarc.example.com": { TXT: ["v=DMARC1; p=none"] }, "_domainkey.example.com": { TXT: ["o=~"] } });
  pad.rig.app = { NODE_OPTIONS: `--import ${join(import.meta.dirname, "pad-names.ts")} --no-warnings`, PAD_NAMES: String(pad.names.port), DATABASE_URL: process.env.TEST_DATABASE_URL! }; write();
  off = hostedOn(); await reset();
});
afterEach(async () => { off(); await pad.close(); });
const points: Talk = [[/^Another service asks for https:\/\/stats\.example\.com\/api\/health and/, "yes"], [/^Somebody reads what comes to support@example\.com every day/, "yes"], [/^DATA_REGION and SUBPROCESSORS are true.*: Example Hosting GmbH, Example Mail AB\. Is that so\? \[no\]$/, "yes"], [/^What Annex III of/, "yes"], [/^You have read https:\/\/stats\.example\.com\/terms/, "yes"], [/^You have decided whether you need a data protection officer/, "yes"], [/^A second person can do all of this/, "yes"]];

describe("ready", () => {
  it("says so only when nothing is missing, and then without asking again", async () => {
    await pad.run(["start"]);
    const first = await pad.run(["ready", "--check"]);
    expect(first.code).toBe(1);
    for (const line of ["[x] Every setting is there.", "[ ] There is no certificate for stats.example.com yet.", "[ ] You cannot sign in yourself yet. This makes your own account, or a new link for it: ./service.sh account you@example.com", "[x] The server lets in only what it has to, takes keys and no passwords, and installs security updates by itself.", "[ ] Nobody has said yet that a mail arrived. This sends one: ./service.sh setup mail", "[x] SPF, DKIM and DMARC are there, so others trust the mails.", "[ ] There is no backup in the storage yet. This makes one now: ./service.sh backup",
      "[ ] No backup was ever brought back from this storage, so nobody knows whether that works. This tries it, next to the service: ./service.sh rehearse", "[ ] No copy of .env lies away from this server, as far as anybody has said here. This shows how to get one: ./service.sh copy", "[x] There are no plans, so nobody pays and nobody has a limit."]) expect(first.said).toContain(`${line}\n`);
    expect(first.said).toMatch(/Not ready yet\. 14 points are open\.\nStrangers can sign up all the same\. This keeps them out: \.\/service\.sh signup off\n$/);

    // What a program can find out comes to pass, one after the other, and the rest is said once.
    pad.rig.front = true; pad.rig.backups = [Math.floor(before(.2).getTime() / 1000)]; pad.rig.database = true;
    await pad.run(["account", "jo@example.com"]); await sql("update frondsight.members set password_hash = 'x'");
    expect((await pad.run(["rehearse"])).said).toContain("The copy was ready after"); await pad.run(["rehearse", "stop"]); await pad.run(["copy"], [[/^Which sign stands in the last line of your copy\?/, (sign() ?? "none").replace("-", " ")]]);
    // Confirming that a mail arrived, and an update while page views come in, are tested where they happen.
    const noted = join(pad.folder, "confirmed"), sums = readFileSync(noted, "utf8"); writeFileSync(noted, `${sums}views ${day} -\n`);
    const second = await pad.run(["ready"], points);
    expect(second.code).toBe(1); expect(second.said).toMatch(/Not ready yet\. One point is open\.\nStrangers can/); expect(second.said).toContain("[x] jo@example.com can sign in to Acme AB, your own workspace.\n"); expect(second.said).toContain("[ ] Nobody has said yet that a mail arrived.");
    writeFileSync(noted, readFileSync(noted, "utf8") + `mail ${day} ${await sum(["SMTP_URL", "MAIL_FROM"])}\n`);
    const third = await pad.run(["ready"]); expect(third.said).toMatch(/\nReady\.\n$/); expect(third.code).toBe(0); expect(told(third.said)).toContain(`every day, also when you are away. You said so on ${day}.`); expect(third.said).not.toContain("[ ]");
    expect((await pad.run(["ready", "--check"])).code).toBe(0); expect(statSync(noted).mode & 0o777).toBe(0o600); expect(told(readFileSync(noted, "utf8"))).toContain(`ready ${day} -\n`);

    // What was said about one address says nothing about another one.
    write({ SUPPORT_EMAIL: "help@example.com" }); const changed = await pad.run(["ready", "--check"]);
    expect(changed.said).toContain("[ ] Somebody reads what comes to help@example.com every day"); expect(changed.said).toContain("[ ] You have read https://stats.example.com/terms"); expect(changed.said).toContain("[x] DATA_REGION and SUBPROCESSORS are true"); expect(changed.said).toContain("[ ] Something has changed since the last start."); expect(told(changed.said)).toContain(`[ ] Your copy of .env from ${day} is older than the settings.`);
    for (const secret of ["secretOfTheStorage", "secretOfTheMail", "a".repeat(64), "b".repeat(64), "c".repeat(64)]) for (const text of [first.said, second.said, third.said, changed.said, pad.programs().join("\n"), readFileSync(noted, "utf8")]) expect(text).not.toContain(secret);
  });

  it("says when something for the public pages does nothing, and nothing about what nobody has filled in", async () => {
    await pad.run(["start"]); const about = "[ ] Something for the public pages stands in .env and does nothing:\n", heard = async () => (await pad.run(["ready", "--check"])).said;
    expect(await heard()).not.toContain(about);
    write({ EXAMPLE_LINK: "https://stats.example.com/share/abcDEF123456", STATUS_URL: "https://status.example.net", OPERATOR_LETTER: "I'm Jo.\\n\\nIt costs \\$5." }); expect(await heard()).not.toContain(about);
    write({ EXAMPLE_LINK: "https://stats.example.com/share/abcDEF123456", STATUS_URL: "https://stats.example.com/status" });
    const wrong = await heard(); expect(wrong).toContain(`${about}STATUS_URL is left out. `); write({ DEMO: "maybe" }); expect(await heard()).toContain(`${about}DEMO is left out. It has to be on or off.`); write({ DEMO: "on" }); expect(await heard()).not.toContain(about); expect(wrong).not.toContain("EXAMPLE_LINK"); expect(wrong).toContain("[x] Every setting is there.\n");
  });

  it("sees a server that is open, and backups that have stopped", async () => {
    await pad.run(["start"]); const age = Math.floor(before(3).getTime() / 1000); pad.rig.backups = [age - 86_400, age]; pad.rig.published = "0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp\n127.0.0.1:3100->3000/tcp\n0.0.0.0:6379->6379/tcp, [::]:6379->6379/tcp";
    pad.says("sshd", "port 22\npasswordauthentication yes\nkbdinteractiveauthentication no"); pad.says("apt-config", ""); pad.says("free", "Mem: 1 1 1\nSwap: 0 0 0");
    writeFileSync(join(pad.folder, "confirmed"), `rehearse ${before(100).toISOString().slice(0, 10)} ${await sum(["BACKUP_S3_ENDPOINT", "BACKUP_S3_REGION", "BACKUP_S3_BUCKET", "BACKUP_S3_KEY", "BACKUP_S3_SECRET", "BACKUP_S3_FOLDER", "BACKUP_KEY"])}\n`);
    const { said } = await pad.run(["ready", "--check"]);
    expect(said).toContain("[ ] The server is not as it should be. People can sign in with a password, and programs try passwords all day. Security updates do not install themselves. There is no swap,"); expect(said).not.toMatch(/port (80|443|3100)\b/);
    // The firewall and server.sh do nothing about what Docker opens.
    expect(said).toContain("[ ] A container publishes port 6379 to everybody, and no firewall of this server keeps people out. Publish it on 127.0.0.1 only, or take it away.\n");
    expect(said).toMatch(/\[ \] The last backup is from \d{4}-\d\d-\d\d \d\d:\d\d UTC, and there should be one every night\./);
    // A storage that cannot be asked is not an empty one.
    pad.rig.deaf = true; const { said: deaf } = await pad.run(["ready", "--check"]); pad.rig.deaf = false;
    expect(deaf).toContain("[ ] The storage for the backups does not answer as it should, so nobody knows whether there is a backup. This shows what is wrong: ./service.sh status\n"); expect(deaf).not.toContain("There is no backup"); expect(said).toMatch(/\[ \] A backup was last brought back on \d{4}-\d\d-\d\d\. Try it every three months/);
    // Whoever is not root cannot see all of it, and is asked for it in place of a guess.
    pad.says("sshd", undefined); pad.says("apt-config", 'APT::Periodic::Unattended-Upgrade "1";'); pad.says("free", "Swap: 1 0 1"); pad.rig.published = "";
    const { said: asked } = await pad.run(["ready", "--check"]); expect(asked).toContain("[ ] The server lets in only ports 22, 80 and 443, takes keys and no passwords, and installs security updates by itself."); expect(asked).not.toContain("The server is not as it should be");
  });
  it("knows which programs others can reach, with a firewall and without one, also before the service has ever run", async () => {
    const LISTEN = ["0.0.0.0:22", "[::]:22", "127.0.0.1:5432", "[::1]:5432", "0.0.0.0:9100", "*:9200", "0.0.0.0:6005"].map(at => `LISTEN 0 128 ${at} 0.0.0.0:*`).join("\n"), RULES = "22/tcp                     ALLOW IN    Anywhere\n80/tcp                     ALLOW IN    Anywhere\n443/tcp                    ALLOW IN    Anywhere";
    const wall = (rules: string, first = "deny") => pad.says("ufw", `Status: active\nLogging: on (low)\nDefault: ${first} (incoming), allow (outgoing), deny (routed)\nNew profiles: skip\n\nTo                         Action      From\n--                         ------      ----\n${RULES}\n${rules}`);
    const named = async () => (await pad.run(["ready", "--check"])).said.match(/(?<=A program listens to everybody on port )\d+, and (no|the) firewall/g)?.join("; ") ?? "", FREE = "6005, and no firewall; 9100, and no firewall; 9200, and no firewall", FINE = "[x] The server lets in only what it has to, takes keys and no passwords";
    pad.says("ss", LISTEN); wall(""); expect(await named()).toBe(""); expect((await pad.run(["ready", "--check"])).said).toContain(FINE);
    for (const text of ["Status: inactive", undefined]) { pad.says("ufw", text); expect(await named()).toBe(FREE); } wall("", "allow"); expect(await named()).toBe(FREE);
    // As ufw writes down what somebody has added to it. A rule for one address, for UDP or for what goes out lets nobody in here.
    wall("9100/tcp                   ALLOW IN    203.0.113.9\n9200/udp                   ALLOW IN    Anywhere\n9100                       ALLOW OUT   Anywhere\n9200/tcp                   DENY IN     Anywhere"); expect(await named()).toBe("");
    wall("6000:6010/tcp              ALLOW IN    Anywhere\n203.0.113.7 9100/tcp       LIMIT IN    Anywhere"); expect(await named()).toBe("6005, and the firewall; 9100, and the firewall");
    wall("8000,9200/tcp (Acme) on eth0 ALLOW IN    Anywhere"); expect(await named()).toBe("9200, and the firewall"); wall("Anywhere                   ALLOW IN    Anywhere"); expect(await named()).toBe(FREE.replaceAll("no firewall", "the firewall"));
    // What closes it is not the same for each of them, and server.sh takes no rule away that somebody has made.
    const { said } = await pad.run(["ready", "--check"]); expect(said).toContain('[ ] A program listens to everybody on port 9200, and the firewall has a rule that lets everybody in. This shows its number, and "ufw delete" with that number takes it away: ufw status numbered\n'); expect(said).not.toContain("./server.sh");
    // The rest is still as it should be, but not what stands above it.
    expect(said).not.toContain("only what it has to"); expect(said).toContain("[x] The server takes keys and no passwords, and installs security updates by itself.\n");
  });
  it("speaks of the copy of a rehearsal until it is gone, and so does status, because it holds what customers have deleted since", async () => {
    const LEFT = 'The copy from "rehearse" is still on this server. It holds what customers have deleted since, so take it away on the same day: ./service.sh rehearse stop\n';
    const heard = async () => [(await pad.run(["ready", "--check"])).said.includes(`\n[ ] ${LEFT}`), (await pad.run(["status"])).said.includes(`\n${LEFT}`)];
    pad.rig.fine = pad.rig.database = true; pad.rig.backups = [Math.floor(before(.2).getTime() / 1000)]; await pad.run(["start"]); await pad.run(["rehearse"]);
    expect(await heard()).toEqual([true, true]); expect((await pad.run(["rehearse", "stop"])).code).toBe(0); expect(await heard()).toEqual([false, false]);
  });
  it("leaves no gap in a sentence where a setting is still empty", async () => {
    write({ SUPPORT_EMAIL: "", SUBPROCESSORS: "" }); await pad.run(["start"]); const { said } = await pad.run(["ready", "--check"]);
    expect(said).toContain("[ ] Somebody reads what comes to SUPPORT_EMAIL every day, also when you are away.\n"); expect(said).toContain("with every company that handles data for you.\n"); expect(said).not.toMatch(/\S {2,}\S|: ?\.$/m);
  });
});

describe("where the names of customers lead", () => {
  const line = async () => (await pad.run(["ready", "--check"])).said.split("\n").find(one => /names of|Names of/.test(one));
  it("is asked for before the first customer comes, because it can never change", async () => {
    write({ OWN_DOMAIN_TARGET: "" }); expect(await line()).toBe("[ ] Nobody has chosen yet where the names of customers lead, and that can never change once a customer has added one. This asks for it: ./service.sh setup names");
    write({ OWN_DOMAIN_TARGET: "names.example.com" }); expect(await line()).toBe("[ ] Names of customers would not work. This says why: ./service.sh setup names");
    pad.names.lines["names.example.com"] = { A: ["203.0.113.7"] }; expect(await line()).toBe("[x] The names of customers lead to names.example.com, and that leads here.");
    write(); expect(await line()).toBe("[x] Customers cannot add names of their own, because OWN_DOMAIN_TARGET is off.");
  });
});

describe("whether strangers can sign up", () => {
  const web = () => pad.rig.containers.find(({ part }) => part === "web")!.env, CLOSED = "Strangers cannot sign up, because SIGNUP is off in .env. This lets them in: ./service.sh signup on\n", OPEN = "Strangers can sign up now: https://stats.example.com/signup\n", all = /has never said that everything is there for the first customer\. Let strangers in all the same\? \[no\]$/;
  it("is said by one word, and counts at once", async () => {
    pad.rig.fine = pad.rig.front = true; write({ SIGNUP: "off" });
    expect((await pad.run(["signup"])).said).toBe("Write it like this: ./service.sh signup on, or: ./service.sh signup off\n");
    const started = await pad.run(["start"]); expect(started.said).toContain(`\n${CLOSED}`); expect(started.said).toContain("\nYou cannot sign in yourself yet. This makes your own account, or a new link for it: ./service.sh account you@example.com\n");
    // Whoever has not gone through the list is asked once more. No answer is a no.
    const before = pad.env, no = await pad.run(["signup", "on"], [[all, ""]]); expect(no.code).toBe(1); expect(no.said).toMatch(/They still cannot sign up\.\n$/); expect((await pad.run(["signup", "on"])).code).toBe(1); expect(pad.env).toBe(before);
    const yes = await pad.run(["signup", "on"], [[all, "yes"]]); expect(yes.code, yes.said).toBe(0); expect(yes.said).toContain("The service runs."); expect(yes.said.endsWith(OPEN)).toBe(true); expect([pad.value("SIGNUP"), web().SIGNUP]).toEqual(["on", "on"]);
    // Whoever has a copy of the settings has not to make a new one for that.
    await pad.run(["copy"], [[/^Which sign/, sign()!]]); const off = await pad.run(["signup", "off"]); expect(off.code).toBe(0); expect(off.said).toContain(CLOSED); expect(off.said).not.toContain("copy"); expect(off.said).not.toContain(OPEN); expect(web().SIGNUP).toBe("off");
    // When it is so already, nothing starts again.
    const same = await pad.run(["signup", "off"]); expect(same).toEqual({ code: 0, said: CLOSED });
    writeFileSync(join(pad.folder, "confirmed"), `${readFileSync(join(pad.folder, "confirmed"), "utf8")}ready ${day} -\n`); expect((await pad.run(["signup", "on"])).code).toBe(0); expect((await pad.run(["signup", "on"])).said).toBe(`\n${OPEN}`);
  });
  it("does not open while settings are missing, and puts right a word that is none", async () => {
    write({ SIGNUP: "off", OPERATOR_LAW: "" }); const missing = await pad.run(["signup", "on"]);
    expect(missing.code).toBe(1); expect(missing.said).toContain("Nobody could sign up, because settings are missing. This asks for them: ./service.sh setup\n"); expect(missing.said).toContain("OPERATOR_LAW"); expect(pad.value("SIGNUP")).toBe("off");
    write({ SIGNUP: "maybe" }); expect((await pad.run(["ready", "--check"])).said).toContain("SIGNUP has to be on or off."); const put = await pad.run(["signup", "on"], [[all, "yes"]]); expect(put.code, put.said).toBe(0); expect(pad.value("SIGNUP")).toBe("on");
  });
  it("is asked at the end, when nothing is missing any more", async () => {
    pad.rig.fine = pad.rig.front = pad.rig.database = true; pad.rig.backups = [Math.floor(before(.2).getTime() / 1000)]; write({ SIGNUP: "off" }); await pad.run(["start"]); await pad.run(["account", "jo@example.com"]); await sql("update frondsight.members set password_hash = 'x'");
    await pad.run(["rehearse"]); await pad.run(["rehearse", "stop"]); await pad.run(["copy"], [[/^Which sign/, sign()!]]); const noted = join(pad.folder, "confirmed"); writeFileSync(noted, `${readFileSync(noted, "utf8")}views ${day} -\nmail ${day} ${await sum(["SMTP_URL", "MAIL_FROM"])}\n`);
    const later = await pad.run(["ready"], [...points, [/^Strangers cannot sign up yet\. Let them in now\? \[no\]$/, ""]]); expect(later.code, later.said).toBe(0); expect(later.said).toMatch(/\nReady\.\n[\s\S]*\nLater: \.\/service\.sh signup on\n$/);
    const checked = await pad.run(["ready", "--check"]); expect(checked.code).toBe(0); expect(checked.said.endsWith(`\nReady.\n\n${CLOSED}`)).toBe(true);
    const now = await pad.run(["ready"], [[/Let them in now\?/, "yes"]]); expect(now.code, now.said).toBe(0); expect(now.said.endsWith(OPEN)).toBe(true); expect(web().SIGNUP).toBe("on"); expect((await pad.run(["ready", "--check"])).said).toMatch(/\nReady\.\n$/);
  });
});

describe("start", () => {
  it("builds only what has changed since it was built, so that it does not need Docker's registry for a change in .env", async () => {
    // Every plain line there is left out as a whole. One that lets something in again would have to be understood first.
    expect(readFileSync(join(import.meta.dirname, "../.dockerignore"), "utf8")).not.toMatch(/^\s*!/m);
    const app = join(pad.folder, "../../lib/legal/texts.ts"), database = join(pad.folder, "postgres/init.sh"), built = () => pad.rig.built.splice(0), more = (file: string) => writeFileSync(file, `${readFileSync(file, "utf8")}\n`);
    expect((await pad.run(["prepare"])).said).toMatch(/Everything is built\./); expect(built()).toEqual(["db", "web"]);
    // The registry does not answer from here on. Nobody notices it, whatever changes in the settings or next to what goes into an image.
    pad.rig.broken = "build"; mkdirSync(join(pad.folder, "../../tests")); writeFileSync(join(pad.folder, "../../tests/new.test.ts"), "");
    for (const words of [["start"], ["signup", "off"], ["prepare"], ["start"]]) { pad.rig.front = true; const { code, said } = await pad.run(words); expect(code, said).toBe(0); }
    expect(built()).toEqual([]); expect(pad.value("SIGNUP")).toBe("off");
    pad.rig.database = true; pad.rig.backups = [Math.floor(before(.2).getTime() / 1000)]; const copy = await pad.run(["rehearse"]); expect(copy.said, copy.said).toContain("The copy was ready after"); expect(built()).toEqual([]);
    // What is new cannot be put in without it, and then everything stays as it was.
    const ran = JSON.stringify(pad.rig.containers); more(app); const { code, said } = await pad.run(["start"]);
    expect(code).toBe(1); expect(said).toMatch(/failed to solve[\s\S]*\n\nThis could not be built, so nothing was changed\. The lines above say why\./); expect(built()).toEqual(["web"]); expect(JSON.stringify(pad.rig.containers)).toBe(ran);
    expect((await pad.run(["rehearse"])).said).toMatch(/\n\nThis could not be built, so nothing was changed\./); expect(built()).toEqual(["web db"]);
    delete pad.rig.broken; expect((await pad.run(["start"])).code).toBe(0); expect(built()).toEqual(["web"]); more(database); await pad.run(["start"]); expect(built()).toEqual(["db"]);
    // An image that somebody has deleted or changed is built again, and an update looks for new versions of what it is built on.
    delete pad.rig.images["frondsight-service-app"]; await pad.run(["start"]); expect(built()).toEqual(["web"]);
    await pad.run(["update"]); expect(built()).toEqual(["--pull web"]); await pad.run(["update", "all"]); expect(built()).toEqual(["--pull web", "--pull db"]); await pad.run(["start"]); expect(built()).toEqual([]);
  });
});

describe("an update", () => {
  it("speaks of a new version, and of the way back from it, only when there is one", async () => {
    const app = "frondsight-service-app", runs = () => pad.rig.containers.find(({ part }) => part === "web")!.image; pad.rig.front = true; await pad.run(["start"]); const first = runs();
    const same = await pad.run(["update"]); expect(same.code, same.said).toBe(0); expect(same.said).toMatch(/\nThe app is the same as before, because nothing newer lay here\. This gets the newest version: git pull\n$/); expect(same.said).not.toContain("service.sh back");
    const none = await pad.run(["back"]); expect(none.code).toBe(1); expect(none.said).toBe("There is no earlier version of the app on this server. Get it with git checkout, and then: ./service.sh update\n");
    pad.rig.images[app] = "sha256:newer"; const newer = await pad.run(["update"]); expect(newer.code, newer.said).toBe(0); expect(newer.said).toContain("\nThe new version runs. Should it turn out to be wrong, this puts in the one before, and keeps all data: ./service.sh back\n"); expect(runs()).toBe("sha256:newer");
    // One that brings nothing new does not take the way back away.
    expect((await pad.run(["update"])).said).toContain("The app is the same as before"); expect((await pad.run(["back"])).said).toContain("The version before runs again."); expect(runs()).toBe(first);
    // And once back, the same words do not lead to the wrong one again.
    expect(await pad.run(["back"])).toEqual({ code: 1, said: "The version before the last update runs already.\n" }); expect(runs()).toBe(first);
  });
  it("asks before one that could not be taken back, and changes nothing without a yes", async () => {
    const all = () => JSON.stringify(pad.rig.containers), asked = /\nWhat the database writes does not reach the storage for the backups, so there would be no way back to now\. Write yes to go on$/; pad.rig.front = true; await pad.run(["start"]); const ran = all();
    pad.rig.deaf = true; pad.rig.images["frondsight-service-app"] = "sha256:newer";
    for (const word of ["no", ""]) { const { code, said } = await pad.run(["update"], [[asked, word]]); expect(code).toBe(1); expect(said).toContain("[082]"); expect(said).toMatch(/Nothing was changed\.\n$/); expect(all()).toBe(ran); }
    const { code, said } = await pad.run(["update"], [[asked, "yes"]]); expect(code, said).toBe(0); expect(said).toContain("\nThe new version runs."); expect(all()).not.toBe(ran);
  });
});

describe("two commands at once", () => {
  it("never both work on the service", async () => {
    pad.rig.front = true; await pad.run(["start"]); const ran = JSON.stringify(pad.rig), env = pad.env;
    // Somebody has the service already, as an update in another window does.
    const other = spawn("flock", [pad.folder, "sh", "-c", "echo it is theirs; cat"], { stdio: ["pipe", "pipe", "inherit"] }), gone = once(other, "close"); await once(other.stdout, "data");
    try { for (const words of [["start"], ["update"], ["back"], ["restore"], ["rehearse"], ["prepare"]]) expect(await pad.run(words), words[0]).toEqual({ code: 1, said: "Another command is at work on the service. Wait for its end.\n" }); } finally { other.stdin.end(); await gone; }
    expect(JSON.stringify(pad.rig)).toBe(ran); expect(pad.env).toBe(env); expect((await pad.run(["start"])).code).toBe(0);
  });
});

describe("views", () => {
  it("counts as done only when an update has come to its end meanwhile", async () => {
    await pad.run(["start"]); const web = () => pad.rig.containers.find(({ part }) => part === "web")!, next = { ...web(), id: "next" }, noted = () => /^views /m.test(readFileSync(join(pad.folder, "confirmed"), "utf8")), NONE = "No update has come to its end meanwhile. In another window: ./service.sh update\n";
    const none = await pad.run(["views"]); expect(none.code, none.said).toBe(0); expect(none.said).toContain(NONE); expect(noted()).toBe(false);
    // The new one works next to the old one.
    pad.rig.meanwhile = () => { pad.rig.containers.push(next); }; expect((await pad.run(["views"])).said).toContain(NONE); expect(noted()).toBe(false); pad.rig.containers.pop();
    pad.rig.meanwhile = () => { pad.rig.containers[pad.rig.containers.indexOf(web())] = next; }; expect((await pad.run(["views"])).said).toBe("Sent 1 page view, and every one is stored.\n"); expect(noted()).toBe(true);
  });
});

describe("the copy of .env", () => {
  /** What was confirmed, without what is remembered about building. */
  const said = () => told(readFileSync(join(pad.folder, "confirmed"), "utf8").replace(/^built-.*\n/gm, ""));
  it("is fetched the way that whoever types this has come, also when the name of the service and .env still belong to another server", async () => {
    const way = async (words: string[], shell: Record<string, string>, from = pad) => { from.rig.shell = shell; return /^ {2}((?:ssh|scp|sftp) .*?)(?::\/\S+ frondsight-settings\.txt)?$/m.exec((await from.run(words)).said)?.[1]; }, who = userInfo().username;
    write({ OUTGOING_IP: "198.51.100.1" }); expect(await way(["copy"], {})).toBe(`scp ${who}@203.0.113.7`);
    expect(await way(["copy"], { SSH_CONNECTION: "192.0.2.9 50000 203.0.113.8 22" })).toBe(`scp ${who}@203.0.113.8`); expect(await way(["copy"], { SSH_CONNECTION: "192.0.2.9 50000 203.0.113.8 2222", SUDO_USER: "debian" })).toBe('sftp -s "sudo /usr/lib/openssh/sftp-server" -P 2222 debian@203.0.113.8');
    // As a file, whoever it is: what Windows writes down from a program with ">" is in other letters, and its last line still has the right sign.
    for (const shell of [{}, { SUDO_USER: "debian" }] as Record<string, string>[]) { pad.rig.shell = shell; expect((await pad.run(["copy"])).said).toMatch(/^ {2}(scp|sftp -s "sudo \S+") \w+@203\.0\.113\.7:\S+\/\.env frondsight-settings\.txt$/m); }
    expect(await way(["copy"], { SSH_CONNECTION: "2001:db8::9 50000 2001:db8::7 22", SUDO_USER: "debian" })).toBe('sftp -s "sudo /usr/lib/openssh/sftp-server" debian@[2001:db8::7]');
    pad.rig.database = true; pad.rig.backups = [Math.floor(before(.2).getTime() / 1000)]; expect(await way(["rehearse"], { SSH_CONNECTION: "192.0.2.9 50000 203.0.113.8 2222", SUDO_USER: "debian" })).toBe("ssh -p 2222 -L 3100:localhost:3100 debian@203.0.113.8");
    // The address that such a server sees on itself is of use only to whoever is in the same network.
    const inner = await openPad({}, "10.0.0.5"); inner.env = pad.env;
    try { expect(await way(["copy"], { SSH_CONNECTION: "192.0.2.9 50000 10.0.0.5 22" }, inner)).toBe(`scp ${who}@198.51.100.1`); expect(await way(["copy"], { SSH_CONNECTION: "10.0.0.9 50000 10.0.0.5 22" }, inner)).toBe(`scp ${who}@10.0.0.5`); } finally { await inner.close(); }
  });
  it("is asked for at every start until it is there, and again when a setting has changed", async () => {
    const first = await pad.run(["start"]);
    expect(first.said).toMatch(/Without \.env nobody can read the backups, and it lies only on this server\. Get a copy of it, on your own computer:\n {2}scp \S+@203\.0\.113\.7:\/\S+\/\.env frondsight-settings\.txt\nPut it where your passwords are, and then say so here: \.\/service\.sh copy\n$/);
    const right = sign()!; expect(right).toMatch(/^[0-9a-f]{4}-[0-9a-f]{4}$/); expect(pad.env.trimEnd().split("\n").at(-1)).toContain(right); expect(pad.env).toMatch(/^# A remark\n/);
    // The sign of another copy is not taken, nor is silence.
    const wrong = await pad.run(["copy"], [[/^Which sign/, "0000-0000"], [/^Which sign/, "yes"], [/^Which sign/, ""]]); expect(wrong.code).toBe(1); expect(wrong.said).toContain("This is the sign of another copy."); expect(wrong.said).toContain("The sign has eight letters and digits"); expect(said()).toBe(`start ${day} -\n`);
    expect((await pad.run(["copy"])).said).toMatch(/Later: \.\/service\.sh copy\n$/);
    const taken = await pad.run(["copy"], [[/^Which sign/, `# The sign of this copy is ${right.toUpperCase()}.`]]); expect(taken.code).toBe(0); expect(taken.said).toContain("That is the right one.");
    // Neither the sign itself nor anything of .env is remembered.
    expect(said()).toMatch(new RegExp(`^start ${day} -\\ncopy ${day} [0-9a-f]{64}\\n$`));
    expect((await pad.run(["start"])).said).not.toContain("copy"); expect(told((await pad.run(["copy"])).said)).toBe(`You confirmed on ${day} that you have a copy of these settings. Its last line has the sign ${right}.\n`);
    // A remark changes nothing, and a setting does.
    pad.env = `# Another remark\n${pad.env}`; expect((await pad.run(["start"])).said).not.toContain("copy");
    pad.env = pad.env.replace("secretOfTheMail", "another"); expect(told((await pad.run(["start"])).said)).toContain(`The settings have changed since you confirmed your copy of .env on ${day}. Make a new one. On your own computer:`); expect(sign()).not.toBe(right);
  });
});

/** The sum of some settings as service.sh writes it down. */
async function sum(names: string[]): Promise<string> {
  const { createHash } = await import("node:crypto"), mail = names[0] === "SMTP_URL";
  return createHash("sha256").update(names.map(name => (mail ? `${pad.value(name)}\n` : `${name}=${pad.value(name)}\n`)).join("")).digest("hex");
}
