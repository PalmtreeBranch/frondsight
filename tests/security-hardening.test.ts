import { signedIn } from "./signed-in.ts";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as stripePost } from "../app/api/stripe/[site]/route.ts";
import { GET as liveGet } from "../app/api/app/[site]/live/route.ts";
import { canReach } from "../lib/alerts/notify.ts";
import { encrypt } from "../lib/core/secret.ts";
import { siteById } from "../lib/core/sites.ts";
import { countLeftOut, firstLeftOut, leftOutWritten } from "../lib/ingest/left-out.ts";
import { inHitLine } from "../lib/ingest/lines.ts";
import { limits } from "../lib/ingest/ratelimit.ts";
import { originFromHeaders } from "../lib/origin.ts";
import { addDevice } from "../lib/push/devices.ts";
import { pushKey } from "../lib/push/send.ts";
import { searchState } from "../lib/search/connection.ts";
import { hostedOn, insert, makeMember, makeSite, reset, sql, stop, UA, workspaceIn } from "./helpers.ts";
import { openPushService } from "./push-service.ts";

let undo = () => {};
beforeEach(async () => { await reset(); undo = () => {}; });
afterEach(() => { undo(); vi.restoreAllMocks(); });
afterAll(stop);

describe("originFromHeaders sanitization", () => {
  const headers = (entries: Record<string, string>) => new Headers(entries);

  it("extracts the first comma-separated forwarded host and valid proto", () => {
    expect(originFromHeaders(headers({ "x-forwarded-host": "stats.example.com, internal.proxy", "x-forwarded-proto": "https, http" }))).toBe("https://stats.example.com");
    expect(originFromHeaders(headers({ host: "localhost:3000" }))).toBe("http://localhost:3000");
    expect(originFromHeaders(headers({ host: "[::1]:3000" }))).toBe("http://[::1]:3000");
  });

  it("rejects header injection, paths, credentials, and invalid protocols", () => {
    const cases: Record<string, string>[] = [
      { "x-forwarded-host": 'evil.com", realm="pwn' },
      { "x-forwarded-host": "user:pass@evil.com" },
      { "x-forwarded-host": "evil.com/path?x=1" },
      { "x-forwarded-host": "evil.com evil2.com" },
      { host: "" },
    ];
    for (const bad of cases) expect(originFromHeaders(headers(bad))).toBe("http://localhost:3000");
    expect(originFromHeaders(headers({ host: "stats.example.com", "x-forwarded-proto": "javascript" }))).toBe("https://stats.example.com");
  });
});

describe("shared hit line across route bundles", () => {
  it("stores the hit line state on globalThis.__frondsightHitLine", async () => {
    const holder = globalThis as unknown as { __frondsightHitLine?: unknown };
    expect(holder.__frondsightHitLine).toBeDefined();
    expect(await inHitLine("s1", "v1", async () => "ok")).toBe("ok");
  });
});

describe("canReach with Web Push devices", () => {
  it("returns true when an alert recipient has a registered push device even without SMTP or Slack", async () => {
    undo = hostedOn({ SMTP_URL: "", MAIL_FROM: "" });
    const service = await openPushService(pushKey());
    try {
      const workspace = await workspaceIn("active"), site = await makeSite("s1", { workspace_id: workspace, alert_emails: ["jo@example.com"] });
      const member = await makeMember("jo@example.com", "admin", workspace);
      expect(await canReach(site)).toBe(false);
      await addDevice(member.id, { address: service.browser().address, userAgent: UA });
      expect(await canReach((await siteById("s1", true))!)).toBe(true);
    } finally { await service.close(); }
  });
});

describe("searchState workspace scoping", () => {
  it("does not expose an ex-member's updated email address after they leave the workspace", async () => {
    const ws1 = await workspaceIn("active"), ws2 = await workspaceIn("active");
    await makeSite("s1", { workspace_id: ws1 });
    const jo = await makeMember("old@example.com", "admin", ws1);
    await sql("insert into frondsight.workspace_members (workspace_id, member_id, role) values ($1, $2, 'admin')", [ws2, jo.id]);
    await insert("outside", { site_id: "s1", service: "google_search", kind: "key", secret_enc: encrypt(JSON.stringify({ client_email: "bot@p.iam.gserviceaccount.com" })), settings: JSON.stringify({}), created_by: jo.id });
    expect((await searchState("s1")).by).toEqual({ id: jo.id, email: "old@example.com" });
    await sql("delete from frondsight.workspace_members where workspace_id = $1 and member_id = $2", [ws1, jo.id]);
    await sql("update frondsight.members set email = 'personal@newco.example' where id = $1", [jo.id]);
    expect((await searchState("s1")).by).toBeNull();
  });
});

describe("live route rate-limit scoping", () => {
  it("applies limits.pages to liveNow and liveHistory while leaving ?brief=1 free on hosted installs", async () => {
    undo = hostedOn();
    const ws = await workspaceIn("active");
    await makeSite("s1", { workspace_id: ws });
    const member = await makeMember("jo@example.com", "admin", ws);
    const browser = await signedIn(member);
    // Exhaust limits.pages for this workspace.
    while (limits.pages.allow(ws)) {}
    const brief = await browser.ask(liveGet as any, "/api/app/s1/live?brief=1", { site: "s1" });
    expect(brief.status).toBe(200);
    const full = await browser.ask(liveGet as any, "/api/app/s1/live", { site: "s1" });
    expect(full.status).toBe(503);
    const history = await browser.ask(liveGet as any, "/api/app/s1/live?history=1", { site: "s1" });
    expect(history.status).toBe(503);
  });
});

describe("uniform Stripe webhook rejection", () => {
  it("returns uniform 400 signature error for unknown or unconnected sites", async () => {
    await makeSite("s1");
    for (const id of ["s1", "does-not-exist"]) {
      const response = await stripePost(new Request(`https://stats.example.com/api/stripe/${id}`, { method: "POST", body: "{}" }), { params: Promise.resolve({ site: id }) });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "The signature does not match." });
    }
  });
});

describe("left-out serverless batch flushing", () => {
  it("signals firstLeftOut once per batch and resets after leftOutWritten", async () => {
    await makeSite("s1");
    await leftOutWritten();
    expect(firstLeftOut()).toBe(false);
    countLeftOut("s1", "page", new Date("2026-12-25T12:00:00Z"));
    expect(firstLeftOut()).toBe(true);
    expect(firstLeftOut()).toBe(false);
    await leftOutWritten();
    const rows = await sql<{ hits: number }>("select hits::int as hits from frondsight.skipped where site_id = 's1' and why = 'page'");
    expect(rows).toEqual([{ hits: 1 }]);
    expect(firstLeftOut()).toBe(false);
  });
});
