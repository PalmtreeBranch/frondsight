export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { rememberPeers } = await import("./lib/core/peer.ts");
  rememberPeers();
  const { startUp } = await import("./lib/core/start.ts");
  const { startScheduler } = await import("./lib/core/scheduler.ts");
  const { sleeps } = await import("./lib/core/env.ts");
  // Not waited for, so the app answers while the database is still starting. Where a process sleeps between two requests, the first one waits until the start is through, or until the database did not answer: what goes on after it could be cut off in the middle.
  const tried = new Promise<void>(go => { void startUp(startScheduler, go).then(go); });
  if (sleeps()) await tried;
}
