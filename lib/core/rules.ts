import { idsOf, nameRows, ORIGINS, type Kept } from "../ingest/campaign.ts";
import { channelNamed, comparable, RULE_FIELDS, RULE_OPS, type ChannelRule } from "../ingest/channel.ts";
import { cleanText } from "../ingest/privacy.ts";
import { step } from "../query/ask.ts";
import { roomFor } from "../workspace/caps.ts";
import { sortImported } from "../history/store.ts";
import { getToKnow, one, Params, sql, tx, type Queryable } from "./db.ts";
import { withLease } from "./lease.ts";
import { forgetSite, siteById, type Site } from "./sites.ts";

export type RuleInput = Omit<ChannelRule, "id">;

export function parseRules(input: unknown): RuleInput[] {
  if (!Array.isArray(input)) throw new Error("There are no rules to save.");
  if (input.length > 50) throw new Error("Keep it to 50 rules.");
  return input.map((rule, i) => {
    const { field, op } = (rule ?? {}) as RuleInput, text = cleanText(String(rule?.value ?? "").trim(), 200).trim(), channel = cleanText(String(rule?.channel ?? "").trim(), 40).trim();
    if (!Object.hasOwn(RULE_FIELDS, field) || !Object.hasOwn(RULE_OPS, op)) throw new Error(`Rule ${i + 1} is not complete.`);
    // People paste the whole address of a site. Only its host is stored with a visit.
    const value = field === "referrer_host" ? text.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "") : text;
    if (!value || !channel) throw new Error(`Rule ${i + 1} needs a value and a channel.`);
    return { field, op, value, channel: channelNamed(channel)! };
  });
}

/** What the page about sources says for as long as a part of the history still stands under what it was called before. */
export const sortingText = (site: Pick<Site, "unsorted_at">): string | null => (site.unsorted_at ? "The history is still being sorted. Until that is done, older visits can stand under the channel or the campaign they had before." : null);

/** `alone` says that nothing else was waiting to be sorted. */
export interface Note { mark: string; alone: boolean }
/**
 * Notes that what is recorded no longer fits the rules or the names of campaigns. Everybody who sorts goes by this note. Who
 * began before it stops, and after a restart somebody goes on, because it is still there.
 */
export async function unsort(db: Queryable, siteId: string): Promise<Note> {
  const { alone } = (await db.query("select unsorted_at is null as alone from frondsight.sites where id = $1 for no key update", [siteId])).rows[0] ?? {};
  const { mark } = (await db.query("update frondsight.sites set unsorted_at = clock_timestamp() where id = $1 returning unsorted_at::text as mark", [siteId])).rows[0] ?? {};
  return { mark, alone };
}
/** Takes the note away, unless there is a newer one. */
export async function sorted(siteId: string, { mark }: Pick<Note, "mark">) {
  await sql("update frondsight.sites set unsorted_at = null where id = $1 and unsorted_at = $2::timestamptz", [siteId, mark]);
  forgetSite(siteId);
}

export async function saveRules(siteId: string, rules: RuleInput[]) {
  await tx(async db => {
    // The old rules are counted too, but with at most 50 at a time there is always room.
    await roomFor("rules", siteId, db, rules.length);
    // It holds the site, so two who save at once come one after the other.
    await unsort(db, siteId);
    // Totals of days whose visits are gone do not know the first page. Where the same rule names another channel now, they follow it here, because afterwards nobody can tell which they were.
    const was = (await db.query("select op, value, channel from frondsight.channel_rules where site_id = $1 and field = 'landing_path'", [siteId])).rows, moved = was.flatMap(old => { const now = rules.find(rule => rule.field === "landing_path" && rule.op === old.op && comparable("landing_path", rule.value) === comparable("landing_path", old.value)); return now && now.channel !== old.channel ? [[old.channel, now.channel]] : []; });
    if (moved.length) await db.query("update frondsight.imported d set channel = x.now from unnest($2::text[], $3::text[]) as x (was, now), frondsight.imports i where i.site_id = $1 and i.source = 'own' and d.site_id = $1 and d.import_id = i.id and d.kind = 'source' and not d.rest and d.channel = x.was", [siteId, moved.map(([from]) => from), moved.map(([, to]) => to)]);
    await db.query("delete from frondsight.channel_rules where site_id = $1", [siteId]);
    for (const [position, rule] of rules.entries()) await db.query("insert into frondsight.channel_rules (site_id, field, op, value, channel, position) values ($1, $2, $3, $4, $5, $6)", [siteId, rule.field, rule.op, rule.value, rule.channel, position]);
  });
  forgetSite(siteId);
}

