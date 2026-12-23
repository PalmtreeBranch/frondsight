import type { NextConfig } from "next";

// Next.js reports how it is used to its makers. FrondSight reports nothing to anyone, and building it should not either.
process.env.NEXT_TELEMETRY_DISABLED ??= "1";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // "npm run dev" would write a file called AGENTS.md into the project.
  agentRules: false,
  experimental: { agentUpgrade: false },
  serverExternalPackages: ["pg", "nodemailer"],
  // Read when somebody opens the documentation, so nothing in the code says that they belong to the app.
  outputFileTracingIncludes: { "/**": ["./docs/*.md", "./CHANGELOG.md"] },
  rewrites: async () => [
    // The script again, for a site that passes it on by itself. See `lib/through/path.ts`.
    { source: "/p/:key/f.js", destination: "/f.js" },
    // Every page of the documentation as Markdown.
    { source: "/docs/:page(.+)\\.md", destination: "/docs/text/:page" },
  ],
  redirects: async () => [{ source: "/docs.md", destination: "/docs/README.md", permanent: false }],
  async headers() {
    const shared = [{ key: "access-control-allow-origin", value: "*" }, { key: "cross-origin-resource-policy", value: "cross-origin" }];
    return [
      // Everything but a widget, which is made to stand in somebody else's page and brings rules of its own.
      { source: "/((?!widget/).*)", headers: [
        { key: "x-frame-options", value: "DENY" }, { key: "x-content-type-options", value: "nosniff" }, { key: "referrer-policy", value: "same-origin" },
        { key: "x-robots-tag", value: "noindex" }, { key: "permissions-policy", value: "camera=(), microphone=(), geolocation=()" },
      ] },
      { source: "/f.js", headers: [...shared, { key: "cache-control", value: "public, max-age=3600, stale-while-revalidate=86400" }] },
      { source: "/p/:key/f.js", headers: [{ key: "cache-control", value: "public, max-age=3600" }] },
      { source: "/sdk/:path*", headers: shared },
      // A proxy in between that keeps an old one would keep it on every phone.
      { source: "/sw.js", headers: [{ key: "cache-control", value: "no-cache, no-store, must-revalidate" }] },
      // The name of a picture changes with what is in it. Only of a picture: "/pictures/sources" would be a page that asks people to sign in.
      { source: "/pictures/:file([\\w-]+\\.[0-9a-f]{8}\\.(?:webp|png))", headers: [{ key: "cache-control", value: "public, max-age=31536000, immutable" }] },
    ];
  },
};
export default config;
