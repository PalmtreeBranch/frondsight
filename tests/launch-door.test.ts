import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Browser, form, signedIn } from "./signed-in.ts";
import { hostedOn, insert, makeMember, reset, stop, workspaceIn } from "./helpers.ts";
import { createElement, type ComponentType } from "react";
import Login from "../app/login/page.tsx";
import Home from "../app/page.tsx";
import Reset from "../app/reset/page.tsx";
import Signup from "../app/signup/page.tsx";
import Welcome from "../app/welcome/page.tsx";
import NewWorkspace from "../app/workspace/new/page.tsx";
import { PublicFrame } from "../components/public/frame.tsx";
import { askForSignup, reset as choose, welcome } from "../app/actions/auth.ts";
import { Providers } from "../components/app/providers.tsx";
import { pool } from "../lib/core/db.ts";
import { hosted } from "../lib/core/env.ts";
import { hostedProblems, supportEmail } from "../lib/operator.ts";
import { operate } from "../scripts/operator.ts";

/** What somebody sees who opens the address of a service before everything is set, or while its operator keeps strangers out. */

let off = () => {};
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };
beforeEach(async () => { service(); await reset(); });
afterEach(() => { off(); off = () => {}; vi.restoreAllMocks(); });
afterAll(stop);

const show = async (Page: unknown, query: Record<string, string> = {}, who = new Browser()): Promise<string> =>
  String(await who.show(props => createElement(Providers, { service: { hosted: hosted(), support: supportEmail() ?? null }, children: createElement(Page as ComponentType<any>, props) }), {}, query));
