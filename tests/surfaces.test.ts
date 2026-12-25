import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { transformSync } from "esbuild";
import { signedIn } from "./signed-in.ts";
import { from, hostedOn, makeMember, makeSite, reset, sql, stop, workspaceIn } from "./helpers.ts";
import { createProductSites, createSite, saveSite } from "../app/actions/site.ts";
import { forgetSite, pairedSites, siteById } from "../lib/core/sites.ts";
import { normalizeProductPaths } from "../lib/core/surfaces.ts";
import { leftOutWritten, readRouteRules, whyOutsideRoute, writeRouteRules } from "../lib/ingest/left-out.ts";
import { recordServerEvents, takeHit } from "../lib/ingest/record.ts";
import { unifiedProductInstall } from "../lib/install.ts";
import { resolveRange } from "../lib/query/range.ts";
import { surfaceBridge } from "../lib/query/surfaces.ts";
import { pathKey } from "../lib/through/path.ts";
import { PER_WORKSPACE } from "../lib/workspace/caps.ts";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};

afterAll(stop);
beforeEach(async () => {
  await reset();
  delete (globalThis as Record<string, unknown>).__frondsightSkipped;
});

describe("surface route guardrails", () => {
  it("parses, formats, and evaluates includeHosts, includePaths, and excludePaths", () => {
    const rules = readRouteRules({
      includeHosts: "https://www.Voca.com/home, *.app.voca.com",
      includePaths: "/portal/*\n/app/*",
      excludePaths: "/portal/public/*",
    });
    expect(rules).toEqual({
      includeHosts: ["voca.com", "*.app.voca.com"],
      includePaths: ["/portal/*", "/app/*"],
      excludePaths: ["/portal/public/*"],
    });
    expect(writeRouteRules(rules)).toEqual({
      includeHosts: "voca.com, *.app.voca.com",
      includePaths: "/portal/*, /app/*",
      excludePaths: "/portal/public/*",
    });

    expect(whyOutsideRoute(rules, { hostname: "voca.com", path: "/portal" })).toBeNull();
    expect(whyOutsideRoute(rules, { hostname: "eu.app.voca.com", path: "/portal/billing" })).toBeNull();
    expect(whyOutsideRoute(rules, { hostname: "other.com", path: "/portal/billing" })).toBe("host");
    expect(whyOutsideRoute(rules, { hostname: "voca.com", path: "/pricing" })).toBe("page");
    expect(whyOutsideRoute(rules, { hostname: "voca.com", path: "/portal/public/terms" })).toBe("page");
    expect(whyOutsideRoute({}, { hostname: "anything.com", path: "/anything" })).toBeNull();
  });

  it("normalizes portal path prefixes to globs", () => {
    expect(normalizeProductPaths("/portal, /app/, /dashboard/*")).toEqual(["/portal/*", "/app/*", "/dashboard/*"]);
  });

  it("prevents cross-surface contamination on the same domain and across subdomains", async () => {
    const admin = await signedIn(await makeMember("owner@example.com"));
    const redirectPath = await admin.run(() => createProductSites(null, form({
      product_group: "Voca Solutions",
      split: "path",
      shared_hostnames: "vocasolutions.com",
      product_paths: "/portal, /app/*",
      timezone: "Europe/Stockholm",
      currency: "EUR",
      account_noun: "organization",
    }))) as string;
    expect(redirectPath).toMatch(/^\/[^/]+\/settings\?tab=install&paired=.+/);

    const mktId = redirectPath.slice(1, redirectPath.indexOf("/settings"));
    const portalId = new URL(`https://x.test${redirectPath}`).searchParams.get("paired")!;
    const mkt = (await siteById(mktId, true))!;
    const portal = (await siteById(portalId, true))!;

    expect(mkt.surface).toBe("marketing");
    expect(mkt.product_group).toBe("Voca Solutions");
    expect(mkt.aim).toBe("signups");
    expect(mkt.route_rules).toEqual({ includeHosts: ["vocasolutions.com"], excludePaths: ["/portal/*", "/app/*"] });

    expect(portal.surface).toBe("product");
    expect(portal.product_group).toBe("Voca Solutions");
    expect(portal.aim).toBe("revenue");
    expect(portal.route_rules).toEqual({ includeHosts: ["vocasolutions.com"], includePaths: ["/portal/*", "/app/*"] });
    expect((await pairedSites(mkt, true)).map(s => s.id)).toEqual([portal.id]);
    expect((await pairedSites(portal, true)).map(s => s.id)).toEqual([mkt.id]);

    // Send marketing + portal paths to BOTH sites: each site should only store its own surface.
    for (const siteId of [mkt.id, portal.id]) {
      expect(await takeHit(JSON.stringify({ s: siteId, n: "$pageview", u: "https://vocasolutions.com/pricing" }), from("1.2.3.4"))).toBe("ok");
      expect(await takeHit(JSON.stringify({ s: siteId, n: "$pageview", u: "https://vocasolutions.com/portal/dashboard" }), from("1.2.3.4"))).toBe("ok");
    }
    expect(await sql("select site_id, path from frondsight.events order by site_id, path")).toEqual([
      { site_id: mkt.id, path: "/pricing" },
      { site_id: portal.id, path: "/portal/dashboard" },
    ].sort((a, b) => a.site_id.localeCompare(b.site_id)));
    await leftOutWritten();
    const skipped = await sql<{ site_id: string; why: string; hits: number }>("select site_id, why, hits::int as hits from frondsight.skipped order by site_id");
    expect(skipped).toEqual([
      { site_id: mkt.id, why: "page", hits: 1 },
      { site_id: portal.id, why: "page", hits: 1 },
    ].sort((a, b) => a.site_id.localeCompare(b.site_id)));
  });

  it("isolates marketing root domain from portal subdomain even though hostAllowed permits subdomains", async () => {
    const admin = await signedIn(await makeMember("owner@example.com"));
    const redirectPath = await admin.run(() => createProductSites(null, form({
      product_group: "Voca Sub",
      split: "subdomain",
      marketing_hostnames: "vocasub.com",
      product_hostnames: "app.vocasub.com",
      timezone: "UTC",
      currency: "USD",
      account_noun: "workspace",
    }))) as string;

    const mktId = redirectPath.slice(1, redirectPath.indexOf("/settings"));
    const portalId = new URL(`https://x.test${redirectPath}`).searchParams.get("paired")!;

    await takeHit(JSON.stringify({ s: mktId, n: "$pageview", u: "https://app.vocasub.com/dashboard" }), from("5.6.7.8"));
    await takeHit(JSON.stringify({ s: mktId, n: "$pageview", u: "https://vocasub.com/" }), from("5.6.7.8"));
    await takeHit(JSON.stringify({ s: portalId, n: "$pageview", u: "https://app.vocasub.com/dashboard" }), from("5.6.7.8"));
    await takeHit(JSON.stringify({ s: portalId, n: "$pageview", u: "https://vocasub.com/" }), from("5.6.7.8"));

    expect(await sql("select site_id, hostname, path from frondsight.events order by site_id, path")).toEqual([
      { site_id: mktId, hostname: "vocasub.com", path: "/" },
      { site_id: portalId, hostname: "app.vocasub.com", path: "/dashboard" },
    ].sort((a, b) => a.site_id.localeCompare(b.site_id)));
  });
});

