import { signedIn } from "./signed-in.ts";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as listSegmentsRoute, POST as createSegmentRoute } from "../app/api/app/[site]/segments/route.ts";
import { DELETE as deleteSegmentRoute } from "../app/api/app/[site]/segments/[id]/route.ts";
import { conversionFile } from "../lib/ads/conversions.ts";
import { openSite, siteFor, sitesFor, workspacesFor } from "../lib/auth/access.ts";
import { siteById } from "../lib/core/sites.ts";
import { recordBrowserHit, recordServerEvents } from "../lib/ingest/record.ts";
import { from, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";

beforeEach(reset);
afterAll(stop);

describe("RBAC: only_sites and editor role enforcement", () => {
  it("restricts siteFor, sitesFor, and workspacesFor site counts to only_sites when set", async () => {
    const ws = await workspaceIn("active");
    await makeSite("s1", { workspace_id: ws, name: "Shop" });
    await makeSite("s2", { workspace_id: ws, name: "Docs" });
    const ed = await makeMember("ed@example.com", "viewer", ws);
    await sql("update frondsight.workspace_members set role = 'editor', only_sites = $1 where workspace_id = $2 and member_id = $3", [["s1"], ws, ed.id]);

    expect(await siteFor(ed.id, "s1")).toMatchObject({ role: "editor", site: { id: "s1" } });
    expect(await siteFor(ed.id, "s2")).toBeUndefined();
    expect((await sitesFor(ed.id)).map(s => s.id)).toEqual(["s1"]);
    expect((await workspacesFor(ed.id))[0].sites).toBe(1);
  });

  it("allows editors granular manage rights while blocking admin-only operations", async () => {
    const ws = await workspaceIn("active");
    await makeSite("s1", { workspace_id: ws });
    const ed = await makeMember("ed@example.com", "viewer", ws);
    await sql("update frondsight.workspace_members set role = 'editor' where workspace_id = $1 and member_id = $2", [ws, ed.id]);
    const browser = await signedIn(ed);

    await expect(browser.run(() => openSite("s1", "manage"))).resolves.toMatchObject({ member: { role: "editor" } });
    await expect(browser.run(() => openSite("s1", "admin"))).rejects.toThrow("Only an admin can do this.");
  });
});

describe("ad click ID capture and offline conversion export", () => {
  const GCLID = "Cj0KCQiA1234567890abcdef";

  it("stores click_ids only when keep_click_ids is on and the visitor consented, then exports them via conversionFile", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const offSite = await makeSite("s_off", { timezone: "UTC", currency: "EUR" });
    await recordBrowserHit(offSite, { s: "s_off", n: "$pageview", u: "https://example.com/", vid: "visitor-consented-1234", ci: "gclid", cid: { gclid: GCLID } }, from("203.0.113.10"), now);
    expect((await sql("select click_ids from frondsight.sessions where site_id = 's_off'"))[0].click_ids).toBeNull();

    await makeSite("s_on", { timezone: "UTC", currency: "EUR" });
    await sql("update frondsight.sites set keep_click_ids = true where id = 's_on'");
    const onSite = (await siteById("s_on", true))!;
    expect(onSite.keep_click_ids).toBe(true);

    // Without persistent consent (no vid), click_ids must not be stored.
    await recordBrowserHit(onSite, { s: "s_on", n: "$pageview", u: "https://example.com/", ci: "gclid", cid: { gclid: GCLID } }, from("203.0.113.11"), now);
    expect((await sql("select click_ids from frondsight.sessions where site_id = 's_on'"))[0].click_ids).toBeNull();

    // With persistent consent, click_ids are captured and flow into conversionFile().
    await recordBrowserHit(onSite, { s: "s_on", n: "$pageview", u: "https://example.com/pricing", vid: "visitor-consented-5678", aid: "org_paid", ci: "gclid", cid: { gclid: GCLID } }, from("203.0.113.12"), now);
    await recordServerEvents(onSite, [{ event: "payment", accountId: "org_paid", revenue: 99, currency: "EUR", timestamp: new Date("2026-12-20T13:00:00Z").toISOString() }], new Date("2026-12-20T13:00:00Z"));

    const file = await conversionFile(onSite, { platform: "google", from: "2026-12-19", to: "2026-12-21", now: new Date("2026-12-21T12:00:00Z") });
    expect(file.purchases).toBe(1);
    expect(file.text).toContain(GCLID);
    expect(file.text).toContain("99");
  });
});

describe("saved filter segments CRUD API", () => {
  it("supports list, create, and delete with RBAC (editor/admin write, viewer read-only, only_sites isolated)", async () => {
    const ws = await workspaceIn("active");
    await makeSite("s1", { workspace_id: ws });
    await makeSite("s2", { workspace_id: ws });
    const admin = await makeMember("admin@example.com", "admin", ws);
    const editor = await makeMember("editor@example.com", "viewer", ws);
    const viewer = await makeMember("viewer@example.com", "viewer", ws);
    await sql("update frondsight.workspace_members set role = 'editor', only_sites = $1 where workspace_id = $2 and member_id = $3", [["s1"], ws, editor.id]);

    const adminB = await signedIn(admin), editorB = await signedIn(editor), viewerB = await signedIn(viewer);
    const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    // Viewer cannot create
    expect((await viewerB.ask(createSegmentRoute as any, "/api/app/s1/segments", { site: "s1" }, post({ name: "Paid EU", filters: { channel: "Paid search" } }))).status).toBe(403);

    // Editor can create on s1, cannot access s2
    const created = await editorB.ask(createSegmentRoute as any, "/api/app/s1/segments", { site: "s1" }, post({ name: "Paid EU", filters: { channel: "Paid search", country: "SE" } }));
    expect(created.status).toBe(201);
    const { segment } = await created.json();
    expect(segment).toMatchObject({ name: "Paid EU", filters: { channel: "Paid search", country: "SE" } });
    expect((await editorB.ask(listSegmentsRoute as any, "/api/app/s2/segments", { site: "s2" })).status).toBe(404);

    // Invalid empty filters rejected
    expect((await adminB.ask(createSegmentRoute as any, "/api/app/s1/segments", { site: "s1" }, post({ name: "Empty", filters: {} }))).status).toBe(400);

    // Viewer can list segments
    const listed = await viewerB.ask(listSegmentsRoute as any, "/api/app/s1/segments", { site: "s1" });
    expect(listed.status).toBe(200);
    expect((await listed.json()).segments).toHaveLength(1);

    // Viewer cannot delete; admin can delete
    expect((await viewerB.ask(deleteSegmentRoute as any, `/api/app/s1/segments/${segment.id}`, { site: "s1", id: segment.id }, { method: "DELETE" })).status).toBe(403);
    expect((await adminB.ask(deleteSegmentRoute as any, `/api/app/s1/segments/${segment.id}`, { site: "s1", id: segment.id }, { method: "DELETE" })).status).toBe(200);
    expect((await (await adminB.ask(listSegmentsRoute as any, "/api/app/s1/segments", { site: "s1" })).json()).segments).toEqual([]);
  });
});