const words = (html: string) => html.replace(/<(script|style)[^>]*>.*?<\/\1>/gs, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
/** What stands above every page for the public, and nothing else of it. */
const strip = async () => words(/<header[^>]*>(.*?)<a href="\/"/s.exec(await show(() => createElement(PublicFrame, null, "")))![1]);
const customer = async () => { const workspace = await workspaceIn("active"); await makeMember("kim@example.com", "admin", workspace); await insert("agreements", { workspace_id: workspace, company: "Example Ltd", country: "Sweden", accepted_by: "kim@example.com", terms: "x", dpa: "x" }); };
const link = async (...args: string[]) => { const lines: string[] = []; await operate(args, line => lines.push(line)); return new URL(lines.find(line => line.startsWith("https://"))!).searchParams.get("token")!; };

/** Every way in which strangers cannot sign up. */
const SHUT: [string, Record<string, string | undefined>][] = [
  ["nothing but the address is set", Object.fromEntries(["SMTP_URL", "MAIL_FROM", "OPERATOR_NAME", "OPERATOR_ADDRESS", "OPERATOR_NUMBER", "OPERATOR_VAT", "OPERATOR_LAW", "SUPPORT_EMAIL", "DATA_REGION", "SUBPROCESSORS", "BILLING_STRIPE_KEY", "BILLING_STRIPE_WEBHOOK_SECRET"].map(name => [name, undefined]))],
  ["one setting is missing", { OPERATOR_LAW: undefined }], ["the operator keeps them out", { SIGNUP: "off" }], ["SIGNUP makes no sense", { SIGNUP: "maybe" }],
];

describe("whoever opens the address too early", () => {
  it("reads on every page that the service is being set up, and never what is missing", async () => {
    for (const [why, over] of SHUT) {
      service(over);
      for (const Page of [Home, Signup]) {
        const html = await show(Page), text = words(html);
        expect(text, why).toContain("This service is being set up"); expect(text, why).toContain("You cannot sign up here yet."); expect(html, why).toContain('href="/login"');
        // No form that would end in an error, and no way to one.
        expect(html, why).not.toMatch(/<form|href="\/signup"/);
        for (const problem of hostedProblems()) expect(text, why).not.toContain(problem.split(" to ")[0]);
        expect(text, why).not.toMatch(/OPERATOR_|SMTP|STRIPE_|SIGNUP|\.env/);
      }
      expect(await strip(), why).toMatch(/^This service is being set up\. Do you run this service\?/);
      expect(words(await show(Login)), why).not.toContain("No account yet?");
      // Somebody who writes the form by hand gets the same answer.
      expect(await new Browser().run(() => askForSignup(null, form({ email: "new@example.com" }))), why).toMatchObject({ ok: false, error: expect.stringMatching(/^Signing up is not open yet\./) });
    }
  });
  it("finds nothing of this once strangers can sign up", async () => {
    expect(await strip()).toBe(""); for (const Page of [Home, Signup, Login]) expect(words(await show(Page))).not.toMatch(/being set up|cannot sign up|run this service\?.*service\.sh ready/);
    expect(await show(Signup)).toContain("<form"); expect(words(await show(Login))).toContain("No account yet?");
  });
  it("hears that it is only for now when there are customers already, or when nobody can tell", async () => {
    await customer(); service({ SIGNUP: "off" });
    expect(await strip()).toMatch(/^Nobody new can sign up here at the moment\. Do you run/);
    const front = words(await show(Home)); expect(front).toContain("Nobody new can sign up here at the moment. Write to support@example.com, and you hear when you can."); expect(front).not.toContain("here yet");
    const text = words(await show(Signup)); expect(text).toContain("Nobody new can sign up here at the moment Write to support@example.com, and you hear when you can."); expect(text).not.toContain("being set up");
    await reset(); vi.spyOn(pool(), "query").mockRejectedValue(new Error("away") as never); vi.spyOn(pool(), "connect").mockRejectedValue(new Error("away") as never);
    expect(await strip()).toMatch(/^Nobody new can sign up here at the moment\./);
  });
});

describe("whoever runs the service", () => {
  it("reads at the sign-in how to get an account, as long as nobody can sign in", async () => {
    const text = async () => words(await show(Login));
    expect(await text()).toContain("Do you run this service? Nobody has an account here yet. Yours is made on the server, in the folder deploy/hosted:./service.sh account you@example.com");
    const token = await link("account", "jo@example.com"); expect(await text()).toContain("Do you run this service?");
    const jo = new Browser(), page = words(await show(Reset, { token }, jo));
    // Nothing ends with a first password, so nothing is said about it.
    expect(page).toContain("Choose a password It is for jo@example.com."); expect(page).not.toMatch(/new password|signed out|connect again/i);
    expect(await jo.run(() => choose(null, form({ token, password: "correct horse battery" })))).toBe("/");
    expect(await jo.show(Home)).toMatch(/^\/new\?workspace=/); expect(await text()).not.toContain("Do you run this service?");
    expect(words(await show(Reset, { token: await link("link", "jo@example.com") }))).toContain("Choose a new password It is for jo@example.com. With it your other devices are signed out");
  });
  it("can let somebody in by hand, and make a workspace as a customer would, while strangers wait outside", async () => {
    service({ SIGNUP: "off" });
    const token = await link("invite", "kim@example.com"), kim = new Browser();
    expect(await show(Welcome, { token }, kim)).toContain("<form"); expect(await kim.run(() => welcome(null, form({ token, password: "correct horse battery", company: "Example Ltd", country: "Sweden", accepts: "on" })))).toMatch(/^\//);
    expect(words(await show(NewWorkspace, {}, await signedIn(await makeMember("jo@example.com", "admin", null))))).toContain("Create workspace");
    // With a setting missing not even that works, and the page says so in place of a form that fails.
    service({ OPERATOR_LAW: undefined }); expect(words(await show(Welcome, { token }))).toContain("Nobody new can sign up here at the moment");
    expect(words(await show(NewWorkspace, {}, await signedIn(await makeMember("jo@example.com", "admin", null))))).toContain("You cannot make a workspace here yet.");
  });
  it("sees nothing of a service on an install of their own", async () => {
    off(); off = () => {};
    const text = words(await show(Login)); expect(text).not.toMatch(/run this service|service\.sh/);
    process.env.SIGNUP = "off"; try { for (const Page of [Signup, Welcome, Reset]) expect(await new Browser().show(Page)).toBe(404); expect(words(await show(Login))).toBe(text); } finally { delete process.env.SIGNUP; }
  });
});
