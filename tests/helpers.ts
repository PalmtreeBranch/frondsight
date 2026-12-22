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
/** What the process remembers of sites and standings, which is wrong once a test changes the tables or the settings behind it. */
const forgetAll = () => { for (const name of ["__frondsightSites", "__frondsightStandings"]) (globalThis as unknown as Record<string, Map<string, unknown> | undefined>)[name]?.clear(); };

/** Every setting of a hosted install that lacks nothing. No address in it leads anywhere, so nothing is ever really sent or charged. */
const SERVICE: Record<string, string | undefined> = {
  HOSTED: "on", PUBLIC_URL: "https://stats.example.com", SMTP_URL: "smtp://127.0.0.1:1", MAIL_FROM: "FrondSight <stats@example.com>",
  OPERATOR_NAME: "Acme AB", OPERATOR_ADDRESS: "Example Street 1, 111 22 Stockholm, Sweden", OPERATOR_NUMBER: "556000-0000, Swedish Companies Registration Office", OPERATOR_VAT: "SE556000000001", OPERATOR_LAW: "Sweden",
  SUPPORT_EMAIL: "support@example.com", DATA_REGION: "Germany", SUBPROCESSORS: "Example Hosting GmbH | Germany | Servers and backups", BACKUP_DAYS: "35", OUTGOING_IP: undefined, OWN_SITE: undefined,
  BILLING_STRIPE_KEY: "sk_test_fake", BILLING_STRIPE_WEBHOOK_SECRET: "whsec_fake", BILLING_TAX: undefined, BILLING_STRIPE_ADDRESS: "http://127.0.0.1:1",
};
/** Turns this process into a hosted install, and gives back what turns it into what it was. So `beforeAll(() => hostedOn())` is enough. `over` changes settings, and undefined takes one away. */
export function hostedOn(over: Record<string, string | undefined> = {}): () => void {
  const set = (settings: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(settings)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    forgetAll();
  };
  const wanted = { ...SERVICE, ...over }, before = Object.fromEntries(Object.keys(wanted).map(name => [name, process.env[name]]));
  set(wanted);
  return () => set(before);
}

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const from = (ip = "1.2.3.4", ua = UA) => new Headers({ "user-agent": ua, "x-forwarded-for": ip });
export const at = (text: string) => new Date(text);
export const admin = async (text: string) => { const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await client.connect(); try { return await client.query(text); } finally { await client.end(); } };
export const stop = () => pool().end();
export { sql };
