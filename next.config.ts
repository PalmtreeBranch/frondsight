import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["pg", "nodemailer"],
  async headers() {
    const shared = [{ key: "access-control-allow-origin", value: "*" }, { key: "cross-origin-resource-policy", value: "cross-origin" }];
    return [
      { source: "/:path*", headers: [
        { key: "x-frame-options", value: "DENY" }, { key: "x-content-type-options", value: "nosniff" }, { key: "referrer-policy", value: "same-origin" },
        { key: "x-robots-tag", value: "noindex" }, { key: "permissions-policy", value: "camera=(), microphone=(), geolocation=()" },
      ] },
      { source: "/f.js", headers: [...shared, { key: "cache-control", value: "public, max-age=3600, stale-while-revalidate=86400" }] },
      { source: "/sdk/:path*", headers: shared },
    ];
  },
};
export default config;
