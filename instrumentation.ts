export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { ready } = await import("./lib/core/db.ts");
  const { startScheduler } = await import("./lib/core/scheduler.ts");
  // The database may still be starting. Requests try again on their own, so a failure here is only worth a line.
  ready().then(() => console.log("[frondsight] database ready")).catch(error => console.error("[frondsight] database not ready:", error.message));
  startScheduler();
}
