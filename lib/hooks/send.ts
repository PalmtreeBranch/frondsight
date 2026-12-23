import { askedToWait, callOut, OutsideProblem, readAddress, type Answer } from "../core/outside.ts";
import { standardHeaders, standardKey } from "../core/signature.ts";
import { printable } from "../operator-notes.ts";
import type { Outcome } from "./outcome.ts";
import { discordBody, discordPlain, ownBody, slackBody, slackPlain, teamsBody, type Happening, type Note } from "./shapes.ts";

/** Slack, Discord and Teams are told by their address. Everything else is a program of the customer's own. */
export type Kind = "slack" | "discord" | "teams" | "own";
export interface Address { kind: Kind; /** As it is called. Whoever knows it can post there, so it is never shown whole. */ url: string; host: string }
/** `status` is what the other side answered. Whoever set up the address sees that, the time it took and `why`, and never the answer itself. */
export type Sent = Outcome & { status?: number };

const TEAMS = ["*.logic.azure.com", "*.api.powerplatform.com", "*.logic.azure.us", "*.api.gov.powerplatform.microsoft.us", "*.api.high.powerplatform.microsoft.us", "*.api.appsplatform.us", "*.logic.azure.cn", "*.api.powerplatform.partner.microsoftonline.cn"];
const CHATS = {
  slack: { name: "Slack", hosts: ["hooks.slack.com"], how: "In Slack, add an app with an incoming webhook to the channel and copy its address, which begins with https://hooks.slack.com/services/." },
  discord: { name: "Discord", hosts: ["discord.com"], how: "In Discord, open the settings of the channel, choose Integrations, then Webhooks, make one and copy its address." },
  teams: { name: "Teams", hosts: TEAMS, how: "In Teams, open Workflows, choose \"Send webhook alerts to a channel\", and copy the address it gives you." },
};
const isBelow = (host: string, names: string[]) => names.some(name => host === name || host.endsWith(`.${name}`));

/** What an address is for, or an error that says what is wrong with it and where the right one is found. */
export function readHook(address: unknown): Address {
  const url = readAddress(typeof address === "string" ? address : ""), host = url.hostname, path = url.pathname;
  const chat = (kind: keyof typeof CHATS, right: string | false): Address => { if (!right) throw new Error(`This is not the address of a webhook. ${CHATS[kind].how}`); return { kind, url: right, host: new URL(right).hostname }; };
  if (isBelow(host, ["slack.com"])) return chat("slack", host === "hooks.slack.com" && /^\/services\/\w+\/\w+\/\w+$/.test(path) && `https://hooks.slack.com${path}`);
  if (isBelow(host, ["discord.com", "discordapp.com", "discord.gg"])) {
    const [, id, token] = /^\/api(?:\/v\d+)?\/webhooks\/(\d{1,30})\/([\w-]{1,200})(?:\/slack|\/github)?\/?$/.exec(path) ?? [], thread = url.searchParams.get("thread_id");
    return chat("discord", id && token ? `https://discord.com/api/webhooks/${id}/${token}${thread && /^\d{1,30}$/.test(thread) ? `?thread_id=${thread}` : ""}` : false);
  }
  if (isBelow(host, ["webhook.office.com", "outlook.office.com", "outlook.office365.com"])) throw new Error(`Microsoft switched addresses like this one off in 2026. ${CHATS.teams.how}`);
  if (isBelow(host, ["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft", "make.powerautomate.com"])) return chat("teams", false);
  if (TEAMS.some(name => host.endsWith(name.slice(1)))) { url.protocol = "https:"; url.port = ""; url.hash = ""; return chat("teams", path.includes("/triggers/") && url.href); }
  url.hash = "";
  return { kind: "own", url: url.href, host };
}

const TIME = 10_000, MOST = 500_000, BUSY = 60_000;
/** Ten seconds for one message, and an answer that nobody reads further than its first line. */
async function post(to: Address, body: string, headers: Record<string, string> = {}): Promise<Answer | OutsideProblem> {
  const address = to.kind === "discord" ? `${to.url}${to.url.includes("?") ? "&" : "?"}wait=true` : to.url;
  try { return await callOut(address, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, timeout: TIME, most: MOST, ...(to.kind === "own" ? {} : { hosts: CHATS[to.kind].hosts }) }); }
  catch (error) { if (error instanceof OutsideProblem) return error; throw error; }
}
const jsonOf = (answer: Answer): { code?: unknown; retry_after?: unknown; error?: { code?: unknown } } => { try { return Object(answer.json()); } catch { return {}; } };

