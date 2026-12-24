import { createServer, connect, type AddressInfo, type Server } from "node:net";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { admin } from "./helpers.ts";
import { pool, ready, sql, tx } from "../lib/core/db.ts";

/** A connection pooler as far as FrondSight can tell: it reads the first message, which carries the settings, and passes on the rest. */
function pooler(settings: "refused" | "dropped"): Promise<Server> {
  const real = new URL(process.env.TEST_DATABASE_URL!);
  const server = createServer(client => client.on("error", () => {}).once("data", data => {
    const first = Buffer.from(data as Buffer), words = first.subarray(8).toString().split("\0"), pairs: string[][] = [];
    for (let i = 0; words[i]; i += 2) pairs.push([words[i], words[i + 1]]);
    const foreign = pairs.find(([name]) => name === "statement_timeout" || name === "options");
    if (foreign && settings === "refused") {
      const text = Buffer.from(`SFATAL\0C08P01\0Munsupported startup parameter: ${foreign[0]}\0\0`), head = Buffer.from("E\0\0\0\0");
      head.writeInt32BE(text.length + 4, 1);
      return client.end(Buffer.concat([head, text]));
    }
    const kept = Buffer.from(`${pairs.filter(([name]) => name !== "statement_timeout" && name !== "options").map(pair => `${pair.join("\0")}\0`).join("")}\0`), start = Buffer.alloc(8);
    start.writeInt32BE(kept.length + 8, 0); start.writeInt32BE(first.readInt32BE(4), 4);
    const database = connect(Number(real.port || 5432), real.hostname).on("error", () => client.destroy());
    database.write(Buffer.concat([start, kept]));
    client.pipe(database).pipe(client);
  }));
  return new Promise(done => server.listen(0, "127.0.0.1", () => done(server)));
}

const ASK = "select current_setting('jit') as jit, current_setting('random_page_cost') as page, current_setting('statement_timeout') as limit";
const world = globalThis as unknown as Record<string, unknown>, direct = process.env.TEST_DATABASE_URL!;
afterEach(async () => { await pool().end(); for (const name of Object.keys(world)) if (name.startsWith("__frondsight")) delete world[name]; });
afterAll(() => { process.env.DATABASE_URL = direct; });

it("gives every connection its limits when nothing stands between", async () => {
  process.env.DATABASE_URL = direct;
  expect(await sql(ASK)).toEqual([{ jit: "off", page: "1.5", limit: "55s" }]);
  expect((await pool().query(ASK)).rows).toEqual([{ jit: "off", page: "1.5", limit: "55s" }]);
});

describe.each(["refused", "dropped"] as const)("behind a pooler where settings are %s", settings => {
  it("gives every transaction its limits, and leaves none behind", async () => {
    const server = await pooler(settings), address = new URL(direct), plain = (await admin(ASK)).rows;
    address.hostname = "127.0.0.1"; address.port = String((server.address() as AddressInfo).port); process.env.DATABASE_URL = address.href;
    try {
      await ready();
      expect(await sql(ASK)).toEqual([{ jit: "off", page: "1.5", limit: "55s" }]);
      expect((await tx(db => db.query(ASK))).rows).toEqual([{ jit: "off", page: "1.5", limit: "55s" }]);
      expect((await tx(db => db.query(ASK), { slow: true })).rows).toEqual([{ jit: "off", page: "1.5", limit: "15min" }]);
      await expect(sql("select 1 / $1::int", [0])).rejects.toThrow(/division by zero/);
      expect(await sql("select $1::text as text", ["still\0here"])).toEqual([{ text: "stillhere" }]);
      // The next one on this connection may be your own app.
      expect((await pool().query(ASK)).rows).toEqual(plain);
    } finally { server.close(); }
  });
});
