import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** lib/push/client.ts in a browser that is made up around it. */
const KEY = "BPub", keyOf = (text: string) => new Uint8Array(Buffer.from(text, "base64url")).buffer;
interface Made { endpoint: string; key: string; gone?: boolean; stuck?: Error }
let client: typeof import("../lib/push/client.ts"), browser: { sub: Made | null; refuses?: string; closed: boolean; hangs: boolean; secret: boolean }, saved: Map<string, string>, told: { type: string }[], registered: unknown[][], page: Record<string, unknown>;
const subOf = (made: Made) => ({
  endpoint: made.endpoint, options: { applicationServerKey: keyOf(made.key) }, toJSON: () => ({ endpoint: made.endpoint, keys: { p256dh: "p", auth: "a" } }),
  unsubscribe: async () => { if (made.stuck) throw made.stuck; made.gone = true; if (browser.sub === made) browser.sub = null; return true; },
});
beforeEach(async () => {
  browser = { sub: null, closed: false, hangs: false, secret: false }; saved = new Map(); told = []; registered = [];
  const registration = {
    active: { postMessage: (message: { type: string }) => { told.push(message); } },
    pushManager: {
      getSubscription: async () => { if (browser.hangs) await new Promise(() => {}); if (browser.secret) throw new DOMException("private", "InvalidStateError"); return browser.sub && subOf(browser.sub); },
      subscribe: async ({ applicationServerKey }: { applicationServerKey: string }) => { if (browser.refuses) throw new DOMException("no", browser.refuses); return subOf(browser.sub = { endpoint: "https://push.example/new", key: applicationServerKey }); },
    },
  };
  page = { Notification: { permission: "default" } };
  const open = () => { if (browser.closed) throw new DOMException("closed", "SecurityError"); return saved; };
  for (const [name, value] of Object.entries({
    window: page, Notification: page.Notification, matchMedia: () => ({ matches: false }),
    localStorage: { getItem: (key: string) => open().get(key) ?? null, setItem: (key: string, value: string) => { open().set(key, value); }, removeItem: (key: string) => { open().delete(key); } },
    navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", platform: "Linux", maxTouchPoints: 0, serviceWorker: { ready: Promise.resolve(registration), register: async (...args: unknown[]) => { registered.push(args); return registration; }, getRegistration: async () => registration } },
  })) vi.stubGlobal(name, value);
  vi.resetModules(); client = await import("../lib/push/client.ts");
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const on = (endpoint = "https://push.example/1", key = KEY): Made => (browser.sub = { endpoint, key });
const renew = vi.fn<(address: object, was?: string) => Promise<boolean>>();
const start = (person = "p1") => client.startPush({ key: KEY, person, renew });
beforeEach(() => { renew.mockReset().mockResolvedValue(true); });

describe("every start of the app", () => {
  it("starts the worker, and hands the address over once a day", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-23T12:00:00Z"), toFake: ["Date"] });
    on(); await start(); await start();
    expect(registered[0]).toEqual(["/sw.js", { scope: "/", updateViaCache: "none" }]);
    expect(renew.mock.calls).toEqual([[{ endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } }, undefined]]);
    vi.setSystemTime(Date.parse("2026-12-24T12:00:01Z")); await start();
    expect(renew).toHaveBeenCalledTimes(2);
  });
  it("hands it over at once when the browser has a new address or somebody else is there", async () => {
    on(); await start(); on("https://push.example/2"); await start();
    expect(renew.mock.calls[1]).toEqual([expect.objectContaining({ endpoint: "https://push.example/2" }), "https://push.example/1"]);
    await start("p2"); expect(renew).toHaveBeenCalledTimes(3);
  });
  it("lets go of an address that is not on the list any more", async () => {
    const made = on(); renew.mockResolvedValue(false); await start();
    expect([made.gone, saved.size]).toEqual([true, 0]);
  });
  it("lets go of one that was made for another pair of keys, without asking", async () => {
    const made = on("https://push.example/1", "BOld"); await start();
    expect([made.gone, renew.mock.calls.length]).toEqual([true, 0]);
  });
  it("changes nothing while the server cannot be asked", async () => {
    const made = on(); renew.mockRejectedValue(new Error("no network"));
    await expect(start()).rejects.toThrow("no network");
    expect([made.gone, saved.size]).toEqual([undefined, 0]);
    renew.mockResolvedValue(true); await start(); expect(renew).toHaveBeenCalledTimes(2);
  });
  it("asks for nothing where messages are off, and works where storage is closed", async () => {
    await start(); expect([renew.mock.calls.length, saved.size]).toEqual([0, 0]);
    browser.closed = true; on(); await start(); await start(); expect(renew).toHaveBeenCalledTimes(2);
  });
  it("does nothing in a browser without workers", async () => {
    vi.stubGlobal("navigator", { userAgent: "x" }); await start(); expect(registered).toEqual([]);
  });
});

