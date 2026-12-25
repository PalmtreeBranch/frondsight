import type { Site } from "../core/sites.ts";
import { tx } from "../core/db.ts";
import { howMany, startRemoval, wantPayments } from "../ingest/remove.ts";
import { visitKey, visitsOf } from "../ingest/visit.ts";
import { dropPayment, findPayment, originName, sumOf, takeNow } from "../payments/drop.ts";
import { object } from "./args.ts";
import type { Change } from "./types.ts";
import { didYouMean, quoted, Wrong } from "./wrong.ts";

/** So many are gone when the answer comes. More of them go in the background. */
const AT_ONCE = 1_000, NONE = "There is no payment with this id.", GONE = "Payments that your server sent are deleted. Those that a payment company or your database tells of are not counted any more, also when everything is read again, and nothing changes there.";

async function sessionOf(site: Site, visit: string): Promise<string | null> { const key = visitKey(visit); return key ? (await tx(db => visitsOf(db, site.id, [key]))).get(key)?.sessionId ?? null : null; }

const ASKED = { id: ["id", "transaction_id", "tx_id"], visit: ["visit"], account: ["account", "accountId"], from: ["from", "startAt", "start"], to: ["to", "endAt", "end"], source: ["source"] }, WORDS = [...Object.values(ASKED).flat(), "site", "datafast_visitor_id"];
/** What `DELETE /api/v1/payments` was asked for, in our words or in those of DataFast. `money` is whether the key may read what they come to. */
export async function dropAsked(site: Site, query: URLSearchParams, money = true): Promise<{ status: number; [field: string]: unknown }> {
  // One that nobody reads would have narrowed it down, and without it more goes than was meant.
  for (const name of query.keys()) {
    if (!WORDS.includes(name)) throw new Wrong("unknown_argument", `${quoted(name)} says nothing here.${didYouMean(name, WORDS)}`, { field: name.slice(0, 80), known: WORDS });
    if (query.getAll(name).length > 1) throw new Wrong("twice", `${name} is there twice.`, { field: name });
  }
  const [id, visit, account, from, to, source] = Object.values(ASKED).map(names => names.map(name => query.get(name)?.trim()).find(Boolean));
  if (id) {
    const done = await dropPayment(site, { id }); if (!done) throw new Wrong("not_found", NONE, { field: "id" });
    return { status: 200, ok: true, deleted: Number(done === "deleted"), ignored: Number(done === "ignored") };
  }
  if (query.get("datafast_visitor_id")) throw new Wrong("wrong_value", "The ids of visitors at DataFast are not kept here. Send visit, account, or both ends of a period.", { field: "datafast_visitor_id" });
  if (source && !account && !visit && !from && !to) throw new Wrong("missing", "Say which payments: an id, an account, a visit, or both ends of a period.");
  const session = visit ? await sessionOf(site, visit) : undefined;
  if (session === null) throw new Wrong("not_found", "This visit is not known here. Send what frondsight.visit says on the page.", { field: "visit" });
  const wanted = await wantPayments(site, { from, to, account, session, source }), { n, trials, origins, amounts } = await sumOf(site.id, wanted.want, money), all = n + trials, sums = money ? { amounts } : {};
  if (all > AT_ONCE) { await startRemoval(site, wanted); return { status: 202, ok: true, started: true, found: all, ...sums }; }
  if (all) await takeNow(site.id, wanted.want, AT_ONCE);
  return { status: 200, ok: true, deleted: all, ...sums, ...(origins.some(origin => origin !== "server") && { from: origins.map(originName) }) };
}

export const paymentRemovals: Change[] = [{
  name: "delete_payments", title: "Take payments out", right: "remove", destroys: true,
  input: object({
    id: { type: "string", description: "One payment, by the id that your server gave it or the number that it has at the payment company." }, account: { type: "string", description: "All payments of one account." }, visit: { type: "string", description: "All payments that your server sent with this visit, as frondsight.visit says it on the page." },
    from: { type: "string", description: "The first day, such as 2026-05-01 by the clock of the site, or a moment such as 2026-05-01T14:30:00Z." }, to: { type: "string", description: "The last day, which counts as a whole one, or the moment before which it ends." },
    source: { type: "string", description: "Only those that this one tells of: server, sync for your database, or a payment company such as stripe." }, confirm: { type: "string", description: "The name of the site, written out. Not needed with dry, and not for a single payment." },
  }),
  description: `Takes payments out of every number, with their refunds: one by its id, or all of an account, of a visit, of a period or from one origin. ${GONE} The month of a plan does not get the events back. list_exclusions says how far it is. Ask with dry first: it says how many there are, to a key that may read money also what they come to, and takes nothing out.`,
  async run(site, { id, confirm, ...given }, _by, { dry, may = () => false }) {
    if (id !== undefined) {
      if (typeof id !== "string" || !id.trim()) throw new Wrong("wrong_value", "id must be text.", { field: "id" });
      if (Object.keys(given).length) throw new Wrong("wrong_value", "Send an id, or something that several payments have in common.");
      const name = id.trim(), row = await tx(db => findPayment(db, site.id, { id: name }));
      if (!row) throw new Wrong("not_found", NONE, { field: "id" });
      if (!dry) await dropPayment(site, { id: name });
      return { found: "1 payment", what: `Payment ${name} from ${originName(row.source)}`, removing: !dry };
    }
    const { visit, ...rest } = given, session = visit === undefined ? undefined : await sessionOf(site, String(visit));
    if (session === null) throw new Wrong("not_found", "This visit is not known here.", { field: "visit" });
    const wanted = await wantPayments(site, { ...rest, session }), { said } = await howMany(site, wanted.want, may("money"));
    if (dry) return { found: said, what: wanted.what, removing: false };
    if (confirm !== site.name) throw new Wrong(confirm === undefined ? "missing" : "wrong_value", `Write ${JSON.stringify(site.name)} as confirm to take out ${said}.`, { field: "confirm" });
    await startRemoval(site, wanted);
    return { found: said, what: wanted.what, removing: true };
  },
}];
