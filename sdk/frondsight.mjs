/**
 * FrondSight server client. One file, no dependencies, Node 18 or newer, Deno, Bun and edge runtimes.
 * Copy it into your project, or import it from your FrondSight address at /sdk/frondsight.mjs.
 *
 *   const analytics = createFrondSight({ url: "https://analytics.example.com", key: process.env.FRONDSIGHT_WRITE_KEY });
 *   analytics.track("onboarding_completed", { accountId: org.id, userId: user.id, props: { plan: "pro" } });
 *   analytics.lead({ id: request.id, kind: "Demo request", visit: request.visit });
 *   await analytics.flush(); // before a serverless function returns
 */
export function createFrondSight({ url, key, flushAt = 20, flushAfterMs = 2000, maxWaiting = 10_000, onError = error => console.warn("[frondsight]", error.message), fetch: send = globalThis.fetch }) {
  const base = String(url || "").replace(/\/+$/, "");
  // Node 18 has no crypto of its own around, and an id only has to be another one each time.
  const uuid = () => globalThis.crypto?.randomUUID?.() ?? "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
  const enabled = Boolean(base && key);
  const running = new Set();
  let queue = [], waiting = 0, full = false, timer, sending = Promise.resolve();
  // Analytics must never take your app down, so a failure is reported and swallowed, also when the report itself fails.
  const report = error => { try { onError(error instanceof Error ? error : new Error(String(error))); } catch { /* nothing more to do */ } };

  async function post(path, body, attempt = 0) {
    try {
      const response = await send(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body, signal: AbortSignal.timeout(10_000) });
      if (response.status >= 500 || response.status === 429) throw Object.assign(new Error(`FrondSight answered ${response.status}`), { retry: true, after: Number(response.headers.get("retry-after")) || 0 });
      const result = await response.json().catch(() => ({}));
      if (!response.ok && !result.errors?.length) throw new Error(result.error || `FrondSight answered ${response.status}`);
      for (const error of result.errors || []) report(new Error(error.message));
      return result;
    } catch (error) {
      if (attempt < 2 && (error.retry || error.name === "TypeError" || error.name === "TimeoutError")) {
        await new Promise(resolve => setTimeout(resolve, Math.min(10_000, Math.max((error.after || 0) * 1000, 300 * 4 ** attempt))));
        return post(path, body, attempt + 1);
      }
      report(error);
    }
  }
  const watch = promise => { running.add(promise); void promise.finally(() => running.delete(promise)); return promise; };

  /** Sends everything that waits, and resolves when all of it has been answered, identify() included. */
  function flush() {
    clearTimeout(timer); timer = undefined;
    const events = queue; queue = [];
    for (let i = 0; i < events.length; i += 100) {
      const batch = events.slice(i, i + 100);
      sending = sending.then(() => post("/api/v1/events", `{"events":[${batch.join(",")}]}`)).then(() => { waiting -= batch.length; if (!waiting) full = false; });
      watch(sending);
    }
    return Promise.all([...running]).then(() => undefined);
  }

  return {
    /** options: accountId, userId, visit, props, revenue, currency, timestamp, id. One of the first three is required. Pass your own id to make a retry safe. */
    track(event, options = {}) {
      if (!enabled) return;
      if (waiting >= maxWaiting) { if (!full) report(new Error(`${maxWaiting} events are waiting to be sent. New ones are dropped until FrondSight answers.`)); full = true; return; }
      try {
        const timestamp = options.timestamp instanceof Date ? options.timestamp.toISOString() : options.timestamp || new Date().toISOString();
        // Written down now, so what you change in the object afterwards does not change the event.
        queue.push(JSON.stringify({ ...options, id: options.id ?? uuid(), event, timestamp }));
        waiting++;
      } catch (error) { return report(error); }
      if (queue.length >= flushAt) void flush();
      else if (!timer) { timer = setTimeout(flush, flushAfterMs); timer.unref?.(); }
    },
    /** options: accountId, userId, accountProps, userProps, accountCreatedAt, attribution, visit. Resolves with the account, the user and the visit it was about. */
    identify(options) {
      if (!enabled) return Promise.resolve();
      try { return watch(post("/api/v1/identify", JSON.stringify(options))); } catch (error) { report(error); return Promise.resolve(); }
    },
    /**
     * Somebody who raised a hand. options: id, kind, visit, accountId, userId, status, props, timestamp, path, attribution.
     * Send the same id again when you know more, such as the account the lead became.
     */
    lead(options) {
      if (!enabled) return Promise.resolve();
      // With an id of its own, a message that is sent twice after an error still counts once.
      try { return watch(post("/api/v1/leads", JSON.stringify(options.id == null && !options.visit ? { ...options, id: uuid() } : options))); } catch (error) { report(error); return Promise.resolve(); }
    },
    flush,
  };
}
