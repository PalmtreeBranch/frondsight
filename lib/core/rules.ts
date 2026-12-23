import { channelNamed, comparable, RULE_FIELDS, RULE_OPS, type ChannelRule } from "../ingest/channel.ts";
import { cleanText } from "../ingest/privacy.ts";
import { roomFor } from "../workspace/caps.ts";
import { Params, tx, type Queryable } from "./db.ts";
import { withLease } from "./lease.ts";
import { forgetSite, siteById } from "./sites.ts";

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

export async function saveRules(siteId: string, rules: RuleInput[]) {
  await tx(async db => {
    // Two who save at once wait for each other here. The old rules are counted too, but with at most 50 at a time there is always room.
    await roomFor("rules", siteId, db, rules.length);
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

async function sort(db: Queryable, siteId: string, rules: RuleInput[]): Promise<number> {
  // Without a rule that fits, a row goes back to what was worked out when it arrived.
  const visits = new Params(), one = `coalesce(${ruleSql(rules, { ...ORIGIN, landing_path: "entry_path" }, visits)}, s.auto_channel, s.channel)`;
  const changed = await db.query(`update frondsight.sessions s set channel = ${one} where s.site_id = ${visits.add(siteId)} and s.channel is distinct from ${one}`, visits.values);
  await db.query("update frondsight.events e set channel = s.channel from frondsight.sessions s where s.id = e.session_id and s.site_id = $1 and e.site_id = $1 and e.channel is distinct from s.channel", [siteId]);
  for (const table of ["accounts", "leads"]) {
    const params = new Params(), two = `coalesce(${ruleSql(rules, { ...ORIGIN, landing_path: "landing_path" }, params)}, x.auto_channel, x.channel)`;
    await db.query(`update frondsight.${table} x set channel = ${two} where x.site_id = ${params.add(siteId)} and x.channel is not null and x.channel is distinct from ${two}`, params.values);
  }
  await db.query("update frondsight.events e set channel = l.channel from frondsight.leads l where l.site_id = $1 and l.channel is not null and e.site_id = $1 and e.dedupe_key = 'l:' || l.id and e.channel is distinct from l.channel", [siteId]);
  await sortSpend(db, siteId, rules);
  return changed.rowCount ?? 0;
}

/** Sorts everything recorded so far by the current rules. Returns undefined when another process is already doing it. */
export const applyRules = (siteId: string) => withLease(`rules:${siteId}`, async () => {
  const site = await siteById(siteId, true);
  return site ? tx(db => sort(db, siteId, site.channel_rules), { slow: true }) : 0;
});

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
/** Runs after the page has its answer. Other processes keep the old rules for up to ten seconds, so it looks a second time. */
export async function applyRulesSoon(siteId: string) {
  for (let i = 0; i < 60 && (await applyRules(siteId)) === undefined; i++) await wait(1_000);
  await wait(12_000);
  await applyRules(siteId);
}
