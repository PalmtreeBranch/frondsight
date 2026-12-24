import { afterEach, beforeEach, describe as suite, expect, it } from "vitest";
import { hostedOn, makeMember, reset } from "./helpers.ts";
import { openPad, type Pad, type Talk } from "./pad.ts";

/** Which backup leads to a moment, and through which life of the database. Every restore begins a new one, and what came after the moment to which it went back no longer counts. */
const describe = suite.skipIf(process.platform !== "linux");
const SETTINGS = { DOMAIN: "stats.example.com", APP_SECRET: "a".repeat(64), POSTGRES_PASSWORD: "b".repeat(64), BACKUP_KEY: "c".repeat(64), BACKUP_S3_ENDPOINT: "s3.eu-1.example.com", BACKUP_S3_REGION: "eu-1", BACKUP_S3_BUCKET: "backups", BACKUP_S3_KEY: "key", BACKUP_S3_SECRET: "secret", OUTGOING_IP: "203.0.113.7" };
/** This morning: two backups, then a restore to the moment between them, and none since. */
const EIGHT = Math.floor(Date.now() / 1000) - 7200, NINE = EIGHT + 3600, HALF = EIGHT + 1800, TEN = NINE + 1800, later = (second: number, by = 0) => new Date((second + by) * 1000).toISOString().slice(0, 19).replace("T", " ");
const EMPTY: Talk = [[/^There is no database on this server\. This brings it back from the storage, as it was at .*\. Write yes to go on$/, "yes"]], HERE: Talk = [[/^This closes the service, and its database goes back to .*\. What came later goes away\. Write yes to go on$/, "yes"]];
let pad: Pad, off: () => void;
beforeEach(async () => {
  off = hostedOn(); await reset(); pad = await openPad(); pad.rig.app = { DATABASE_URL: process.env.TEST_DATABASE_URL! }; pad.env = Object.entries(SETTINGS).map(([name, value]) => `${name}=${value}\n`).join("");
  Object.assign(pad.rig, { backups: [EIGHT, NINE], lives: { 2: { began: TEN, from: 1, until: HALF } } });
});
afterEach(async () => { off(); await pad.close(); });
/** The last restore that was taken: from which backup, and through which life. */
const last = () => { const words = pad.rig.restored!.at(-1)!, word = (name: string) => words.find(one => one.startsWith(`--${name}=`))?.slice(name.length + 3); return [word("set"), word("target-timeline")]; };
const back = async (moments: string[], talk: Talk) => { const { code, said } = await pad.run(["restore", ...moments], talk); expect(code, said).toBe(0); expect(said).toContain("The service is open again."); return said; };