/** The first rule that fits a stored row, or null. `columns` says where the row keeps each field, when it has it at all. */
function ruleSql(rules: RuleInput[], columns: Partial<Record<RuleInput["field"], string>>, params: Params): string {
  const whens = rules.filter(rule => columns[rule.field]).map(({ field, op, value, channel }) => {
    const have = `lower(${columns[field]})`, want = `${params.add(comparable(field, value))}::text`;
    return `when ${op === "is" ? `${have} = ${want}` : op === "starts" ? `starts_with(${have}, ${want})` : `position(${want} in ${have}) > 0`} then ${params.add(channel)}::text`;
  });
  return whens.length ? `case ${whens.join(" ")} end` : "null::text";
}
const ORIGIN = { utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign", referrer_host: "referrer_host" };

/** A cost goes where the visits of its campaign go. Without a rule that fits, it goes back to the channel it came with. */
export async function sortSpend(db: Queryable, siteId: string, rules: RuleInput[]) {
  const params = new Params(), channel = `coalesce(${ruleSql(rules, { utm_source: "utm_source", utm_campaign: "utm_campaign" }, params)}, auto_channel)`;
  await db.query(`update frondsight.spend set channel = ${channel} where site_id = ${params.add(siteId)} and channel is distinct from ${channel}`, params.values);
}

/**
 * The events of a visit or of a lead say its channel too. They are asked for channel by channel. In one statement for all it
 * would be a join, and that takes minutes for a step as long as Postgres takes a new site for an empty one.
 */
async function tellEvents(db: Queryable, siteId: string, table: "sessions" | "leads", ids: string[]) {
  const [key, column] = table === "sessions" ? ["x.id", "session_id"] : ["'l:' || x.id", "dedupe_key"];
  const { rows } = await db.query(`select x.channel, array_agg(${key}) as keys from frondsight.${table} x where x.site_id = $1 and x.id = any($2) and x.channel is not null group by 1`, [siteId, ids]);
  for (const { channel, keys } of rows) await db.query(`update frondsight.events e set channel = $3 where e.site_id = $1 and e.${column} = any($2) and e.channel is distinct from $3`, [siteId, keys, channel]);
}

/** Sorts these visits with their events, or these accounts or leads. Gives back how many of them changed. */
async function sortSome(db: Queryable, siteId: string, rules: RuleInput[], table: Kept, ids: string[]): Promise<number> {
  // The names first, because a rule can ask for one. They are right already, unless somebody was stopped while they were carried over.
  await nameRows(db, siteId, table, ids);
  // Without a rule that fits, a row goes back to what was worked out when it arrived.
  const params = new Params(), channel = `coalesce(${ruleSql(rules, { ...ORIGIN, landing_path: table === "sessions" ? "entry_path" : "landing_path" }, params)}, x.auto_channel, x.channel)`;
  const { rowCount } = await db.query(`update frondsight.${table} x set channel = ${channel} where x.site_id = ${params.add(siteId)} and x.id = any(${params.add(ids)}) and x.channel is not null and x.channel is distinct from ${channel}`, params.values);
  if (table !== "accounts") await tellEvents(db, siteId, table, ids);
  return rowCount ?? 0;
}

/** Other processes know the rules from before for up to ten seconds, and a page view takes a moment to be stored. */
const KNOWN = 15;
/**
 * Sorts everything recorded so far by the current rules, a thousand visits at a time. When something is changed again in the
 * middle of it, it stops, because whoever did that begins anew. A note that is not known everywhere yet stays: what comes in
 * meanwhile needs a second look. Returns how many visits changed, or undefined when another process is already doing it.
 */
export const applyRules = (siteId: string) => withLease(`rules:${siteId}`, async () => {
  const noted = () => one(`select unsorted_at::text as mark, unsorted_at < clock_timestamp() - interval '${KNOWN} seconds' as known from frondsight.sites where id = $1`, [siteId]);
  // The note comes first, so the rules are never older than it is.
  const note = await noted(), site = await siteById(siteId, true);
  let changed = 0;
  if (!note || !site) return changed;
  await getToKnow(siteId);
  for (const table of Object.keys(ORIGINS) as Kept[]) for await (const ids of idsOf(siteId, table)) {
    if ((await noted())?.mark !== note.mark) return changed;
    const some = await step(siteId, db => sortSome(db, siteId, site.channel_rules, table, ids));
    if (table === "sessions") changed += some;
  }
  await step(siteId, db => sortSpend(db, siteId, site.channel_rules));
  await sortImported(siteId, site.channel_rules);
  if (note.known) await sorted(siteId, { mark: note.mark });
  return changed;
});

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
/** Runs after the page has its answer, and looks a second time once everybody knows the new rules. When it is stopped, the background work goes on with it. */
export async function applyRulesSoon(siteId: string) {
  for (let i = 0; i < 60 && (await applyRules(siteId)) === undefined; i++) await wait(1_000);
  await wait((KNOWN + 1) * 1_000);
  await applyRules(siteId);
}
