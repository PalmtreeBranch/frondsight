import type { MetadataRoute } from "next";
import { notFound } from "next/navigation";
import { hosted } from "@/lib/core/env.ts";
import { requestOrigin } from "@/lib/origin.ts";

export const dynamic = "force-dynamic";
/** Nothing is closed here. A search engine has to open a page to read that it asks to be left out. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  if (!hosted()) notFound();
  return { rules: { userAgent: "*", allow: "/" }, sitemap: `${await requestOrigin()}/sitemap.xml` };
}
