/**
 * FrondSight server client. One file, no dependencies, Node 18 or newer, Deno, Bun and edge runtimes.
 * Copy it into your project, or import it from your FrondSight address at /sdk/frondsight.mjs.
 *
 *   const analytics = createFrondSight({ url: "https://analytics.example.com", key: process.env.FRONDSIGHT_WRITE_KEY });
 *   analytics.track("onboarding_completed", { accountId: org.id, userId: user.id, props: { plan: "pro" } });
 *   await analytics.flush(); // before a serverless function returns
 */
export function createFrondSight({ url, key, flushAt = 20, flushAfterMs = 2000, onError = error => console.warn("[frondsight]", error.message), fetch: send = globalThis.fetch }) {
  const base = String(url || "").replace(/\/$/, "");
  const enabled = Boolean(base && key);
  let queue = [], timer, sending = Promise.resolve();

  async function post(path, body, attempt = 0) {
    try {
      const response = await send(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      if (response.status >= 500 || response.status === 429) throw Object.assign(new Error(`FrondSight answered ${response.status}`), { retry: true });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `FrondSight answered ${response.status}`);
      for (const error of result.errors || []) onError(new Error(error.message));
      return result;
    } catch (error) {
      if (attempt < 2 && (error.retry || error.name === "TypeError" || error.name === "TimeoutError")) {
        await new Promise(resolve => setTimeout(resolve, 300 * 4 ** attempt));
        return post(path, body, attempt + 1);
      }
      // Analytics must never take your app down, so a failure is reported and swallowed.
      onError(error);
    }
  }

  function flush() {
    clearTimeout(timer); timer = undefined;
    const events = queue; queue = [];
    for (let i = 0; i < events.length; i += 100) { const batch = events.slice(i, i + 100); sending = sending.then(() => post("/api/v1/events", { events: batch })); }
    return sending;
  }

  return {
    /** options: accountId, userId, props, revenue, currency, timestamp, id. Pass your own id to make a retry safe. */
    track(event, options = {}) {
      if (!enabled) return;
      const timestamp = options.timestamp instanceof Date ? options.timestamp.toISOString() : options.timestamp || new Date().toISOString();
      queue.push({ id: globalThis.crypto.randomUUID(), ...options, event, timestamp });
      if (queue.length >= flushAt) void flush();
      else if (!timer) { timer = setTimeout(flush, flushAfterMs); timer.unref?.(); }
    },
    /** options: accountId, userId, accountProps, userProps, accountCreatedAt, attribution */
    identify(options) { return enabled ? post("/api/v1/identify", options) : Promise.resolve(); },
    flush,
  };
}