describe("a restore", () => {
  it("brings back the newest state from a backup that leads there, when the last one no longer does", async () => {
    const said = await back([], EMPTY); expect(last()).toEqual(["backup-0", undefined]); expect(pad.rig.restored).toHaveLength(2);
    expect(said).toContain("The backup backup-1 is from a time that an earlier restore has taken back, so the one before it is tried."); expect(said).not.toContain("ERROR");
    // With a backup of its own the new life needs none of them.
    pad.rig.backups.push(Math.floor(Date.now() / 1000)); pad.rig.made = [1, 1, 3]; await back([], HERE); expect(last()).toEqual(["backup-2", undefined]);
  });
  it("looks for a moment in the life that the database had then", async () => {
    const at = (second: number) => { const text = later(second); return back([text, text], pad.rig.restored ? HERE : EMPTY); };
    await at(TEN + 60); expect(last()).toEqual(["backup-0", "2"]);
    // Before the second one began, all of it was in the first one, and that is not named by its number.
    await at(TEN - 60); expect(last()).toEqual(["backup-1", "current"]); await at(HALF); expect(last()).toEqual(["backup-0", "current"]);
    // When the backups went to another storage before the second life began, nothing here tells of it. The backups know it all the same.
    Object.assign(pad.rig, { backups: [EIGHT, TEN + 30], made: [1, 2], lives: { 2: { began: TEN, from: 1, until: HALF, lost: true } } }); await at(TEN + 60); expect(last()).toEqual(["backup-1", "current"]);
  });
  it("prints a way back that leads back, also from a server on which there was no database", async () => {
    await makeMember(); const said = await back([later(HALF)], [...EMPTY, [/^Is that right\? Write yes to go on$/, "yes"]]), [, moment] = /this leads back to what was here before, without what happens from now on: \.\/service\.sh restore "([^"]+)" "\1"$/m.exec(said)!;
    expect(last()).toEqual(["backup-0", "current"]); expect(pad.rig.lives).toMatchObject({ 3: { from: 2 }, 4: { from: 1, until: HALF } });
    // The third life began and ended within this restore. Only a note says that the way back leads into it.
    pad.rig.lives![3].began += 3600; await back([moment, moment], HERE); expect(last()).toEqual(["backup-0", "3"]);
    // Whoever looked at the numbers for a while and said no first gets it as well.
    const right = /^Is that right\? Write yes to go on$/, no = await pad.run(["restore", later(HALF)], [...HERE, [right, "no"]]); expect(no.code).toBe(1); expect(no.said).toContain("The service stays closed. When the numbers are right after all: ./service.sh restore");
    expect((await pad.run(["start"])).said).toContain("A restore was begun and has not come to its end"); const restored = pad.rig.restored!.length;
    const on = await back([], [[right, "yes"]]); expect(pad.rig.restored).toHaveLength(restored); expect(on.trim().split("\n").at(-1)).toBe(no.said.trim().split("\n").at(-1)!.replace("To leave everything as it was before", "Should it have been a mistake, this leads back to what was here before, without what happens from now on"));
  });
  it("says when there is nothing to bring back, and when a moment is out of reach", async () => {
    pad.rig.backups = []; const none = await pad.run(["restore"]); expect(none.code).toBe(1); expect(none.said).toContain("There is no backup in the storage that could be brought back.");
    // When nobody could look into it, nobody knows, and in such an hour that is not the same.
    pad.rig.deaf = true; for (const what of ["restore", "rehearse"]) { const deaf = await pad.run([what]); expect(deaf.code).toBe(1); expect(deaf.said).toContain("The storage for the backups does not answer as it should, so nobody knows which backups there are."); expect(deaf.said).not.toContain("There is no backup"); } pad.rig.deaf = false;
    pad.rig.backups = [EIGHT]; const early = await pad.run(["restore", later(EIGHT, -60)]); expect(early.code).toBe(1); expect(early.said).toContain(`The first backup in this storage is from ${later(EIGHT)} UTC`); expect((await pad.run(["restore", later(EIGHT, 86_400)])).said).toContain("has not come yet.");
    const no = await pad.run(["restore"], [[EMPTY[0][0], "no"]]); expect(no.code).toBe(1); expect(no.said).toMatch(/Nothing was changed\.\n$/); expect(pad.rig.restored).toBeUndefined();
    // The only backup that is left is from a time that was taken back. Nothing is touched then, and no empty database takes the place of the one that is asked for.
    Object.assign(pad.rig, { backups: [NINE], database: false }); const lost = await pad.run(["restore"], EMPTY); expect(lost.code).toBe(1); expect(lost.said).toContain("None of the backups that are left leads there. Take another moment."); expect(pad.rig.database).toBe(false);
    expect((await pad.run(["start"])).said).toContain("A restore was begun and has not come to its end"); expect(pad.rig.database).toBe(false);
    // The same when the storage falls silent after it was looked at first.
    let asked = 0; Object.defineProperty(pad.rig, "backups", { get: () => asked++ < 2 ? [EIGHT] : [] }); const silent = await pad.run(["restore"], EMPTY); expect(silent.code).toBe(1); expect(silent.said).toContain("The storage does not say which backups there are. The same command begins again."); expect(pad.rig.database).toBe(false);
  });
});

describe("a start without a database", () => {
  it("makes a new one only when the storage is known to hold no other", async () => {
    const stays = async (says: string) => { const { code, said } = await pad.run(["start"]); expect(code, said).toBe(1); expect(said).toContain(says); expect(pad.rig).toMatchObject({ database: false, containers: [] }); };
    await stays("There is no database on this server, but there are backups of one in the storage. To bring it back: ./service.sh restore\n");
    pad.rig.deaf = true; await stays("The storage for the backups does not answer as it should. docs/service.md says what the errors mean. Nothing was started.\n"); pad.rig.deaf = false;
    Object.assign(pad.rig, { backups: [], taken: true }); await stays("That folder of the storage belongs to a database of which there is no backup. Set BACKUP_S3_FOLDER in .env to one that is not in use.\n");
    pad.rig.taken = false; pad.rig.front = true; const { code, said } = await pad.run(["start"]); expect(code, said).toBe(0); expect(pad.rig.database).toBe(true);
  });
});

describe("a rehearsal", () => {
  it("opens no copy in which a visitor could be found again", async () => {
    const opened = () => pad.programs().filter(line => line.trim() === "docker compose up -d --no-deps --wait web").length; pad.rig.salts = 1; const { code, said } = await pad.run(["rehearse"]);
    expect(code).toBe(1); expect(said).toContain("The table daily_salts is not empty in the copy. It has to be, or a visitor could be found again. Do not go on, and find out why.\n"); expect(said).not.toContain("The copy was ready"); expect(opened()).toBe(0);
    pad.rig.salts = 0; await pad.run(["rehearse", "stop"]); const right = await pad.run(["rehearse"]); expect(right.code, right.said).toBe(0); expect(right.said).toContain("The copy was ready after"); expect(opened()).toBe(1);
  });
});
