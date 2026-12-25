import type { NextConfig } from "next";

// Next.js reports how it is used to its makers. FrondSight reports nothing to anyone, and building it should not either.
process.env.NEXT_TELEMETRY_DISABLED ??= "1";

// The files of the script as scripts/build-tracker.mjs leaves them in "public". Beside each lies a packed one for every browser that takes brotli.
const SCRIPT = "/:file(f|f-more|f-moved|f-all).js", PACKED = [{ type: "header" as const, key: "accept-encoding", value: "(?:.*[, ])?br(?! *; *q=0(?:\\.0*)?(?:[, ]|$))(?:[,; ].*)?" }], OWN = "/p/:key/f.js";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // "npm run dev" would write a file called AGENTS.md into the project.
  agentRules: false,
  experimental: { agentUpgrade: false },
  serverExternalPackages: ["pg", "nodemailer"],
  // Read when somebody opens the documentation, so nothing in the code says that they belong to the app.
  outputFileTracingIncludes: { "/**": ["./docs/*.md", "./content/**/*.md", "./CHANGELOG.md"] },
  rewrites: async () => ({
    beforeFiles: [
      { source: SCRIPT, has: PACKED, destination: "/:file.js.br" },
      // The script again, for a site that passes it on by itself. See `lib/through/path.ts`. Such a site passes on only this one file, so it holds all of it.
      { source: OWN, has: PACKED, destination: "/f-all.js.br" }, { source: OWN, destination: "/f-all.js" },
    ],
    // Every page of the documentation as Markdown.
    afterFiles: [{ source: "/docs/:page(.+)\\.md", destination: "/docs/text/:page" }], fallback: [],
  }),
  redirects: async () => [{ source: "/docs.md", destination: "/docs/README.md", permanent: false }],
  async headers() {
    const shared = [{ key: "access-control-allow-origin", value: "*" }, { key: "cross-origin-resource-policy", value: "cross-origin" }], vary = { key: "vary", value: "accept-encoding" };
    return [
      // Everything but a widget, which is made to stand in somebody else's page and brings rules of its own.
      { source: "/((?!widget/).*)", headers: [
        { key: "x-frame-options", value: "DENY" }, { key: "x-content-type-options", value: "nosniff" }, { key: "referrer-policy", value: "same-origin" },
        { key: "x-robots-tag", value: "noindex" }, { key: "permissions-policy", value: "camera=(), microphone=(), geolocation=()" },
      ] },
      { source: SCRIPT, headers: [...shared, vary, { key: "cache-control", value: "public, max-age=3600, stale-while-revalidate=86400" }] },
      { source: OWN, headers: [vary, { key: "cache-control", value: "public, max-age=3600" }] },
      ...[SCRIPT, OWN].map(source => ({ source, has: PACKED, headers: [{ key: "content-type", value: "text/javascript; charset=utf-8" }, { key: "content-encoding", value: "br" }] })),
      { source: "/sdk/:path*", headers: shared },
      // The program for a terminal. A browser puts it into a file, because it is of no use on a page.
      { source: "/frondsight.cjs", headers: [{ key: "content-type", value: "text/javascript; charset=utf-8" }, { key: "content-disposition", value: 'attachment; filename="frondsight.cjs"' }, { key: "cache-control", value: "no-cache" }] },
      // A proxy in between that keeps an old one would keep it on every phone.
      { source: "/sw.js", headers: [{ key: "cache-control", value: "no-cache, no-store, must-revalidate" }] },
      // The name of a picture changes with what is in it. Only of a picture: "/pictures/sources" would be a page that asks people to sign in.
      { source: "/pictures/:file([\\w-]+\\.[0-9a-f]{8}\\.(?:webp|png))", headers: [{ key: "cache-control", value: "public, max-age=31536000, immutable" }] },
    ];
  },
};
export default config;
