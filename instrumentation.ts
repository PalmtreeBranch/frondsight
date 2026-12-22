export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { rememberPeers } = await import("./lib/core/peer.ts");
  rememberPeers();
  const { startUp } = await import("./lib/core/start.ts");
  const { startScheduler } = await import("./lib/core/scheduler.ts");
  // Not waited for, so the app answers while the database is still starting.
  void startUp(startScheduler);
}