describe("product pair creation and site settings", () => {
  it("enforces workspace site cap atomically for 2 sites in hosted mode", async () => {
    const off = hostedOn();
    try {
      const ws = await workspaceIn("active" as never);
      const admin = await signedIn(await makeMember("cap@example.com", "admin", ws));
      // Fill up to PER_WORKSPACE.sites - 1 so there is only room for 1 more site, not 2.
      for (let i = 0; i < PER_WORKSPACE.sites - 1; i++) await makeSite(`fill_${i}`, { workspace_id: ws });
      const res = await admin.run(() => createProductSites(null, form({
        workspace: ws,
        product_group: "TooMany",
        split: "subdomain",
        marketing_hostnames: "toomany.com",
        product_hostnames: "app.toomany.com",
        currency: "EUR",
      })));
      expect(res).toMatchObject({ ok: false, error: expect.stringContaining(`room for ${PER_WORKSPACE.sites} sites`) });
      const rows = await sql<{ n: number }>("select count(*)::int as n from frondsight.sites where workspace_id = $1", [ws]);
      expect(rows[0].n).toBe(PER_WORKSPACE.sites - 1);
    } finally {
      off();
    }
  });

  it("supports surface/product_group on single site create and preserves/updates in saveSite", async () => {
    const admin = await signedIn(await makeMember("ed@example.com"));
    const createdPath = await admin.run(() => createSite(null, form({
      name: "Voca Web",
      hostnames: "voca.test",
      timezone: "UTC",
      currency: "EUR",
      surface: "marketing",
      product_group: "Voca",
    }))) as string;
    const siteId = createdPath.slice(1);
    const created = (await siteById(siteId, true))!;
    expect(created.surface).toBe("marketing");
    expect(created.product_group).toBe("Voca");
    expect(created.aim).toBe("signups");

    // Partial saveSite (without surface/route_rules keys) preserves existing surface & product_group
    expect(await admin.run(() => saveSite(siteId, form({ name: "Voca Web Renamed", currency: "EUR", timezone: "UTC" })))).toEqual({ ok: true });
    let updated = (await siteById(siteId, true))!;
    expect(updated.surface).toBe("marketing");
    expect(updated.product_group).toBe("Voca");

    // Explicit surface/group/route_rules update
    expect(await admin.run(() => saveSite(siteId, form({
      name: "Voca Portal",
      currency: "EUR",
      timezone: "UTC",
      surface: "product",
      product_group: "Voca Suite",
      include_hosts: "app.voca.test",
      include_paths: "/app/*",
      exclude_paths: "",
    })))).toEqual({ ok: true });
    forgetSite(siteId);
    updated = (await siteById(siteId, true))!;
    expect(updated.surface).toBe("product");
    expect(updated.product_group).toBe("Voca Suite");
    expect(updated.route_rules).toEqual({ includeHosts: ["app.voca.test"], includePaths: ["/app/*"] });
  });
});

