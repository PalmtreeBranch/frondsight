import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insert, reset, sql, stop } from "./helpers.ts";

/* What "./service.sh views" runs in the image of the app, next to an update. The service is made up here: it stores what it says it has taken in, unless a test wants something else. */

const root = join(import.meta.dirname, "..");
let service: Server, stores: (nth: number) => boolean, came: number, begun: ChildProcess[];
beforeAll(async () => {
  service = createServer((request, response) => {
    let body = ""; request.on("data", part => { body += part; });
    request.on("end", async () => { const { s, u } = JSON.parse(body); if (stores(++came)) await insert("events", { site_id: s, ts: new Date(), name: "$pageview", source: "browser", path: new URL(u).pathname }); response.writeHead(202).end(); });
  });
  await new Promise<void>(done => service.listen(0, "127.0.0.1", done));
});
beforeEach(async () => { await reset(); begun = []; came = 0; stores = () => true; });
afterEach(() => { for (const child of begun) child.kill("SIGKILL"); });
afterAll(async () => { service.close(); await stop(); });

/** Starts it the way service.sh does. Its input stays open, as that of a terminal does, until a test does something with it. */
function views() {
  const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", readFileSync(join(root, "deploy/hosted/views.mjs"), "utf8")], { cwd: root, env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, PUBLIC_URL: `http://127.0.0.1:${(service.address() as AddressInfo).port}` } });
  begun.push(child); let said = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", part => { said += part; });
  const over = new Promise<{ code: number | null; said: string }>(done => child.on("close", code => done({ code, said })));
  return { child, over, sent: async (n: number) => { while (came < n) await Promise.race([new Promise(done => setTimeout(done, 50)), over.then(({ said }) => { throw new Error(`It ended: ${said}`); })]); } };
}
const left = async () => (await sql("select (select count(*) from frondsight.workspaces)::int as workspaces, (select count(*) from frondsight.sites)::int as sites"))[0];

describe("views", () => {
  it("sends until somebody presses Enter, counts what was stored, and leaves nothing behind", async () => {
    const run = views(); await run.sent(3); expect(await left()).toEqual({ workspaces: 1, sites: 1 }); run.child.stdin.write("\n");
    const { code, said } = await run.over; expect(code, said).toBe(0); expect(said).toMatch(/^Sending 4 page views a second to http:\/\/127\.0\.0\.1:\d+\/api\/e\. Press Enter to end it and to count them\.\nSent \d+ page views, and every one is stored\. The slowest took \d+\.\d seconds\.\n$/); expect(said).toContain(`Sent ${came} page views`); expect(await left()).toEqual({ workspaces: 0, sites: 0 });
  });
  it("finds the one that was lost, whatever the service said about it", async () => {
    stores = nth => nth !== 2; const run = views(); await run.sent(3); run.child.stdin.write("\n");
    const { code, said } = await run.over; expect(code).toBe(1); expect(said).toContain(`Sent ${came} page views, and ${came - 1} of them are stored.`);
  });
  it("does not go on for nobody when the connection is lost, and says when nobody was there from the beginning", async () => {
    const run = views(); await run.sent(1); run.child.stdin.end(); const { code, said } = await run.over; expect(code, said).toBe(0); expect(await left()).toEqual({ workspaces: 0, sites: 0 });
    const none = views(); none.child.stdin.end(); expect(await none.over).toEqual({ code: 1, said: expect.stringMatching(/\nNo page view was sent, because nobody was there to press Enter\. Run it in a terminal\.\n$/) }); expect(await left()).toEqual({ workspaces: 0, sites: 0 });
  });
});
