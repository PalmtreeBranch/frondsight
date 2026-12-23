import type { ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { sendDue } from "../lib/alerts/due.ts";
import type { Outside } from "../lib/core/outside.ts";
import { addHook, testHook } from "../lib/hooks/hooks.ts";
import { encrypt } from "../lib/core/secret.ts";
import { forgetSite } from "../lib/core/sites.ts";
import { addDevice } from "../lib/push/devices.ts";
import { pushKey } from "../lib/push/send.ts";
import { openChats } from "./chat-services.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, UA } from "./helpers.ts";
import { openMailbox } from "./mailbox.ts";
import { openPushService } from "./push-service.ts";

const holder = globalThis as unknown as { __frondsightOutside?: Outside };
let chats: Awaited<ReturnType<typeof openChats>>, push: Awaited<ReturnType<typeof openPushService>>, box: Awaited<ReturnType<typeof openMailbox>>, undo: () => void;
beforeAll(async () => { chats = await openChats(); push = await openPushService((undo = hostedOn(), pushKey())); box = await openMailbox(); undo(); undo = hostedOn({ SMTP_URL: box.url, MAIL_FROM: "stats@example.com" }); });
beforeEach(async () => { await reset(); holder.__frondsightOutside = { instead: to => push.instead(to) ?? chats.instead(to) }; });
afterAll(async () => { delete holder.__frondsightOutside; await chats.close(); await push.close(); await box.close(); undo(); await stop(); });

it("sends one happening to five places, and goes on where one of them was busy", async () => {
  const slack = chats.slack(), site = await makeSite("s1", { name: "Shop", slack_webhook_enc: encrypt(slack.url) }), jo = await makeMember("jo@example.com", "admin", site.workspace_id), by = { id: jo.id, admin: true }, browser = push.browser();
  await addDevice(jo.id, { address: browser.address, userAgent: UA });
  const discord = chats.discord(), teams = chats.teams(), address = "https://hooks.example.com/in";
  const own = await addHook("s1", by, { address }), program = chats.channel(address, own.secret);
  const hooks = [own.hook, (await addHook("s1", by, { address: discord.url })).hook, (await addHook("s1", by, { address: teams.url })).hook];
  for (const hook of hooks) expect(await testHook(site, hook.id)).toMatchObject({ ok: true });
  for (const channel of [discord, teams, program]) channel.seen.length = 0;
  const rule = "10000000-0000-4000-8000-000000000000", about = { account: "acct_7", amount: "EUR 49.00", plan: "Growth", event: "A payment came in", campaign: "[win](https://evil.example)", path: "/s1/accounts/acct_7" };
  await insert("alert_rules", { id: rule, site_id: "s1", name: "x", kind: "payment", config: "{}", subject: "{{account}} pays {{amount}}", body: "Plan: {{plan}}\nCampaign: {{campaign}}" });
  for (const place of ["slack", `mail:${jo.id}`, `phone:${jo.id}`, ...hooks.map(hook => `hook:${hook.id}`)]) await insert("sent", { site_id: "s1", rule_id: rule, kind: "payment", key: "e1", place, about: JSON.stringify(about) });
  program.answer = (response, nth) => { if (nth === 2) response.writeHead(503).end(); };
  await Promise.all([1, 2].map(() => sendDue(async () => {})));
  const waiting = async () => (await sql("select place, attempts, last_error, try_at > now() + interval '4 minutes' as later from frondsight.sent where delivered_at is null"));
  expect(await waiting()).toEqual([{ place: `hook:${own.hook.id}`, attempts: 1, last_error: "hooks.example.com answered 503. Something broke over there.", later: true }]);
  // Somebody writes other words meanwhile. The second try says what the first one said, because it is the same message.
  const say = (subject: string, body: string) => sql("update frondsight.alert_rules set subject = $1, body = $2 where id = $3", [subject, body, rule]); await say("Other words", "Other words");
  await sql("update frondsight.sent set try_at = now() where delivered_at is null"); await sendDue(async () => {});
  expect(await waiting()).toEqual([]); await say("{{account}} pays {{amount}}", "Plan: {{plan}}\nCampaign: {{campaign}}");
  const [first, second] = program.came.slice(-2).map(({ body }) => JSON.parse(body).data.message); expect(second).toEqual(first); expect(second).toMatchObject({ subject: "acct_7 pays EUR 49.00", text: expect.stringContaining("Plan: Growth") });
  for (const channel of [slack, discord, teams]) expect([channel.seen.length, channel.seen[0].text, channel.seen[0].signs]).toEqual([1, "acct_7 pays EUR 49.00\nPlan: Growth\nCampaign: [win](https://evil.example)\nOpen it in FrondSight", []]);
  // Whoever picks up the phone does not read which account it was.
  expect(browser.shown).toMatchObject([{ title: "Somebody pays EUR 49.00", navigate: "https://stats.example.com/s1/accounts/acct_7" }]);
  expect(JSON.stringify(browser.shown[0])).not.toMatch(/acct_7 /);
  expect([box.letters.length, box.letters[0].headers.subject, box.letters[0].headers["list-unsubscribe-post"]]).toEqual([1, "acct_7 pays EUR 49.00", "List-Unsubscribe=One-Click"]);
  // A tap on one of five payments leads to that one, so they stand beside each other. The same one tried again does not.
  for (const n of [2, 3]) await insert("sent", { site_id: "s1", rule_id: rule, kind: "payment", key: `e${n}`, place: `phone:${jo.id}`, about: JSON.stringify({ ...about, amount: `EUR ${n}.00` }) });
  browser.shown.length = 0; await say("{{account}} pays {{amount}}", "On {{plan}}: {{account}}"); await sendDue(async () => {});
  expect(browser.shown.map(message => [message.title, message.body, message.tag])).toEqual([2, 3].map(n => [`Somebody pays EUR ${n}.00`, "On Growth: somebody", `s1 e${n}`]));
  // A rule that was deleted holds nobody up, and a site that was closed neither.
  await insert("sent", { site_id: "s1", kind: "payment", key: "e4", place: `phone:${jo.id}`, about: JSON.stringify(about) });
  await makeSite("s2"); await insert("sent", { site_id: "s2", kind: "payment", key: "e1", place: `mail:${jo.id}`, about: "{}" }); await sql("update frondsight.sites set closed_at = now() where id = 's2'"); forgetSite("s2");
  browser.shown.length = 0; await sendDue(async () => {});
  expect(browser.shown.map(message => message.title)).toEqual(["A payment came in"]);
  expect(await sql("select site_id, try_at from frondsight.sent where delivered_at is null")).toEqual([{ site_id: "s2", try_at: null }]);
});

it("lets an alert go before the summaries of fifty sites", async () => {
  const slack = chats.slack(), { workspace_id } = await makeSite("s00", { name: "Site 0", slack_webhook_enc: encrypt(slack.url) }), id = (n: number) => `s${String(n).padStart(2, "0")}`;
  for (let n = 1; n < 50; n++) await makeSite(id(n), { workspace_id, name: `Site ${n}`, slack_webhook_enc: encrypt(slack.url) });
  for (let n = 0; n < 50; n++) await insert("sent", { site_id: id(n), kind: "weekly", key: "week:2026-12-21", place: "slack", at: new Date(Date.now() - 60_000), try_at: new Date(Date.now() - 60_000), about: JSON.stringify({ path: `/${id(n)}`, words: { subject: `Week of ${n}`, body: "" } }) });
  for (const n of [49, 30]) await insert("sent", { site_id: id(n), kind: "event", key: "e:1", place: "slack", about: JSON.stringify({ path: `/${id(n)}`, words: { subject: `Signup at ${n}`, body: "" } }) });
  // Six sites have their turn at the same moment, in each of two processes. So nobody gets an answer until twelve messages are there, the first of each of the twelve.
  const held: ServerResponse[] = []; slack.answer = response => { held.push(response); if (slack.came.length >= 12) for (const one of held.splice(0)) one.writeHead(200).end("ok"); };
  await Promise.all([sendDue(async () => {}), sendDue(async () => {})]); const heads = slack.came.map(({ body }) => (JSON.parse(body) as { text: string }).text.split("\n")[0]); expect(heads).toHaveLength(52); expect(new Set(heads).size).toBe(52);
  const first = (n: number) => heads.findIndex(head => head.endsWith(` ${n}`)); expect([49, 30].filter(n => first(n) >= 12)).toEqual([]);
  // To one place they go in the order in which they came up, so its own summary is all that such a site has before its alert.
  for (const n of [49, 30]) expect(heads.filter(head => head.endsWith(` ${n}`))).toEqual([`Week of ${n}`, `Signup at ${n}`]);
});
