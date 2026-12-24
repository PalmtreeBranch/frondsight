/**
 * Sends page views to the service, the way a browser does it, to a site of its own. At the end it counts how many were stored.
 * ./service.sh views runs this in the image of the app. None is sent twice, so one that is lost is missing here too.
 */
const { pool, sql } = await import("./lib/core/db.ts"), { checkStart } = await import("./lib/core/start.ts"), { several } = await import("./lib/format.ts");
// The service takes in 240 a minute from one address.
const address = `${process.env.PUBLIC_URL}/api/e`, EVERY = 250, LONGEST = 60 * 60_000, name = "Test of page views", site = `views-${crypto.randomUUID().slice(0, 8)}`;
const headers = { "content-type": "text/plain", "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" }, wait = ms => new Promise(done => setTimeout(done, ms));
// Enter ends it, and so does the end of the connection to whoever could press it.
const ended = new Promise(done => { process.stdin.once("data", done).once("end", done); for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, done); setTimeout(done, LONGEST); });

await checkStart();
// A customer of its own, without a limit or an end.
const [{ id }] = await sql("insert into frondsight.workspaces (name) values ($1) returning id", [name]);
await sql("insert into frondsight.sites (id, workspace_id, name) values ($1, $2, $3)", [site, id, name]);
let sent = 0, slowest = 0; const open = new Set(), refused = new Map();
const send = () => {
  const began = Date.now(), body = JSON.stringify({ s: site, n: "$pageview", u: "https://example.com/", k: crypto.randomUUID() });
  const one = fetch(address, { method: "POST", headers, body, signal: AbortSignal.timeout(90_000) }).then(answer => (answer.status === 202 ? "" : `the answer was ${answer.status}`), error => error.cause?.code ?? error.name)
    .then(what => { slowest = Math.max(slowest, Date.now() - began); if (what) refused.set(what, (refused.get(what) ?? 0) + 1); open.delete(one); });
  sent++; open.add(one);
};
const timer = setInterval(send, EVERY);
console.log(`Sending ${1000 / EVERY} page views a second to ${address}. Press Enter to end it and to count them.`);
await ended; clearInterval(timer); await Promise.all(open);

// The database may be on its way back.
let stored; for (let tries = 0; stored === undefined; tries++) try { stored = Number((await sql("select count(*) as n from frondsight.events where site_id = $1", [site]))[0].n); } catch (error) { if (tries === 30) throw error; await wait(2_000); }
await sql("delete from frondsight.workspaces where id = $1", [id]); await pool().end();
if (!sent) { console.log("No page view was sent, because nobody was there to press Enter. Run it in a terminal."); process.exit(1); }
console.log(`Sent ${several(sent, "page view")}, and ${stored === sent ? "every one is" : `${stored} of them are`} stored. The slowest took ${(slowest / 1000).toFixed(1)} seconds.`);
for (const [what, n] of refused) console.log(`  ${n} times: ${what}`);
process.exit(stored === sent ? 0 : 1);
