"use client";
/** Shown when not even the frame of the app could be made, so it brings its own markup and leans on nothing. */
export default function GlobalError() {
  return <html lang="en"><body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", padding: 24, fontFamily: "system-ui, sans-serif", background: "Canvas", color: "CanvasText", colorScheme: "light dark" }}>
    <main style={{ maxWidth: 420, display: "grid", gap: 16, justifyItems: "start" }}>
      <title>FrondSight</title>
      <h1 style={{ margin: 0, fontWeight: 500, fontSize: 28, letterSpacing: "-.03em" }}>FrondSight could not start this page</h1>
      <p style={{ margin: 0, lineHeight: 1.5 }}>It may be starting again after an update, or its database may be out of reach. Whoever runs this server finds the reason in its log.</p>
      <button type="button" onClick={() => location.reload()} style={{ font: "inherit", minHeight: 44, padding: "0 18px", borderRadius: 12, border: "1px solid", background: "transparent", color: "inherit", cursor: "pointer" }}>Try again</button>
    </main>
  </body></html>;
}
