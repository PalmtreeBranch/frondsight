import { afterAll, expect, it } from "vitest";
import { applyRemovals, exportRemovals } from "../scripts/removals.ts";
import { addHook, changeHook, listHooks, removeHook } from "../lib/hooks/hooks.ts";
import { setStop, stillWant, stopOf } from "../lib/alerts/stops.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop } from "./helpers.ts";
const undo = hostedOn(); afterAll(async () => { undo(); await stop(); });
it("goes back to an earlier moment without what was taken away since", async () => {
  await reset(); const site = await makeSite("s1"), jo = await makeMember("jo@example.com", "admin", site.workspace_id), by = { id: jo.id, admin: true };
  for (const id of ["1", "2"]) await insert("push_devices", { id: `${id}0000000-0000-4000-8000-000000000000`, member_id: jo.id, endpoint_hash: id, address_enc: "x", name: id });
  for (const name of ["a", "b", "c", "d"]) await addHook("s1", by, { name, address: `https://${name}.example.com/x` });
  await sql("insert into frondsight.leases (name, holder, until) values ('round:x', 'x', now())");
  const tables = ["workspaces", "sites", "members", "workspace_members", "push_devices", "hooks", "mail_stops"], moment = new Map<string, any[]>();
  for (const table of tables) moment.set(table, await sql(`select * from frondsight.${table}`));
  const hooks = await listHooks("s1");
  // What happened after the backup.
  await sql("delete from frondsight.push_devices where name = '1'"); await removeHook("s1", hooks[0].id); await changeHook("s1", hooks[1].id, by, { enabled: false }); await changeHook("s1", hooks[3].id, by, { address: "https://other.example.com/x" }); await setStop(stopOf("s1", "alerts", "jo@example.com"), true);
  const said: string[] = []; await exportRemovals(new Date(Date.now() - 60_000).toISOString().slice(0, 19), line => said.push(line), () => {});
  await reset(); for (const [table, rows] of moment) for (const row of rows) await insert(table, Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null).map(([name, value]) => [name, value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value) && !Buffer.isBuffer(value) ? JSON.stringify(value) : value])));
  expect([(await sql("select 1 from frondsight.push_devices")).length, (await listHooks("s1")).length, await stillWant("s1", "alerts", ["jo@example.com"])]).toEqual([2, 4, ["jo@example.com"]]);
  const lines: string[] = []; await applyRemovals(said.join(""), true, line => lines.push(line)).catch(error => lines.push(String(error)));
  expect([(await sql("select name from frondsight.push_devices")).map(row => row.name), (await listHooks("s1")).map(hook => [hook.name, hook.enabled, hook.host]), await stillWant("s1", "alerts", ["jo@example.com"])]).toEqual([["2"], [["b", false, "b.example.com"], ["c", true, "c.example.com"], ["d", true, "other.example.com"]], []]);
});