describe("cross-surface bridge and unified install", () => {
  it("computes surfaceBridge metrics across paired marketing and product portal sites", async () => {
    const mkt = await makeSite("voca_mkt", { name: "Voca Marketing", surface: "marketing", product_group: "Voca", hostnames: ["voca.example"], currency: "EUR" });
    const prod = await makeSite("voca_prod", { name: "Voca Portal", surface: "product", product_group: "Voca", hostnames: ["app.voca.example"], currency: "EUR" });

    // Record 2 marketing visitors + 1 lead on marketing site
    await takeHit(JSON.stringify({ s: mkt.id, n: "$pageview", u: "https://voca.example/pricing", us: "google", um: "cpc" }), from("10.1.1.1"));
    await takeHit(JSON.stringify({ s: mkt.id, n: "lead", u: "https://voca.example/pricing", p: { kind: "Demo" } }), from("10.1.1.1"));
    await takeHit(JSON.stringify({ s: mkt.id, n: "$pageview", u: "https://voca.example/", us: "newsletter", um: "email" }), from("10.1.1.2"));

    // Record 1 new active paying account on portal site
    await recordServerEvents(prod, [
      { event: "signup_completed", accountId: "org_1", userId: "usr_1" },
      { event: "payment_succeeded", accountId: "org_1", revenue: 99, currency: "EUR" },
    ]);

    const range = resolveRange({ range: "30d" }, mkt.timezone);
    const bridge = await surfaceBridge(mkt, prod, range);
    expect(bridge.productGroup).toBe("Voca");
    expect(bridge.marketing.visitors).toBe(2);
    expect(bridge.marketing.visits).toBe(2);
    expect(bridge.marketing.leads).toBe(1);
    expect(bridge.marketing.topChannels.length).toBeGreaterThan(0);
    expect(bridge.product.activeAccounts).toBe(1);
    expect(bridge.product.newAccounts).toBe(1);
    expect(bridge.product.payingAccounts).toBe(1);
    expect(bridge.product.revenue).toBe(99);
    expect(bridge.bridge.visitorToNewAccountRate).toBe(0.5);
    expect(bridge.bridge.visitToActiveAccountRate).toBe(0.5);
  });

  it("generates unified single-script install and working dual-site Next.js proxy route", async () => {
    const mktKey = pathKey("voca_mkt");
    const prodKey = pathKey("voca_prod");
    const unified = unifiedProductInstall({
      origin: "https://stats.example.com",
      marketingSiteId: "voca_mkt",
      productSiteId: "voca_prod",
      marketingHostnames: ["voca.example"],
      productHostnames: ["voca.example"],
      productPaths: ["/portal/*", "/app/*"],
      marketingPathKey: mktKey,
      productPathKey: prodKey,
    });

    expect(unified.split).toBe("path");
    expect(unified.scriptTag).toContain('data-site="voca_mkt"');
    expect(unified.scriptTag).toContain('data-product-site="voca_prod"');
    expect(unified.scriptTag).toContain('data-product-paths="/portal,/app"');
    expect(unified.serverSdk).toContain("FRONDSIGHT_MARKETING_WRITE_KEY");
    expect(unified.serverSdk).toContain("FRONDSIGHT_PRODUCT_WRITE_KEY");

    // Verify generated proxy route dispatches marketing vs portal payloads to the right upstream pathKey and rejects unknown sites.
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(url.endsWith("/f.js") ? "/*js*/" : null, { status: url.endsWith("/f.js") ? 200 : 202 });
    });
    try {
      const { code } = transformSync(unified.proxyRoute, { loader: "ts", format: "esm" });
      const mod = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
      const getScript = await mod.GET(new Request("https://voca.example/stats/f.js"), { params: Promise.resolve({ file: "f.js" }) });
      expect(getScript.status).toBe(200);
      const postMkt = await mod.POST(new Request("https://voca.example/stats/e", { method: "POST", body: JSON.stringify({ s: "voca_mkt", n: "$pageview" }) }), { params: Promise.resolve({ file: "e" }) });
      expect(postMkt.status).toBe(202);
      const postProd = await mod.POST(new Request("https://voca.example/stats/e", { method: "POST", body: JSON.stringify({ s: "voca_prod", n: "$pageview" }) }), { params: Promise.resolve({ file: "e" }) });
      expect(postProd.status).toBe(202);
      const postUnknown = await mod.POST(new Request("https://voca.example/stats/e", { method: "POST", body: JSON.stringify({ s: "evil_site", n: "$pageview" }) }), { params: Promise.resolve({ file: "e" }) });
      expect(postUnknown.status).toBe(404);
      expect(calls).toEqual([
        `https://stats.example.com/p/${mktKey}/f.js`,
        `https://stats.example.com/p/${mktKey}/e`,
        `https://stats.example.com/p/${prodKey}/e`,
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
