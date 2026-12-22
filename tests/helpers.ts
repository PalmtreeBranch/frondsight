import pg from "pg";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!/test/.test(new URL(process.env.DATABASE_URL!).pathname)) throw new Error("The test database name must contain \"test\", because its data is deleted.");

const { sql, pool, ready } = await import("../lib/core/db.ts");
const { siteById, forgetSite } = await import("../lib/core/sites.ts");

export async function reset() {
  await ready();
  await sql("truncate frondsight.sites, frondsight.members, frondsight.daily_salts, frondsight.leases, frondsight.oauth_clients cascade");
}
export async function makeSite(id = "s1", extra: Record<string, unknown> = {}) {
  const keys = Object.keys(extra);
  await sql(`insert into frondsight.sites (id, name, timezone, currency${keys.map(key => `, ${key}`).join("")}) values ($1, 'Test', 'Europe/Stockholm', 'SEK'${keys.map((_, i) => `, $${i + 2}`).join("")})`, [id, ...Object.values(extra)]);
  forgetSite(id);
  return (await siteById(id, true))!;
}
export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const from = (ip = "1.2.3.4", ua = UA) => new Headers({ "user-agent": ua, "x-forwarded-for": ip });
export const at = (text: string) => new Date(text);
export const admin = async (text: string) => { const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect(); try { return await client.query(text); } finally { await client.end(); } };
export const stop = () => pool().end();
export { sql };
