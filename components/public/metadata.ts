import type { Metadata } from "next";
import { publicUrl } from "@/lib/core/env.ts";
import { signupOpen } from "@/lib/operator.ts";
import { TITLE } from "./pages.ts";
import { link } from "./pictures.ts";

/** What search engines, browsers and chats read about a public page. It may be listed once nothing is missing any more, and addresses are left out while nobody has said what ours is. */
export function publicMetadata(path: string, title: string | { absolute: string }, description: string): Metadata {
  const address = publicUrl(), name = typeof title === "string" ? title : title.absolute;
  return {
    title, description, ...(signupOpen() && { robots: { index: true, follow: true } }),
    ...(address && {
      metadataBase: new URL(address), alternates: { canonical: path }, twitter: { card: "summary_large_image" },
      openGraph: { type: "website", siteName: "FrondSight", locale: "en", url: path, title: name, description, images: [{ url: `/pictures/${link.file}`, width: link.width, height: link.height, alt: `FrondSight. ${TITLE}` }] },
    }),
  };
}