/** What an answer of a chat means for the message, and for the webhook. */
function read(kind: keyof typeof CHATS, answer: Answer | OutsideProblem): Sent {
  const { name, how } = CHATS[kind];
  // Where it leads would stand in plain text beside an address that is encrypted, and can be the larger part of it.
  if (answer instanceof OutsideProblem && answer.why === "elsewhere") return { state: "refused", why: `${name} leads this address on to another one. ${how}` };
  if (answer instanceof OutsideProblem) return ["address", "private", "other"].includes(answer.why) ? { state: "refused", why: `${name} could not be reached: ${answer.message}` } : { state: "later", why: answer.why === "silent" ? `${name} did not answer in time.` : `${name} could not be reached: ${answer.message}`, wait: BUSY };
  const { status, headers } = answer, json = jsonOf(answer), code = kind === "slack" ? answer.text().trim().slice(0, 60) : kind === "discord" ? json.code : json.error?.code;
  if (status >= 200 && status < 300) return { state: "sent", status };
  if (status === 429 || status === 408 || status === 425 || status >= 500) return { state: "later", status, why: `${name} is busy (${status}).`, wait: Math.max(BUSY, askedToWait(headers) ?? 0, typeof json.retry_after === "number" ? json.retry_after * 1_000 : 0) };
  if (kind === "slack" && (code === "channel_is_archived" || code === "channel_not_found")) return { state: "gone", status, why: `The channel in Slack is archived or gone. Make a webhook for another one and put its address here.` };
  if (status === 404 || status === 410 || code === 50027 || (kind === "slack" && ["invalid_token", "no_service", "no_service_id", "no_active_hooks", "no_team", "team_disabled"].includes(String(code)))) return { state: "gone", status, why: `${name} does not know this webhook any more. ${how}` };
  if (kind === "discord" && code === 220001) return { state: "refused", status, why: "This channel of Discord is a forum. Make a webhook for an ordinary text channel." };
  if (kind === "teams" && code === "WorkflowTriggerIsNotEnabled") return { state: "refused", status, why: "The workflow in Teams is switched off. Switch it on again." };
  if (status === 401 || status === 403) return { state: "refused", status, why: kind === "teams" ? "The workflow in Teams does not let this message in. Let anyone trigger it." : `${name} does not let this webhook post. An admin there may have restricted it.` };
  return { state: "refused", status, why: `${name} turned the message down (${status}).` };
}
const log = (name: string, answer: Answer | OutsideProblem, what: string) => console.warn(`[frondsight] ${name} ${what}: ${answer instanceof OutsideProblem ? answer.why : `${answer.status} ${printable(answer.text().slice(0, 200))}`}`);

/**
 * One message into a channel, by the address of its webhook. A shape that a chat does not take (400) goes once more as plain
 * text, so that a rule nobody knew of costs the look and not the message. It never throws for what the other side does.
 */
export async function sendChat(address: string, note: Note): Promise<Sent> {
  let to: Address;
  try { to = readHook(address); } catch (error) { return { state: "refused", why: (error as Error).message }; }
  if (to.kind === "own") return { state: "refused", why: "This is not the address of a channel." };
  const { name } = CHATS[to.kind], answer = await post(to, JSON.stringify({ slack: slackBody, discord: discordBody, teams: teamsBody }[to.kind](note))), first = read(to.kind, answer);
  if (first.status !== 400 || first.state !== "refused" || to.kind === "teams" || /forum/.test(first.why)) { if (first.state === "refused") log(name, answer, "turned a message down"); return first; }
  const again = await post(to, JSON.stringify(to.kind === "slack" ? slackPlain(note) : discordPlain(note))), second = read(to.kind, again);
  log(name, answer, second.state === "sent" ? "took a message only as plain text" : "turned a message down");
  return second;
}

const HINTS: Record<number, string> = { 401: " It did not let the message in.", 403: " It did not let the message in.", 404: " There is nothing at this address.", 405: " It takes no POST.", 413: " The message was too large for it." };
/**
 * One message to a program of the customer's own, signed by the rules of Standard Webhooks with each of the secrets. Whoever
 * takes messages answers with a 2xx. 410 says that no more should come, and everything else is tried again.
 */
export async function sendOwn(address: string, secrets: string[], id: string, what: Happening, note?: Note, now = new Date()): Promise<Sent> {
  let to: Address;
  try { to = readHook(address); } catch (error) { return { state: "refused", why: (error as Error).message }; }
  const body = ownBody(what, note), signed = secrets.map(secret => standardHeaders(id, body, standardKey(secret), now));
  const answer = await post(to, body, { ...signed[0], "webhook-signature": signed.map(headers => headers["webhook-signature"]).join(" ") });
  if (answer instanceof OutsideProblem) return ["address", "private", "other"].includes(answer.why) ? { state: "refused", why: answer.message } : { state: "later", why: answer.why === "silent" ? `${to.host} did not answer within ten seconds.` : answer.why === "elsewhere" ? `${to.host} leads on to another address, such as one with a slash at the end. Give that one instead.` : `${to.host}: ${answer.message}`, wait: BUSY };
  const { status } = answer;
  if (status >= 200 && status < 300) return { state: "sent", status };
  if (status === 410) return { state: "gone", status, why: `${to.host} answered 410, which says that it wants no more messages.` };
  return { state: "later", status, why: `${to.host} answered ${status}.${HINTS[status] ?? (status >= 500 ? " Something broke over there." : "")}`, wait: Math.max(BUSY, askedToWait(answer.headers) ?? 0) };
}
