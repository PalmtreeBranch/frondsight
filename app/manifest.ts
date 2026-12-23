import type { MetadataRoute } from "next";

/** What a phone or a computer needs to put FrondSight on its home screen as an app. Next.js serves it as /manifest.webmanifest and names it on every page. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    // Never change `id`. Phones know the app that somebody installed by it.
    id: "/", name: "FrondSight", short_name: "FrondSight", description: "Your visitors, your customers and what they pay.",
    start_url: "/", scope: "/", display: "standalone", background_color: "#090C0A", theme_color: "#090C0A",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