describe("the switch", () => {
  const save = vi.fn<(address: object) => Promise<unknown>>(), turnOn = () => client.turnOn({ key: KEY, person: "p1", save });
  beforeEach(() => { save.mockReset().mockResolvedValue({}); });
  it("switches on, and the next start has nothing to ask", async () => {
    await expect(turnOn()).rejects.toThrow("Messages are not ready yet. Reload the page, then try again.");
    await start(); await turnOn();
    expect(save.mock.calls).toEqual([[expect.objectContaining({ endpoint: "https://push.example/new" })]]);
    expect(await client.pushState()).toBe("on");
    await start(); expect(renew).not.toHaveBeenCalled();
  });
  it("says why the browser does not want to", async () => {
    await start();
    for (const [name, words] of [["NotAllowedError", "Allow them in its settings"], ["AbortError", "Try again later"], ["InvalidStateError", "for another FrondSight"], ["Other", "cannot switch messages on"]]) { browser.refuses = name; await expect(turnOn()).rejects.toThrow(words); }
    expect(save).not.toHaveBeenCalled();
  });
  it("stays off when the server did not take the address", async () => {
    await start(); save.mockRejectedValue(new Error("10 devices are the most there can be."));
    await expect(turnOn()).rejects.toThrow("10 devices are the most there can be.");
    expect([browser.sub, saved.size, await client.pushState()]).toEqual([null, 0, "off"]);
  });
  it("switches off as soon as the server or the browser knows", async () => {
    const forget = vi.fn(async (_: string): Promise<unknown> => undefined);
    let made = on(); await client.turnOff(forget); expect([forget.mock.calls, made.gone]).toEqual([[["https://push.example/1"]], true]);
    await client.turnOff(forget); expect(forget).toHaveBeenCalledTimes(1);
    made = on(); forget.mockRejectedValue(new Error("no network")); await client.turnOff(forget); expect(made.gone).toBe(true);
    made = on(); made.stuck = new Error("stuck"); forget.mockResolvedValue(undefined); await client.turnOff(forget);
    forget.mockRejectedValue(new Error("no network")); await expect(client.turnOff(forget)).rejects.toThrow("no network");
  });
  it("says what a page has to show", async () => {
    expect(await client.pushState()).toBe("off");
    on(); expect(await client.pushState()).toBe("on");
    browser.secret = true; expect(await client.pushState()).toBe("never"); browser.secret = false;
    (page.Notification as { permission: string }).permission = "denied"; expect(await client.pushState()).toBe("blocked");
    delete page.Notification; expect(await client.pushState()).toBe("never");
    for (const agent of [{ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" }, { userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 5 }]) { vi.stubGlobal("navigator", agent); expect(await client.pushState()).toBe("install"); }
    vi.stubGlobal("matchMedia", () => ({ matches: true })); expect(await client.pushState()).toBe("never");
    vi.stubGlobal("matchMedia", () => ({ matches: false })); vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Macintosh)", platform: "MacIntel", maxTouchPoints: 0 }); expect(await client.pushState()).toBe("never");
  });
});

describe("signing out", () => {
  it("lets go of the messages and of the kept sums", async () => {
    const made = on(); await start();
    expect([await client.letGo(), made.gone, saved.size, told]).toEqual(["https://push.example/1", true, 0, [{ type: "forget" }]]);
    expect(await client.letGo()).toBeUndefined();
  });
  it("is held up by nobody", async () => {
    const never = () => new Promise<never>(() => {}), quick = async () => { const before = Date.now(), given = await client.letGo(50); expect(Date.now() - before).toBeLessThan(1_000); return given; };
    // The server can still forget the address that was saved last.
    on(); await start(); browser.hangs = true; expect(await quick()).toBe("https://push.example/1"); expect([saved.size, told]).toEqual([0, [{ type: "forget" }]]); browser.hangs = false;
    on().stuck = new Error("stuck"); expect(await quick()).toBe("https://push.example/1");
    browser.closed = true; on("https://push.example/2"); expect(await quick()).toBe("https://push.example/2");
    vi.stubGlobal("navigator", { serviceWorker: { getRegistration: never } }); vi.resetModules(); client = await import("../lib/push/client.ts"); expect(await quick()).toBeUndefined();
  });
});

it("hands the sums to the worker, and the question of the browser to a button", async () => {
  await client.keepOverview({ person: "p1", site: { id: "s1", name: "Shop" }, period: "Today", at: 1, figures: [] }); await client.checkOverview("p1", ["s1"]);
  expect(told).toEqual([{ type: "keep", overview: expect.objectContaining({ person: "p1" }) }, { type: "check", person: "p1", sites: ["s1"] }]);
  const heard = new Map<string, (event: unknown) => void>(); vi.stubGlobal("addEventListener", (name: string, handler: never) => { heard.set(name, handler); }); vi.stubGlobal("removeEventListener", (name: string) => { heard.delete(name); });
  const event = { preventDefault: vi.fn(), prompt: vi.fn() }; let ask = () => {}; const stop = client.onInstallable(shown => { ask = shown; });
  heard.get("beforeinstallprompt")!(event); expect([event.preventDefault.mock.calls.length, event.prompt.mock.calls.length]).toEqual([1, 0]);
  ask(); expect(event.prompt).toHaveBeenCalledTimes(1); stop(); expect(heard.size).toBe(0);
});
